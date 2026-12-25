"""Arrange recorded phrases and whole performances for a long stay.

  arrange.py plan.json folder       write the clips and the score
  arrange.py quiet file.wav         list the places where a recording is quiet enough to divide it

COMPOSER.md, "Music for a long stay", describes the plan. Needs NumPy, SciPy and SoundFile.
"""
import json
import sys
from math import pi
from pathlib import Path

import numpy as np
import soundfile as sf

from takes import LEAD, RATE, STEPS, TAIL, db, load, match

LIMIT = 65536  # steps of a score in the sequencer
GRID = 4800  # clips are whole tenths of a second, which Opus encodes exactly


def source(s, bar):
    """The samples of a source, with the parts, tone and level the plan asks for."""
    x = load(s['file'])
    if 'minus' in s:  # what one version adds to another, so that both layers sum to it
        y = load(s['minus'])
        n = min(len(x), len(y))
        x = x[:n] - y[:n]
    if 'like' in s:  # tone, width and level of the recording it stands beside
        ref, first, count = s['like'], s.get('from', 0), s.get('bars', 16)
        use = np.zeros(len(x), bool)
        use[round(first * bar * RATE) : round((first + count) * bar * RATE)] = True
        a = round(ref.get('from', 0) * bar * RATE)
        x = match(x, use, load(ref['file'])[a : a + round(ref.get('bars', count) * bar * RATE)], s.get('max_db', 4))
    return x * 10 ** (s.get('gain', 0) / 20)


def cut(x, start, frames, fade_in, fade_out, wrap):
    """A clip with its lead-in and tail. Without a fade the recording itself continues at both ends."""
    if wrap:
        x = np.vstack([x[-LEAD:], x, x[: frames + TAIL]])
    else:
        x = np.vstack([np.zeros((LEAD, 2)), x, np.zeros((frames + TAIL, 2))])
    out = x[start : start + LEAD + frames + TAIL].astype('float64')
    if fade_in:
        n = min(frames, round(fade_in * RATE))
        out[:LEAD] = 0
        out[LEAD : LEAD + n] *= np.sin(np.linspace(0, pi / 2, n))[:, None]
    if fade_out:
        n = min(frames, round(fade_out * RATE))
        out[LEAD + frames - n : LEAD + frames] *= np.cos(np.linspace(0, pi / 2, n))[:, None]
        out[LEAD + frames :] = 0
    return out


def passes(plan, length, bar):
    """Performances in sequence. The last chord of each rings on in the layer `tail` under the next one."""
    size, clips, at = plan.get('clipBars', 2), [], 0
    for i, q in enumerate(plan['passes']):
        first, count = q.get('from', 0), q['bars']
        for k in range(0, count, size):
            n = min(size, count - k)
            clips.append(dict(layer='music', source=q['source'], at=(at + k) * bar, gain=q.get('gain', 0)))
            clips[-1].update({'from': (first + k) * bar, 'to': (first + k + n) * bar, 'out': 0})
            clips[-1]['in'] = 0 if k else q.get('in', 0)
        at += count
        end, rest = (first + count) * bar, length[q['source']] - (first + count) * bar
        rest = min(rest, plan['passes'][i + 1]['bars'] * bar if i + 1 < len(plan['passes']) else 1e9)
        out = min(q.get('out', rest), rest)
        if out >= 0.1 and i + 1 < len(plan['passes']):
            clips.append(dict(layer='tail', source=q['source'], at=at * bar, gain=q.get('gain', 0)))
            clips[-1].update({'from': end, 'to': end + out, 'in': 0, 'out': out if 'out' in q else 0.05})
    return clips


def grid(plan, bars):
    """Steps per beat: the usual number, or the largest part of it that a long score has room for."""
    fits = [n for n in (STEPS, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1) if bars * 4 * n <= LIMIT]
    steps = plan.get('stepsPerBeat') or (fits[0] if fits else 1)
    if bars * 4 * steps > LIMIT:
        room = f'Use {fits[0]} steps per beat' if fits else f'Use at most {LIMIT // 4} bars'
        raise SystemExit(f'{bars} bars at {steps} steps per beat need {bars * 4 * steps} steps of {LIMIT}. {room}.')
    return steps


def place(step, steps):
    """A step of the usual grid on the grid of this score."""
    step = step * steps / STEPS
    return int(step) if step == int(step) else step


