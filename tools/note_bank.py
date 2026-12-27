"""Turn aligned instrument stems into a private Soundplan score and sampled bank.

Use only stems cleared for sampling. No model, downloads or phrase fallback.
The transcription is an estimate. Inspect isolated parts before reusing a take.
"""

import argparse
import hashlib
import itertools
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal
from scipy.fft import irfft, rfft
from scipy.ndimage import gaussian_filter1d, median_filter

RATE = 48000
HOP = 480
KIT = {"kick": 36, "tom": 45, "snare": 38, "closed": 42, "openHat": 46, "crash": 49}
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    x, rate = sf.read(path, dtype="float32", always_2d=True)
    if rate != RATE or x.shape[1] != 2 or not np.isfinite(x).all():
        raise ValueError(f"Expected finite stereo 48 kHz audio in {path}")
    return x


def attacks(x, gap, sensitivity):
    """Positive spectral flux with a local floor. Back up to keep the pick."""
    blocks = np.lib.stride_tricks.sliding_window_view(np.pad(x, ((480, 480), (0, 0))), 960, axis=0)[::120]
    mag = np.empty((len(blocks), 481), "f")
    window = np.hanning(960).astype("f")
    for start in range(0, len(blocks), 256):
        part = blocks[start : start + 256]
        mag[start : start + len(part)] = abs(rfft(part * window)).mean(1)
    flux = np.maximum(0, np.diff(np.sqrt(mag), axis=0)).sum(1)
    flux = gaussian_filter1d(flux, 1.2)
    peaks = signal.find_peaks(flux, distance=gap * 400, prominence=np.percentile(flux, 95) * sensitivity)[0]
    return (peaks * 120 - 360).clip(0)


