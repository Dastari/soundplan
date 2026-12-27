"""Pack independently decodable takes for a single browser download."""

import argparse
import hashlib
import io
import json
from collections import defaultdict
from pathlib import Path

import soundfile as sf
from note_bank import RATE, save, sha, voice_name


def reduce_takes(bank, song, ledger):
    """Keep duration representatives at each root without discarding velocity layers."""
    lookup = defaultdict(list)
    for name, item in bank.items():
        if name == "lift":
            continue
        groups = defaultdict(list)
        for zone in item["zones"]:
            groups[(zone["root"], zone["min"])].append(zone)
        item["zones"] = []
        for (root, minimum), group in sorted(groups.items()):
            limit = 4 if name.startswith("kit-") else 2

            def duration(z):
                return ledger["files"][z["file"]]["frames"]

            by_length = sorted(group, key=duration)
            n = min(limit, len(group))
            keep = [by_length[(i + 1) * len(group) // n - 1] for i in range(n)]
            item["zones"].extend(keep)
            # Remap explicit takes to the shortest retained sample that can
            # cover the original gate. Never substitute a different pitch.
            mapping = [
                next(i + 1 for i, z in enumerate(keep) if duration(z) >= duration(old)) for old in group
            ]
            lookup[name, voice_name(root)].append((minimum, mapping))
    for pattern in song["patterns"].values():
        for _, pitch, _, velocity, fx in pattern["notes"]:
            layers = lookup[fx["sample"], pitch]
            mapping = next(m for v, m in reversed(layers) if v <= velocity)
            fx["take"] = mapping[fx["take"] - 1]
    used = {z["file"] for item in bank.values() for z in item["zones"]}
    ledger["files"] = {k: v for k, v in ledger["files"].items() if k in used}


def pack(source, output, compression, compact=False):
    if compression is not None and not 0 <= compression <= 1:
        raise ValueError("Choose compression between 0 and 1")
    output.mkdir(parents=True, exist_ok=False)
    bank = json.loads((source / "instruments.json").read_text())
    ledger = json.loads((source / "ledger.json").read_text())
    song = json.loads((source / "notes.song.json").read_text())
    if compact:
        reduce_takes(bank, song, ledger)
    ledger["compact"] = compact
    index, encoded = {}, {}
    with (output / "samples.bin").open("xb") as bundle:
        for name, record in ledger["files"].items():
            if Path(name).name != name or not name.endswith(".flac"):
                raise ValueError("Expected a local FLAC file")
            path = source / name
            digest = sha(path)
            if digest != record["sha256"]:
                raise ValueError("Changed source: " + name)
            if compression is None:
                data = path.read_bytes()
            elif digest not in encoded:
                samples, rate = sf.read(path, dtype="float32")
                if rate != RATE:
                    raise ValueError("Expected 48 kHz takes")
                stream = io.BytesIO()
                sf.write(stream, samples, RATE, format="OGG", subtype="OPUS", compression_level=compression)
                data = stream.getvalue()
            if digest not in encoded:
                encoded[digest] = ([bundle.tell(), len(data)], hashlib.sha256(data).hexdigest())
                bundle.write(data)
            index[name], record["packedSha256"] = encoded[digest]
    if compression is not None:

        def rename(key):
            return key.removesuffix(".flac") + ".opus"

        index = {rename(k): v for k, v in index.items()}
        ledger["files"] = {rename(k): dict(v, sourceFile=k) for k, v in ledger["files"].items()}
        for item in bank.values():
            for zone in item["zones"]:
                zone["file"] = rename(zone["file"])
    ledger.update(compression=compression, bundleSha256=sha(output / "samples.bin"))
    save(output / "ledger.json", ledger)
    for name, value in [("instruments.json", bank), ("index.json", index), ("notes.song.json", song)]:
        (output / name).write_text(json.dumps(value, separators=(",", ":")) + "\n")
    print(
        output,
        sum(p.stat().st_size for p in output.iterdir() if p.name != "ledger.json"),
        "bytes including score, index and map",
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--compression", type=float, help="0 to 1 for Opus, omit to keep FLAC")
    parser.add_argument("--compact", action="store_true", help="Keep two takes per layer or four for kit")
    args = parser.parse_args()
    pack(args.source, args.output, args.compression, args.compact)