def build(plan_file, folder):
    plan, out = json.loads(Path(plan_file).read_text()), Path(folder)
    bars = sum(q['bars'] for q in plan['passes']) if 'passes' in plan else plan.get('bars', 0)
    steps = grid(plan, bars)
    (out / 'phrases').mkdir(parents=True, exist_ok=True)
    bar = 240 / plan['bpm']
    step = 60 / plan['bpm'] / STEPS
    audio = {k: source(s, bar) for k, s in plan['sources'].items()}
    clips = list(plan.get('clips', []))
    if 'passes' in plan:
        clips += passes(plan, {k: len(x) / RATE for k, x in audio.items()}, bar)
    layers = plan.get('layers') or [{'name': n} for n in dict.fromkeys(c['layer'] for c in clips)]
    files, rows = {}, {layer['name']: [] for layer in layers}
    for c in clips:
        s = plan['sources'][c['source']]
        key = (c['source'], round(c['from'], 4), round(c['to'], 4), c.get('in', 0.02), c.get('out', 0.2))
        if key not in files:
            # A musical length is kept to the sample. A free phrase ends on the grid.
            whole = round((c['to'] - c['from']) * RATE)
            frames = whole if key[4] == 0 else whole // GRID * GRID
            x = cut(audio[c['source']], round(c['from'] * RATE), frames, key[3], key[4], s.get('wrap'))
            peak = max(1, abs(x).max() / 0.98)
            name = f'{c["source"]}-{len(files):03d}.flac'
            sf.write(out / 'phrases' / name, x / peak, RATE, subtype='PCM_24')
            files[key] = (name, frames, peak)
        name, frames, peak = files[key]
        gain = round(10 ** (c.get('gain', 0) / 20) * peak, 4)
        rows[c['layer']].append(
            # A coarser grid keeps the exact place, as a fraction of a step.
            dict(step=place(round(c['at'] / step), steps), file=name, frames=frames, offset=LEAD / RATE, join=0.012, gain=gain)
        )
    recording = [
        dict(dict(floor=1, threshold=0, quantize='bar', fadeBeats=4), **layer, clips=sorted(rows[layer['name']], key=lambda c: c['step']))
        for layer in layers
    ]
    score = dict(name=plan['name'], bpm=plan['bpm'], stepsPerBeat=steps, beatsPerBar=4, loopBars=bars)
    score.update(swing=0, humanize=0, masterGainDb=0, loop=False, channels=[], patterns={})
    score['sections'] = plan.get('sections') or [dict(name='stay', entry=0, exit=bars, repeat=True)]
    if 'passes' in plan and 'sections' not in plan:
        # The last pass is an earlier one again. The repeat starts after that one, with its tail already sounding.
        order = [{**q, 'out': 0} for q in plan['passes']]
        i = order.index(order[-1])
        if i == len(order) - 1:
            raise SystemExit('End the passes with an earlier one, so that the repeat has a place to join.')
        entry = sum(q['bars'] for q in order[: i + 1])
        score['sections'] = [
            dict(name='arrive', entry=0, exit=entry),
            dict(name='stay', entry=entry, exit=bars, repeat=True),
        ]
    for name, c in plan.get('stingers', {}).items():
        x = audio[c['source']][round(c['from'] * RATE) : round(c['to'] * RATE)]
        sf.write(out / 'phrases' / f'stinger-{name}.flac', x, RATE, subtype='PCM_24')
        score.setdefault('stingers', {})[name] = dict(file=f'stinger-{name}.flac', gain=c.get('volume', 1))
    score['recording'] = recording
    path = out / f'{plan["name"]}.song.json'
    path.write_text(json.dumps(score, indent=1) + '\n')
    print(f'{path}: {bars} bars, {bars * bar:.0f} s, {len(files)} files')


def quiet(path, floor=-40):
    x = load(path)
    level = np.array([db(x[i : i + RATE // 4]) for i in range(0, len(x), RATE // 4)])
    low, start = level < max(floor, np.percentile(level, 5)), None
    for i in range(len(low) + 1):
        on = i < len(low) and low[i]
        if on and start is None:
            start = i
        if not on and start is not None:
            print(f'{start / 4:7.2f} to {i / 4:7.2f} s, lowest {level[start:i].min():.0f} dB')
            start = None


if __name__ == '__main__':
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    if sys.argv[1] == 'quiet':
        quiet(sys.argv[2])
    else:
        build(sys.argv[1], sys.argv[2])
