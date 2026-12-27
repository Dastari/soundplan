import io
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf
from note_bank import RATE, build, pitch_tracks, roots, split_residual, sustain, voice_name, voices
from note_pack import pack


class NoteBankTest(unittest.TestCase):
    def setUp(self):
        self.t = np.arange(RATE) / RATE

    def tone(self, hz):
        return np.sin(2 * np.pi * hz * self.t).astype("f")

    def test_two_chord_voices_are_separately_tunable(self):
        x = (self.tone(220) + self.tone(330))[:, None]
        midi, scores = pitch_tracks(x, 40, 77)
        self.assertEqual(set(roots(midi, scores.mean(0), 2)), {57, 64})
        a, b = voices(x, [57, 64])
        for y, target, other in ((a, 220, 330), (b, 330, 220)):
            energy = abs(np.fft.rfft(y[:, 0]))
            self.assertGreater(energy[target], 20 * energy[other])
        held = sustain(a, 57, RATE // 2)
        self.assertGreater(len(held), len(a) + RATE // 3)
        self.assertLess(np.max(abs(np.diff(held[:, 0]))), 0.08)
        self.assertAlmostEqual(held[-1, 0], 0)

    def test_split_rejects_low_bleed_and_conserves_stereo(self):
        residual = np.column_stack((self.tone(55) + self.tone(440), self.tone(329)))
        stems = {"strings": residual, "drums": residual * 0, "bass": residual * 0}
        parts = split_residual(stems)
        np.testing.assert_allclose(sum(parts.values()), residual, atol=1e-6)
        levels = abs(np.fft.rfft(parts["strings"][:, 0]))
        self.assertGreater(levels[440], 30 * levels[55])
        self.assertGreater(abs(np.fft.rfft(parts["bass"][:, 0]))[55], 20000)
        with self.assertRaisesRegex(ValueError, "aligned"):
            split_residual({"strings": residual})

    def test_synth_pick_is_not_duplicated_on_chord_notes(self):
        x = (self.tone(220) + self.tone(330))[:, None]
        x[720] += 1
        lead, other = voices(x, [57, 64], keep_attack=True)
        dry = voices(x, [57, 64])
        np.testing.assert_allclose((lead + other)[:1900], x[:1900], atol=1e-6)
        np.testing.assert_array_equal(other, dry[1])
        np.testing.assert_allclose(lead[RATE // 2 :], dry[0][RATE // 2 :], atol=1e-5)

    def test_stereo_tracks_and_release_sources(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            x = np.column_stack((self.tone(220), self.tone(330)))
            for part in ("guitar", "piano", "bass", "strings", "synth"):
                sf.write(root / (part + ".wav"), 0.2 * x, RATE)
            raw = root / "bank"
            build(root, raw, 1)
            pack(raw, root / "small", 0.86, compact=True)
            song = json.loads((root / "small/notes.song.json").read_text())
            self.assertNotEqual(song["patterns"]["guitarL"], song["patterns"]["guitarR"])
            bank = json.loads((root / "small/instruments.json").read_text())
            self.assertEqual(bank["piano-key"]["zones"][0]["releaseSample"]["instrument"], "piano-key-tail")
            note = song["patterns"]["piano"]["notes"][0]
            zone = next(z for z in bank["piano-key"]["zones"] if voice_name(z["root"]) == note[1])
            self.assertAlmostEqual(zone["releaseSample"]["gain"], 0.095 * note[4]["gainCurve"][0][1])
            self.assertTrue(any(z["root"] == 57 for z in bank["lift"]["zones"]))
            for z in bank["lift"]["zones"]:
                self.assertEqual(sf.info(raw / z["file"].replace(".opus", ".flac")).channels, 1)
            ledger = json.loads((root / "small/ledger.json").read_text())
            for item in bank.values():
                for z in item["zones"]:
                    self.assertIn(z["file"], ledger["files"])

    def test_renderable_events_and_packed_variants(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            x = np.zeros((RATE, 2), "f")
            for i in (0, 10100, 26300, 35200):
                x[i : i + 7200] = (self.tone(90)[:7200] * np.exp(-self.t[:7200] * 24))[:, None]
            sf.write(root / "drums.wav", x, RATE)
            raw = root / "bank"
            build(root, raw, 1)
            with self.assertRaises(FileExistsError):
                build(root, raw, 1)
            score = json.loads((raw / "notes.song.json").read_text())
            self.assertNotIn("recording", score)
            notes = score["patterns"]["kit-kick"]["notes"]
            self.assertTrue(any(row[4]["delay"] > 0 for row in notes))
            bank = json.loads((raw / "instruments.json").read_text())
            for instrument in bank.values():
                layers = [z["min"] for z in instrument["zones"]]
                self.assertEqual(len(set(layers)), 5)
                self.assertGreaterEqual(min(layers.count(level) for level in set(layers)), 4)
            for mode in (None, 0.86):
                folder = root / str(mode)
                pack(raw, folder, mode)
                payload = (folder / "samples.bin").read_bytes()
                ranges = json.loads((folder / "index.json").read_text())
                bank = json.loads((folder / "instruments.json").read_text())
                for zone in bank["kit-kick"]["zones"]:
                    i, size = ranges[zone["file"]]
                    clip = sf.info(io.BytesIO(payload[i : i + size]))
                    self.assertEqual(clip.samplerate, RATE)
                    self.assertEqual(clip.format, "FLAC" if mode is None else "OGG")
            next(raw.glob("*.flac")).write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Changed source"):
                pack(raw, root / "changed", None)


if __name__ == "__main__":
    unittest.main()
