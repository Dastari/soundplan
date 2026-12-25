"""Build a phrase score from a recording and from new takes of the same bars.

  takes.py bars stem.wav BPM START BARS        where the recording's bars really start, as "bars_at"
  takes.py check take.wav BPM [E,A,F#,...]     tempo, attack timing, level and root of every bar of a take
  takes.py build plan.json folder              write the clips and the score
  takes.py ride score.json folder A+B C ...    later passes follow the level of the first one, bar by bar
  takes.py follow score.json folder stem.wav START A+B ...
                                               new takes follow the tone and level of the stem inside every bar

COMPOSER.md, "A second performance", describes the plan. Needs NumPy, SciPy and SoundFile.
"""
import json
import sys
from math import gcd
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, firwin2, resample_poly, sosfiltfilt

RATE = 48000
LEAD = 1440  # 30 ms before every clip, for joins
TAIL = 2880
STEPS = 96  # per beat
NAMES = 'C C# D D# E F F# G G# A A# B'.split()


def load(path):
    x, rate = sf.read(path, dtype='float32', always_2d=True)
    if rate != RATE:
        g = gcd(rate, RATE)
        x = resample_poly(x, RATE // g, rate // g, axis=0).astype('float32')
    return np.repeat(x, 2, 1) if x.shape[1] == 1 else x


def db(x):
    return 10 * np.log10(np.mean(x**2) + 1e-12)


def onsets(x, hop=96, size=512):
    """Attack strength every 2 ms."""
    m = x.mean(1)
    if len(m) < size + hop:
        return np.zeros(1)
    frames = np.lib.stride_tricks.sliding_window_view(m, size)[::hop] * np.hanning(size)
    mag = np.log1p(300 * abs(np.fft.rfft(frames)) / max(1e-6, abs(m).max()))
    return np.maximum(0, np.diff(mag, axis=0)).sum(1)


def phase(strength, first, step):
    """Seconds between a grid of `step` and the attacks, and how clear the pulse is."""
    t = first + np.arange(len(strength)) * 0.002
    z = (strength * np.exp(-2j * np.pi * t / step)).sum() / max(1e-9, strength.sum())
    return -np.angle(z) / (2 * np.pi) * step, abs(z)


def drift(x, bpm, start, bars):
    """Offset of the sixteenths in every bar, unwrapped, over a two-bar window."""
    bar, out, last = 240 / bpm, [], 0
    strength = onsets(x)
    for k in range(bars):
        t0 = start + (k - 0.5) * bar
        a, b = max(0, int(t0 * 500)), int((t0 + 2 * bar) * 500)
        d, _ = phase(strength[a:b], a * 0.002 - start - k * bar, bar / 16)
        d += round((last - d) / (bar / 16)) * bar / 16
        out.append(d)
        last = d
    return np.array(out)


def root(x):
    """Pitch class with the strongest power-chord support."""
    n = 1 << 18
    mag = abs(np.fft.rfft(x.mean(1) * np.hanning(len(x)), n))
    hz = np.fft.rfftfreq(n, 1 / RATE)
    score = np.zeros(12)
    for midi in range(28, 60):
        f = 440 * 2 ** ((midi - 69) / 12)
        parts = ((1, 1), (2, 0.8), (3, 0.7), (4, 0.5), (6, 0.3))
        s = sum(w * mag[abs(hz - f * h) < f * h * 0.012].max() for h, w in parts)
        score[midi % 12] = max(score[midi % 12], s)
    return score / score.max()


def tempo(x, bpm):
    strength = onsets(x)
    t = np.arange(len(strength)) * 0.002
    best = max((abs((strength * np.exp(-2j * np.pi * t * b / 15)).sum()), b) for b in np.arange(bpm * 0.985, bpm * 1.015, 0.02))
    return best[1]


def bar_starts(x, bpm):
    """First attack grid of a take, one start per bar in seconds."""
    pace = tempo(x, bpm)
    bar = 240 / pace
    first, _ = phase(onsets(x), 0, bar / 16)
    if first < -0.04:
        first += bar / 16
    d = drift(x, pace, first, int((len(x) / RATE - first + 0.05) / bar))
    return [max(0, first + k * bar + v) for k, v in enumerate(d)], pace


CENTRES = 1000 * 2.0 ** (np.arange(-14, 13) / 3)


def spectrum(x):
    """Third-octave power of the middle and the sides, loud frames only."""
    n = 8192
    hz = np.fft.rfftfreq(n, 1 / RATE)
    total, count, level = np.zeros((2, len(hz))), 0, np.mean(x**2)
    for i in range(0, len(x) - n, n // 2):
        w = x[i : i + n]
        if np.mean(w**2) < 0.05 * level:
            continue
        w = w * np.hanning(n)[:, None]
        total += [abs(np.fft.rfft(w.sum(1) / 2)) ** 2, abs(np.fft.rfft((w[:, 0] - w[:, 1]) / 2)) ** 2]
        count += 1
    bands = [(hz >= c / 1.123) & (hz < c * 1.123) for c in CENTRES]
    return np.array([[p[b].mean() if b.any() else 0 for b in bands] for p in total]) / max(1, count) + 1e-12


def loudness(x):
    n = len(x) // 2400
    blocks = np.sort((x[: n * 2400] ** 2).reshape(n, -1).mean(1))
    return np.sqrt(blocks[-(2 * n // 3) :].mean())


def match(x, used, ref, limit):
    """Give a whole take the tone, width and level of the reference. Measured on the part that is used."""
    want, have = spectrum(ref), spectrum(x[used])
    want_mid, have_mid = want.sum(0), have.sum(0)
    eq = 10 * np.log10(want_mid / have_mid)
    weight = want_mid**0.3
    eq = np.clip(eq - (eq * weight).sum() / weight.sum(), -limit, limit)
    eq = np.convolve(np.pad(eq, 1, 'edge'), [0.25, 0.5, 0.25], 'valid')
    fir = firwin2(2047, np.r_[0, CENTRES, RATE / 2] / (RATE / 2), 10 ** (np.r_[eq[0], eq, eq[-1]] / 20))
    y = np.stack([fftconvolve(x[:, c], fir)[1023 : 1023 + len(x)] for c in (0, 1)], 1)
    have = spectrum(y[used])
    width = np.sqrt(want[1].sum() / want[0].sum()) / max(1e-4, np.sqrt(have[1].sum() / have[0].sum()))
    mid = y.mean(1, keepdims=True)
    y = mid + (y - mid) * np.clip(width, 0.5, 2.5)
    return y * loudness(ref) / max(1e-9, loudness(y[used]))


def aligned(x, start, anchor, reach=0.026):
    """Move a bar by at most `reach` seconds so that its attacks land with the anchor's."""
    n = int(reach * 500)
    first = int((start - reach) * RATE)
    part = x[max(0, first) : first + len(anchor) + 2 * n * 96]
    if first < 0:
        part = np.vstack([np.zeros((-first, 2), 'f'), part])
    a, b = onsets(anchor), onsets(part)
    fits = []
    for j in range(2 * n + 1):
        m = min(len(a), len(b) - j)
        fits.append(np.corrcoef(a[:m], b[j : j + m])[0, 1] - 0.002 * abs(j - n) / max(1, n))
    j = int(np.nanargmax(fits))
    return start + (j - n) * 0.002 if fits[j] > 0.15 else start


def build(plan_file, folder):
    plan = json.loads(Path(plan_file).read_text())
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    bpm, bars, start = plan['bpm'], plan['bars'], plan.get('start', 0)
    bar = 240 / bpm
    tick = bar / (4 * STEPS)
    at = plan.get('bars_at') or [k * bar for k in range(bars)]
    steps = [max(0, round(t / tick)) for t in at] + [4 * STEPS * bars]
    length = lambda i: (steps[i + 1] - steps[i]) * tick
    anchor = load(plan['anchor']) if 'anchor' in plan else None
    layers = []
    for name, spec in plan['layers'].items():
        stem = load(spec['stem']) if 'stem' in spec else None
        ref = load(spec['reference']) if 'reference' in spec else stem
        entries = [e if isinstance(e, list) else [e] for e in spec['bars']]
        # Which stretch of every take is used, and which stretch of the recording it stands for.
        uses = {}
        starts = {}
        for i, takes in enumerate(entries):
            for t in takes:
                if isinstance(t, dict):
                    uses.setdefault(t['file'], []).append((i, t['bar']))
        ready = {}
        for file, used in uses.items():
            x = load(file)
            starts[file], pace = bar_starts(x, bpm)
            if ref is not None:
                mask = np.zeros(len(x), bool)
                own = np.zeros(len(ref), bool)
                for i, k in used:
                    s = int(starts[file][k] * RATE)
                    mask[s : s + int(bar * RATE)] = True
                    s = int((start + at[i]) * RATE)
                    own[s : s + int(length(i) * RATE)] = True
                x = match(x, mask, ref[own], spec.get('max_db', 6))
            if 'dip' in spec:
                lo, hi, amount = spec['dip']
                band = sosfiltfilt(butter(1, [lo, hi], 'bp', fs=RATE, output='sos'), x, axis=0)
                x = x - (1 - 10 ** (amount / 20)) * band
            ready[file] = x
            print(f'{name}: {file} at {pace:.2f} BPM')
        clips = []
        for i, takes in enumerate(entries):
            made = []
            for pass_, t in enumerate(takes):
                if t is None:
                    continue
                frames = round(length(i) * RATE)
                gain = 1
                # One file per use. Rests and the ride differ even when two bars share a take.
                kind = f'-{t}' if isinstance(t, str) else ''
                file = f'{name}-{i + 1:02d}-{pass_ + 1}{kind}.flac'
                if t == 'silent':
                    s = np.zeros((LEAD + round(bar * 1.1 * RATE) + TAIL, 2))
                elif t == 'own':
                    x, first = stem, start + steps[i] * tick
                else:
                    x, first = ready[t['file']], starts[t['file']][t['bar']]
                    if anchor is not None:
                        a = int((start + at[i]) * RATE)
                        first = aligned(x, first, anchor[a : a + frames])
                    first += steps[i] * tick - at[i]
                    gain = spec.get('gain', 1)
                if t != 'silent':
                    a = round(first * RATE)
                    s = x[max(0, a - LEAD) : a + frames + TAIL].astype(float)
                    if a < LEAD:
                        s = np.vstack([np.zeros((LEAD - a, 2)), s])
                if isinstance(t, dict):
                    # Rests belong to the new takes only: [bar, first sixteenth, last sixteenth].
                    now = np.arange(len(s)) - LEAD
                    for b, lo, hi in spec.get('rests', []):
                        if b != i:
                            continue
                        a, z = lo * bar / 16 * RATE, hi * bar / 16 * RATE
                        fall = np.clip((now - a) / (spec.get('fall', 0.2) * RATE), 0, 1)
                        hold = (now >= a) & (now < z - 480)
                        s[hold] *= ((1 - fall[hold]) ** 1.6 * 0.98 + 0.02)[:, None]
                peak = max(1, abs(s).max() / 0.98)
                sf.write(out / file, s / peak, RATE, subtype='PCM_24')
                made.append({'file': file, 'offset': LEAD / RATE, 'gain': round(gain * peak, 4)})
            if made:
                clip = {'step': steps[i], 'frames': frames, 'join': spec.get('join', 0.012), **made[0]}
                clips.append({**clip, 'takes': made[1:]} if made[1:] else clip)
        keep = {k: spec[k] for k in ('threshold', 'ceiling', 'cutoff', 'halfTime', 'inserts') if k in spec}
        head = {'name': name, 'floor': spec.get('floor', 0), 'quantize': spec.get('quantize', 'bar')}
        layers.append({**head, 'fadeBeats': spec.get('fadeBeats', 2), **keep, 'clips': clips})
    song = dict(name=plan['name'], bpm=bpm, stepsPerBeat=STEPS, beatsPerBar=4, loopBars=bars, swing=0, humanize=0)
    song |= dict(masterGainDb=0, loop=False, channels=[], patterns={})
    song['sections'] = [dict(name='loop', entry=0, exit=bars, repeat=True)]
    song['recording'] = layers
    target = out / f"{plan['name']}.song.json"
    target.write_text(json.dumps(song, indent=1) + '\n')
    print(target, sum(len(l['clips']) for l in layers), 'clips')


def ride(score_file, folder, groups, limit=4):
    """Later takes follow the level of the first one in the same bar. The first take is never changed."""
    score = json.loads(Path(score_file).read_text())
    layers = {l['name']: {c['step']: c for c in l['clips']} for l in score['recording']}

    def power(take, frames):
        x, _ = sf.read(Path(folder) / take['file'], always_2d=True)
        return np.mean(x[LEAD : LEAD + frames] ** 2) * take.get('gain', 1) ** 2

    for group in groups:
        names, moves = group.split('+'), []
        for step in sorted({s for n in names for s in layers[n]}):
            clips = [layers[n][step] for n in names if step in layers[n]]
            frames = clips[0]['frames']
            want = sum(power(c, frames) for c in clips)
            for p in range(max(len(c.get('takes', [])) for c in clips)):
                takes = [c['takes'][p % len(c['takes'])] for c in clips if c.get('takes')]
                have = sum(power(t, frames) for t in takes)
                if min(want, have) < 1e-9:
                    continue
                move = 0.85 * float(np.clip(10 * np.log10(want / have), -limit, limit))
                for t in takes:
                    t['gain'] = round(t.get('gain', 1) * 10 ** (move / 20), 4)
                moves.append(f'{move:+.1f}')
        print(group, *moves)
    Path(score_file).write_text(json.dumps(score, indent=1) + '\n')


def smooth(x, sigma):
    t = np.arange(-int(4 * sigma) - 1, int(4 * sigma) + 2)
    kernel = np.exp(-0.5 * (t / sigma) ** 2)
    return np.convolve(np.pad(x, len(t) // 2, 'edge'), kernel / kernel.sum(), 'valid')


def follow(score_file, folder, stem_file, start, groups):
    """A soft equaliser per bar and a slow fader inside it, the same for every layer of a group. Own phrases stay as they are."""
    score, folder, stem = json.loads(Path(score_file).read_text()), Path(folder), load(stem_file)
    layers = {l['name']: {c['step']: c for c in l['clips']} for l in score['recording']}
    tick = 60 / score['bpm'] / score['stepsPerBeat']
    centres = np.array([125, 250, 400, 630, 1000, 1600, 2500, 4000, 8000.0])
    block = 240

    def bands(x):
        p, hz = abs(np.fft.rfft(x, axis=0)) ** 2, np.fft.rfftfreq(len(x), 1 / RATE)
        return np.array([p[(hz >= c / 1.35) & (hz < c * 1.35)].sum() for c in centres]) + 1e-9

    def curve(x):
        e = (x**2).mean(1)
        return smooth(e[: len(e) // block * block].reshape(-1, block).mean(1), 9.6) + 1e-9

    for group in groups:
        names, moves = group.split('+'), []
        for step in sorted({s for n in names for s in layers[n]}):
            clips = [layers[n][step] for n in names if step in layers[n]]
            frames = clips[0]['frames']
            a = round((start + step * tick) * RATE) - LEAD
            for p in range(max(1 + len(c.get('takes', [])) for c in clips)):
                every = [[c, *c.get('takes', [])] for c in clips]
                takes = [t[p % len(t)] for t in every]
                new = [not t['file'].endswith(('-own.flac', '-silent.flac')) for t in takes]
                if not any(new):
                    continue
                parts = [sf.read(folder / t['file'], always_2d=True)[0] * t.get('gain', 1) for t in takes]
                n = LEAD + frames + TAIL
                parts = [np.pad(x[:n], ((0, max(0, n - len(x))), (0, 0))) for x in parts]
                want = np.pad(stem[max(0, a) : a + n], ((max(0, -a), 0), (0, 0)))
                want = np.pad(want, ((0, n - len(want)), (0, 0)))
                body = slice(LEAD, LEAD + frames)
                if min(np.mean(want[body] ** 2), np.mean(sum(parts)[body] ** 2)) < 1e-5:
                    continue
                goal, have = bands(want[body]), bands(sum(parts)[body])
                eq = 10 * np.log10(goal / have)
                eq = np.clip(0.7 * (eq - np.average(eq, weights=goal**0.3)), -4, 4) * np.r_[0.3, np.ones(7), 0]
                fir = firwin2(1023, np.r_[0, centres, RATE / 2] / (RATE / 2), 10 ** (np.r_[0, eq, 0] / 20))
                parts = [np.stack([fftconvolve(x[:, c], fir)[511 : 511 + n] for c in (0, 1)], 1) if k else x for k, x in zip(new, parts)]
                goal, have = curve(want), curve(sum(parts))
                move = np.where(goal > 1e-6, np.clip(10 * np.log10(goal / have), -3, 6), 0)
                move = smooth(move, 4)
                fader = 10 ** (np.interp(np.arange(n), np.arange(len(move)) * block + block / 2, move) / 20)
                moves.append(f'{move.mean():+.1f}')
                for k, t, x in zip(new, takes, parts):
                    if not k:
                        continue
                    x = x * fader[:, None]
                    peak = max(1, abs(x).max() / 0.98)
                    sf.write(folder / t['file'], x / peak, RATE, subtype='PCM_24')
                    t['gain'] = round(peak, 4)
        print(group, *moves)
    Path(score_file).write_text(json.dumps(score, indent=1) + '\n')


def check(file, bpm, roots=None):
    x = load(file)
    starts, pace = bar_starts(x, bpm)
    print(f'{file}: {pace:.2f} BPM')
    for k, s in enumerate(starts):
        part = x[int((s + 15 / pace) * RATE) : int((s + 240 / pace) * RATE)]
        if len(part) < RATE // 4:
            continue
        level = db(part)
        line = f'  bar {k + 1:2d} at {s:7.3f} s  {(s - starts[0] - k * 240 / bpm) * 1000:+5.0f} ms  {level:6.1f} dB'
        if level > -45:
            score = root(part)
            line += '  root ' + NAMES[int(score.argmax())]
            if roots:
                want = roots[k % len(roots)]
                line += '  ok' if score[NAMES.index(want)] > 0.8 else f'  expected {want}'
        else:
            line += '  silent'
        print(line)


if __name__ == '__main__':
    command, *args = sys.argv[1:] or ['']
    if command == 'bars' and len(args) == 4:
        bpm, start, bars = float(args[1]), float(args[2]), int(args[3])
        d = drift(load(args[0]), bpm, start, bars)
        print(json.dumps([0] + [round(k * 240 / bpm + d[k] - d[0], 4) for k in range(1, bars)]))
    elif command == 'check' and len(args) in (2, 3):
        check(args[0], float(args[1]), args[2].split(',') if len(args) == 3 else None)
    elif command == 'build' and len(args) == 2:
        build(*args)
    elif command == 'ride' and len(args) > 2:
        ride(args[0], args[1], args[2:])
    elif command == 'follow' and len(args) > 4:
        follow(args[0], args[1], args[2], float(args[3]), args[4:])
    else:
        sys.exit(__doc__)
