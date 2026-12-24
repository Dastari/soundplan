"""Measure the three public A/B passages and optional local full-track comparisons."""
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

RATE = 48000
WINDOW = RATE // 10
parser = argparse.ArgumentParser()
parser.add_argument("output", type=Path)
parser.add_argument("--pair", nargs=3, action="append", default=[],
                    metavar=("NAME", "REFERENCE", "RENDER"))
parser.add_argument("--listen", action="store_true")
parser.add_argument("--parts", action="store_true")
parser.add_argument("--pairs-only", action="store_true")
args = parser.parse_args()
out = args.output


def read(path):
    data, rate = sf.read(path, dtype="float32", always_2d=True)
    if rate != RATE or data.shape[1] != 2:
        raise ValueError(f"Expected 48 kHz stereo in {path}")
    return data


def metrics(data):
    mid = data.mean(axis=1).astype("float64")
    frames = mid[:len(mid) // WINDOW * WINDOW].reshape(-1, WINDOW)
    energy = np.mean(frames ** 2, axis=1)
    rise = np.percentile(np.diff(10 * np.log10(energy + 1e-12)), 95)
    power = np.sum(abs(np.fft.rfft(frames * np.hanning(WINDOW))) ** 2, axis=0)
    if power.sum() == 0:
        raise ValueError("Empty recording")
    return np.array([rise, *(10 * np.log10(power[a:b].sum() / power.sum())
                              for a, b in [(150, 650), (650, 1600)])])


def loudness(data):
    # Read the final integrated R128 value, even on short passages with a quiet tail.
    log = subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-f", "f32le", "-ar", str(RATE), "-ac", "2",
         "-i", "-", "-af", "ebur128=metadata=1:peak=true,ametadata=print:file=-",
         "-f", "null", "-"],
        input=data.astype("<f4").tobytes(), stdout=subprocess.PIPE, check=True
    ).stdout.decode()
    stats = dict(line.split("=", 1) for line in log.splitlines() if line.startswith("lavfi.r128."))
    return float(stats["lavfi.r128.I"]), 20 * np.log10(float(stats["lavfi.r128.true_peak"]) + 0.0005)


def compare(name, versions, start, end):
    clips = {k: v[round(start * RATE):round(end * RATE)] for k, v in versions.items()}
    if len(set(map(len, clips.values()))) != 1:
        raise ValueError(f"Unequal lengths in {name}")
    levels = {k: loudness(v) for k, v in clips.items()} if args.listen else {}
    target = min([-18] + [i - peak - 1 for i, peak in levels.values()])
    for key, clip in clips.items():
        print(f"{name:14} {key:10}", *[f"{x:7.2f}" for x in metrics(clip)])
        if args.listen:
            gain = 10 ** ((target - levels[key][0]) / 20)
            path = out / f"{name}-{key}.flac"
            sf.write(path, clip * gain, RATE, subtype="PCM_24")
            level, peak = loudness(read(path))
            if abs(level - target) > 0.02 or peak > -0.95:
                raise ValueError(f"Check listening level for {path}, {level:.3f} LUFS, {peak:.2f} dBTP")
            print(f"  {level:.3f} LUFS, {peak:.2f} dBTP")


print("Trial          Source        Rise Presence Treble (dB)")
if args.pairs_only and not args.pair:
    parser.error("--pairs-only needs at least one --pair")
for title, runs in [] if args.pairs_only else [
    ("06-theme-finale-v02b", [("band", 52.8, 58.8), ("band-long", 52.8, 105.6),
                              ("theme", 0, 130.8)]),
    ("18-classical-guitar", [("nylon", 0, 6), ("nylon-long", 0, 19)]),
    ("03-theme-development", [("bows", 18, 24)]),
]:
    score = json.loads(Path(f"examples/{title}.song.json").read_text())
    reference = np.concatenate([read(Path("phrases") / c["file"])[:c["frames"]]
                                for c in score["recording"][0]["clips"]])
    versions = {"reference": reference}
    for variant in ("before", "after"):
        versions[variant] = read(out / f"{title}-{variant}.wav")[72:]
    if args.parts and title.startswith("06"):
        for part in ("lead", "band"):
            data = read(out / f"{title}-{part}.wav")[72:]
            cut = round(52.8 * RATE)
            if np.any(data[cut - 2 * RATE:cut]) or not np.any(data[cut:cut + 6 * RATE]):
                raise ValueError(f"Expected silent rest followed by a sounding {part}")
            print(f"{part} rest     96000 silent stereo frames")
            if args.listen:
                sf.write(out / f"rest-{part}.flac", data[cut - 2 * RATE:cut + 6 * RATE],
                         RATE, subtype="PCM_24")
    if args.parts and title.startswith("03") and args.listen:
        data = read(out / f"{title}-no-piano.wav")[72:]
        sf.write(out / "bows-no-piano.flac", data[18 * RATE:24 * RATE], RATE, subtype="PCM_24")
    for run in runs:
        compare(run[0], versions, *run[1:])

for name, ref, trial in args.pair:
    ref = read(ref)
    compare(Path(name).name, {"reference": ref, "trial": read(trial)[72:]}, 0, len(ref) / RATE)