def pitch_tracks(x, low, high):
    """Harmonic salience. Return candidate pitches and local strength every 10 ms."""
    size = 4096
    blocks = np.lib.stride_tricks.sliding_window_view(
        np.pad(x, ((size // 2, size // 2), (0, 0))), size, axis=0
    )[::HOP]
    midi = np.arange(low, high + 1)
    h = np.arange(1, 10)
    bins = np.rint(440 * 2 ** ((midi[:, None] - 69) / 12) * h * 16384 / RATE).astype(int)
    window = np.hanning(size).astype("f")
    scores = []
    for start in range(0, len(blocks), 64):
        mag = abs(rfft(blocks[start : start + 64] * window, n=16384)).mean(1)
        a = mag[:, bins]
        # Discourage selecting a subharmonic with a missing fundamental.
        scores.append((np.sqrt(a) @ (1 / h)) * (a[:, :, 0] + 0.01) ** 0.22)
    return midi, gaussian_filter1d(np.vstack(scores), 1.6, axis=0)


def boundaries(x, lead, strikes):
    """A pitch change must persist. Keep repeated attacks at the same pitch."""
    line = median_filter(lead, 7)
    changes = np.where(np.abs(np.diff(line)) >= 1)[0] + 1
    edges = [0, *strikes, len(x)]
    for i in changes:
        if i < 4 or i + 4 >= len(line) or line[i] != line[i + 4]:
            continue
        pos = i * HOP
        if min(abs(pos - j) for j in edges) >= 3840:
            edges.append(pos)
    return np.unique(edges)


def roots(midi, score, count):
    """Suppress adjacent pitch bins and choose up to count simultaneous voices."""
    work = score.copy()
    top = work.max()
    result = []
    for _ in range(count):
        i = work.argmax()
        if work[i] < 0.46 * top or work[i] <= 0:
            break
        result.append(int(midi[i]))
        work[abs(midi - midi[i]) < 3] = 0
    return result


def voices(x, pitches, *, keep_attack=False):
    """Separate simultaneous notes by soft harmonic masks, retaining stereo phase.

    Keep broadband pick and synth attacks on the lead root when requested.
    Long events use overlapping
    windows so a moving partial is never quantised to a fixed oscillator.
    """
    size, hop = 4096, 960
    f = np.fft.rfftfreq(size, 1 / RATE)
    if not pitches:
        return []
    weights = []
    for pitch in pitches:
        root = 440 * 2 ** ((pitch - 69) / 12)
        h = np.maximum(1, np.rint(f / root))
        distance = (f - h * root) / (14 + f * 0.016)
        weights.append(np.exp(-0.5 * distance**2) / h**0.32)
    weights = np.array(weights, "f")
    masks = weights / (weights.sum(0) + 0.008)
    pad = np.pad(x, ((size, size), (0, 0)))
    win = np.hanning(size).astype("f")
    result = np.zeros((len(pitches), len(pad), x.shape[1]), "f")
    norm = np.zeros(len(pad), "f")
    for i in range(0, len(pad) - size + 1, hop):
        frames = slice(i, i + size)
        block = rfft(pad[frames].T * win)
        result[:, frames] += (irfft(block * masks[:, None]) * win).transpose(0, 2, 1)
        norm[frames] += win**2
    notes = result[:, size:-size] / norm[None, size:-size, None]
    if keep_attack:
        # The non-periodic click belongs to the onset, not to every partial.
        # Decay it as the pitched body takes over.
        t = np.arange(len(x), dtype="f") / RATE
        notes[0] += (x - notes.sum(0)) * np.exp(-np.maximum(0, t - 0.04) / 0.045)[:, None]
    return notes


def rms(x):
    return float(np.sqrt(np.mean(x * x)))


def pitched(part, x):
    bass = part == "bass"
    guitar = part.startswith("guitar")
    midi, strength = pitch_tracks(x, *((24, 54) if bass else (39, 79) if guitar else (36, 91)))
    primary = midi[strength.argmax(1)]
    synth = part == "synth"
    strikes = attacks(x, 0.075 if guitar or bass or synth else 0.13, 0.32 if guitar or synth else 0.42)
    edges = boundaries(x, primary, strikes)
    for a, b in itertools.pairwise(edges):
        if b - a < 1200 or rms(x[a:b]) < 0.00015:
            continue
        local = strength[a // HOP : b // HOP].mean(0)
        pitches = roots(midi, local, 1 if bass else 3 if guitar else 4)
        start = max(0, a - 480)
        stop = min(len(x), b + 480)
        notes = voices(x[start:stop], pitches, keep_attack=(guitar or synth) and (a == 0 or a in strikes))
        for index, (pitch, audio) in enumerate(zip(pitches, notes)):
            if rms(audio) < 0.00012:
                continue
            # Complementary overlaps preserve the moving transition at a join.
            for view, frames in [(audio, a - start), (audio[::-1], stop - b)]:
                if frames:
                    view[: frames * 2] *= np.linspace(0, 1, frames * 2)[:, None]
            joined = a > 0 and a not in strikes and index == 0
            if guitar:
                fifth = any(abs(p - pitch) % 12 in (5, 7) for p in pitches)
                if joined:
                    style = "slide"
                elif b - a < RATE * 0.19 and rms(audio[-1440:]) < rms(audio) * 0.78:
                    style = "palm"
                elif fifth:
                    style = "power"
                else:
                    style = "sustain" if b - a > RATE * 0.42 else "open"
            elif bass:
                style = "pick" if rms(np.diff(audio[:2400], axis=0)) > 0.035 * rms(audio) else "finger"
            elif part == "strings":
                style = ("violin" if pitch >= 64 else "section") + ("Join" if joined else "Bow")
            elif part == "synth":
                style = "pad" if b - a > RATE * 0.38 else "pluck"
            else:
                style = "key"
            yield part, style, pitch, start, audio


def drums(x):
    # Split simultaneous attacks before measuring each decay. Crossover bands
    # sum to the input. A cymbal hit need not retrigger the kick beneath it.
    def lowpass(hz):
        return signal.sosfiltfilt(signal.butter(4, hz, fs=RATE, output="sos"), x, axis=0).astype("f")

    low, body = lowpass(132), lowpass(3400)
    for i, track in enumerate((low, body - low, x - body)):
        hits = attacks(track, 0.072, 0.24)
        edges = np.unique([0, *hits, len(x)])
        for a, b in itertools.pairwise(edges):
            block = track[a:b].copy()
            if len(block) < 960 or rms(block) < 0.00008:
                continue
            if i == 0:
                freq = abs(rfft(block[:4800].mean(1), n=4800)).argmax() * 10
                voice = "tom" if freq > 90 else "kick"
            elif i == 1:
                voice = "snare"
            else:
                decay = rms(block[-min(2880, len(block) // 3) :]) / rms(block)
                voice = (
                    "closed"
                    if len(block) < 7000 or decay < 0.28
                    else ("crash" if len(block) > 14400 else "openHat")
                )
            yield "kit", voice, KIT[voice], a, block


def save(path, data):
    path.write_text(json.dumps(data, indent=1, allow_nan=False) + "\n")


def voice_name(midi):
    return NOTES[midi % 12] + str(midi // 12 - 1)


def sustain(audio, pitch, tail):
    """Continue a held note with a crossfade over whole cycles, then fade out."""
    cycle = RATE / (440 * 2 ** ((pitch - 69) / 12))
    length = round(max(1, int(min(len(audio) * 0.55, 8400) / cycle)) * cycle)
    blend = min(length // 3, 1440)
    if length + blend >= len(audio) or blend < 2:
        return audio
    chunk = audio[-length - blend :].copy()
    mix = np.linspace(0, 1, blend)[:, None]
    chunk[:blend] = chunk[-blend:] * (1 - mix) + chunk[:blend] * mix
    extra = np.tile(chunk[:length], (1 + tail // length, 1))[:tail]
    extra *= np.linspace(1, 0, len(extra))[:, None] ** 1.5
    return np.concatenate([audio[:-blend], extra])


def split_residual(tracks):
    """Separate an estimated residual into sustained strings and band bleed.

    Apply the same soft mask to both channels. Assign short, broadband events
    to the kit and bass energy below the bowed register to the bass. Competing
    pitched stems absorb energy where their harmonics dominate the residual.
    """
    required = {"bass", "drums", "strings"}
    if not required.issubset(tracks) or any(x.shape != tracks["strings"].shape for x in tracks.values()):
        raise ValueError("Expected aligned strings, drums and bass")
    n = len(tracks["strings"])
    size, hop = 4096, 960
    window = np.hanning(size).astype("f")
    hz = np.fft.rfftfreq(size, 1 / RATE)
    bass = np.clip((132 - hz) / 60, 0, 1).astype("f")
    others = [name for name in tracks if name != "strings"]
    result = {name: np.zeros((n + size, 2), "f") for name in others}
    norm = np.zeros(n + size, "f")
    blocks = {
        name: np.lib.stride_tricks.sliding_window_view(
            np.pad(track, ((size // 2, size // 2), (0, 0))), size, axis=0
        )[::hop]
        for name, track in tracks.items()
    }
    for start in range(0, n // hop + 1, 96):
        left = max(0, start - 6)
        section = slice(left, start + 102)
        core = slice(start - left, start - left + 96)
        z = rfft(blocks["strings"][section] * window)
        amplitude = abs(z).mean(1)
        sustained = median_filter(amplitude, (13, 1))[core]
        transient = median_filter(amplitude[core], (1, 15))
        strength = amplitude[core]
        keep = sustained**2 / (sustained**2 + transient**2 + 1e-12)
        weights = {name: abs(rfft(blocks[name][section][core] * window)).mean(1) for name in others}
        support = sum(weights.values())
        share = keep * (1 - bass) * strength / (strength + 0.15 * support + 1e-9)
        weights["bass"] += bass * (strength + support)
        weights["drums"] += (1 - keep) * strength + 1e-9
        total = sum(weights.values())
        for name in others:
            mask = (1 - share) * weights[name] / total
            samples = irfft(z[core] * mask[:, None]) * window
            for j, block in enumerate(samples):
                i = (start + j) * hop
                result[name][i : i + size] += block.T
                if name == others[0]:
                    norm[i : i + size] += window**2
    region = slice(size // 2, size // 2 + n)
    moved = {name: track[region] / norm[region, None] for name, track in result.items()}
    return {
        **{name: tracks[name] + bleed for name, bleed in moved.items()},
        "strings": tracks["strings"] - sum(moved.values()),
    }


def build(directory, out, bars, *, separate=False):
    paths = sorted(directory.glob("*.wav"))
    if not paths or bars < 1 or bars * 384 > 65536:
        raise ValueError("Supply aligned stems and a valid bar count")
    frames = sf.info(paths[0]).frames
    if frames < RATE // 2:
        raise ValueError("Stems must be at least half a second long")
    steps = bars * 384
    bpm = 240 * bars * RATE / frames
    if not 20 <= bpm <= 400:
        raise ValueError("Bar count gives an invalid tempo")
    out.mkdir(parents=True, exist_ok=False)
    groups = defaultdict(list)
    sources = {}
    stems = {p.stem: read(p) for p in paths} if separate else {}
    if separate:
        stems = split_residual(stems)
    for path in paths:
        x = stems[path.stem] if separate else read(path)
        part = path.stem
        if len(x) != frames or part not in ("guitar", "drums", "bass", "strings", "piano", "synth"):
            raise ValueError("Unexpected stem name or length: " + path.name)
        sources[path.name] = sha(path)
        if part == "guitar":
            # Transcribe each side independently, including the attack times.
            for i, side in enumerate(("guitarL", "guitarR")):
                for event in pitched(side, x[:, i : i + 1]):
                    groups[event[:3]].append(event[3:])
        else:
            for event in drums(x) if part == "drums" else pitched(part, x):
                groups[event[:3]].append(event[3:])
    ledger, bank, rows = {}, {}, defaultdict(list)
    routes = {}

    def write(name, pitch, layer, audio, info):
        zones = bank.setdefault(name, {"attack": 0.0004, "release": 0.024, "zones": []})["zones"]
        file = f"{name}-{pitch}-{len(zones)}.flac"
        sf.write(out / file, audio, RATE, subtype="PCM_24")
        ledger[file] = dict(**info, sha256=sha(out / file))
        zone = {"file": file, "root": pitch, "min": layer}
        zones.append(zone)
        return zone

    piano_bank = Path(__file__).resolve().parents[1] / "bank"
    keys = json.loads((piano_bank / "instruments.json").read_text())["keyOff"]["zones"]
    for (part, style, pitch), events in groups.items():
        if part == "piano":
            key = min(keys, key=lambda z: abs(z["root"] - pitch))
            contact = piano_bank / key["file"]
            raw, rate = sf.read(contact, dtype="float32", always_2d=True)
            key_off = signal.resample_poly(raw, RATE, rate, axis=0)
            key_off *= 0.12 / max(0.001, abs(key_off).max())
            key_hash = sha(contact)
        kit = part == "kit"
        name = part + "-" + style
        track = name if kit or part == "synth" else part
        routes[track] = part
        events.sort(key=lambda e: rms(e[1]))
        # Measure layer boundaries per root instead of imposing a global
        # velocity curve on instruments with very different dynamics.
        layers = 5 if kit else max(1, min(4, len(events) // 2))
        for j, layer in enumerate(np.array_split(np.arange(len(events)), layers)):
            minimum = j / layers
            count = max(4 if kit else 0, len(layer))
            for index in range(count):
                actual = index < len(layer)
                pos = int(layer[index]) if actual else (j * 4 + index) % len(events)
                start, samples = events[pos]
                audio = samples.copy()
                peak = float(abs(audio).max())
                velocity = (j + 0.1 + 0.85 * (index + 0.5) / count) / layers
                level = peak / 0.76
                # Gain curves act on the held sample only. Carry the same
                # performance level into the separately scheduled release.
                expression = level / velocity
                audio /= level
                if not actual:
                    # Fill sparse kit cells with labelled variations of other
                    # hits. Softer impacts have less stick noise and die sooner.
                    strength = (j + 1) / layers
                    cutoff = 5000 + strength * 14500 + index * 220
                    filt = signal.butter(2, cutoff, fs=RATE, output="sos")
                    audio = signal.sosfilt(filt, audio, axis=0)
                    audio *= np.exp(-np.arange(len(audio))[:, None] * (1 - strength + 0.02 * index) / 12000)
                # Pitched overlaps already taper to silence. Replacing the last
                # cycles there would introduce a second attack at the join.
                if not kit and len(audio) >= 4800 and start + len(samples) == frames:
                    audio = sustain(audio, pitch, min(28800, int(0.4 * len(audio)) + 2400))
                for view, size in [(audio, 28), (audio[::-1], 144)]:
                    view[:size] *= np.linspace(0, 1, size)[:, None]
                info = {
                    "stem": "drums" if kit else part.removesuffix("L").removesuffix("R"),
                    "startFrame": int(start),
                    "frames": len(samples),
                    "variant": not actual,
                    "articulation": style,
                    "root": pitch,
                    "layer": j,
                    "take": index + 1,
                }
                zone = write(name, pitch, minimum, audio, info)
                if kit:
                    zone["oneShot"] = True
                if not actual:
                    continue
                if part == "piano" and len(samples) >= 4800:
                    # A quiet damper resonance from the last cycles of this key.
                    tail = sustain(audio[: len(samples)], pitch, 22080)[len(samples) :]
                    tail[:480] *= np.linspace(0, 1, 480)[:, None]
                    length = min(len(tail), len(key_off))
                    tail[:length] += key_off[:length]
                    tail[-720:] *= np.linspace(1, 0, 720)[:, None]
                    write(
                        name + "-tail",
                        pitch,
                        minimum,
                        tail,
                        dict(
                            info,
                            articulation="sympathetic",
                            keyOff=key["file"],
                            keyOffSha256=key_hash,
                            keyOffLicence="CC0-1.0",
                        ),
                    )
                    zone["releaseSample"] = {"instrument": name + "-tail", "gain": 0.095 * expression}
                if part.startswith("guitar") or part == "bass":
                    zone["releaseSample"] = {"instrument": "lift", "gain": 0.009 * expression}
                at = start * steps / frames
                end = min(steps, int(np.ceil((start + len(samples)) * steps / frames)))
                fx = {
                    "delay": min(0.99, at - int(at)),
                    "take": index + 1,
                    "sample": name,
                    "gainCurve": [[0, expression]],
                }
                rows[track].append([int(at), voice_name(pitch), end - int(at), velocity, fx])

    if not rows:
        raise ValueError("No usable notes")
    if any(
        z.get("releaseSample", {}).get("instrument") == "lift"
        for item in bank.values()
        for z in item["zones"]
    ):
        contacts = Path(__file__).resolve().parents[1] / "performance/contacts"
        for entry in json.loads((contacts / "ledger.json").read_text())["files"]:
            path = contacts / entry["file"]
            # A stereo contact upmixes every mono guitar feeding the same
            # panner. At a hard pan the duplicated channels then sum at +6 dB.
            audio = read(path).mean(1, keepdims=True)
            for pitch in sorted({p for part, _, p in groups if part.startswith("guitar") or part == "bass"}):
                write(
                    "lift",
                    pitch,
                    0,
                    audio,
                    {"stem": path.name, "sourceSha256": sha(path), "articulation": "lift", "root": pitch},
                )
    channels, patterns = [], {}
    for name, notes in rows.items():
        part = routes[name]
        guitar = part.startswith("guitar")
        kit = part == "kit"
        patterns[name] = {"steps": steps, "notes": sorted(notes, key=lambda r: r[0] + r[4]["delay"])}
        bus = "kit" if kit else "band"
        layer = (
            2
            if guitar
            else 3
            if name == "kit-crash"
            else 1
            if kit or part == "strings" or name == "synth-pluck"
            else 0
        )
        channel = {
            "patch": "wavetable",
            "sample": notes[0][4]["sample"],
            "patterns": [name],
            "vol": 1,
            "locked": True,
            "layer": layer,
            "bus": bus,
            "pan": -1 if part == "guitarL" else 1 if guitar else 0,
            "sends": {"reverb": 0, "delay": 0, "chorus": 0},
        }
        if name in ("kit-closed", "kit-openHat"):
            channel["chokeGroup"] = 1
        if guitar:
            # The separated signal already contains a cabinet. Blend a quiet
            # parallel cabinet rather than driving the whole stem twice.
            channel["parallel"] = {
                "mix": 0.012,
                "inserts": [
                    {"type": "amp", "drive": 1.5, "tone": 6800},
                    {"type": "cabinet", "cutoff": 6200, "presence": -1},
                ],
            }
        if kit:
            channel["parallel"] = {
                "mix": 0.16,
                "inserts": [{"type": "width", "width": 1.35}, {"type": "room", "size": 1.25, "mix": 0.23}],
            }
        channels.append(channel)
    glue = {
        "type": "compressor",
        "threshold": -14,
        "knee": 5,
        "ratio": 1.15,
        "attack": 0.023,
        "release": 0.15,
    }
    buses = {
        k: {"gain": 1, "inserts": [glue, {"type": "room", "size": 0.87, "mix": wet}]}
        for k, wet in [("kit", 0.035), ("band", 0.012)]
    }
    song = {
        "name": directory.name + " notes",
        "bpm": bpm,
        "beatsPerBar": 4,
        "stepsPerBeat": 96,
        "loopBars": bars,
        "swing": 0,
        "humanize": 0,
        "masterGainDb": -2,
        "channels": channels,
        "patterns": patterns,
        "buses": buses,
        "intensity": [[0, 3]],
    }
    save(out / "notes.song.json", song)
    save(out / "instruments.json", bank)
    save(
        out / "ledger.json",
        {
            "sources": sources,
            "separateResidual": separate,
            "files": ledger,
            "method": "Harmonic masks or three drum bands, attack-aligned fades, level normalization, cycle-crossfaded pitched tails",
            "rights": "Inherit input rights. See bank/ledger.json for key-off and performance/contacts/ledger.json for lifts.",
        },
    )
    print(out, len(ledger), "samples", sum(map(len, rows.values())), "notes", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stems", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--bars", type=int, required=True)
    parser.add_argument("--separate-residual", action="store_true", help="Redistribute band bleed in strings.wav")
    args = parser.parse_args()
    build(args.stems, args.out, args.bars, separate=args.separate_residual)
