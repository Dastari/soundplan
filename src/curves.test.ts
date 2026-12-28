import { expect, it } from 'vitest';
import { compileSong } from './sequencer.js';
import { sourceSeconds, valueAt } from './curves.js';
import type { RowEffects, SongSource } from './types.js';

function probe(fx: RowEffects): SongSource {
  return {
    name: 'probe',
    bpm: 76,
    stepsPerBeat: 96,
    beatsPerBar: 4,
    loopBars: 4,
    swing: 0,
    humanize: 0,
    masterGainDb: -5,
    tempo: [
      [48, 60],
      [112, 180, 'linear'],
    ],
    channels: [{ sample: 'pickedGuitar', patch: 'pluck', vol: 0.8, pan: 0, patterns: ['p'] }],
    patterns: { p: { steps: 1536, notes: [[0, 'B4', 142, 0.616, fx]] } },
  };
}

it('tracks fractional checkpoints through a tempo jump and ramp', () => {
  const song = compileSong(probe({ pitchCurve: [[120, 100]], gainCurve: [[120, 0.5]] }));
  const curves = song.notes[0]!.curves!;
  for (let i = 0; i <= 142; i += 0.375) {
    const frac = Math.min(i / 120, 1);
    expect(valueAt(curves.pitch!, song.secondsAt(i))).toBeCloseTo(100 * frac, 1);
    expect(valueAt(curves.gain!, song.secondsAt(i))).toBeCloseTo(1 - frac / 2, 3);
  }
});
it('integrates the pitch history when seeking and holds the final pitch', () => {
  const c = [
    [0, 0],
    [1, 1200],
    [2, 0],
  ] as const;
  expect(sourceSeconds(c, 0.5)).toBeCloseTo((Math.SQRT2 - 1) / Math.LN2, 10);
  expect(sourceSeconds(c, 3)).toBeCloseTo(2 / Math.LN2 + 1, 10);
});
it('rejects ambiguous and malformed controls before sample loading', () => {
  for (const fx of [
    { pitchCurve: [[0, 0]], bendCents: 0 },
    { pitchCurve: [[0, 0]], slideCents: 2 },
    {
      pitchCurve: [
        [0, 0],
        [0, 1],
      ],
    },
    { pitchCurve: [[0, NaN]] },
    { pitchCurve: [] },
    { gainCurve: [[1, -1]] },
    { gainCurve: [[143, 0]] },
    { gainCurve: [[80, 0]], retrigger: 2 },
    {
      gainCurve: [
        [20, 1],
        [19, 0],
      ],
    },
  ] as RowEffects[])
    expect(() => compileSong(probe(fx))).toThrow(/Curve/);
});

it('bends and holds the curves of a note', () => {
  const bent = (u: number) => Math.expm1(3 * u) / Math.expm1(3);
  const song = compileSong(
    probe({
      gainCurve: [
        [0, 0.2, 'hold'],
        [40, 1, 0.6],
        [120, 0.5],
      ],
      pitchCurve: [[142, 200, -1]],
    }),
  );
  const { gain } = song.notes[0]!.curves!;
  expect(valueAt(gain!, song.secondsAt(39.9))).toBe(0.2);
  expect(valueAt(gain!, song.secondsAt(41))).toBeCloseTo(1, 2);
  // The tempo jumps and rises inside this segment. Its shape stays even in steps.
  for (const step of [50, 80, 110])
    expect(valueAt(gain!, song.secondsAt(step))).toBeCloseTo(1 - 0.5 * bent((step - 40) / 80), 2);
  expect(valueAt(gain!, song.secondsAt(140))).toBe(0.5);
  for (const shape of ['step', 1.1, NaN] as never[])
    expect(() =>
      compileSong(
        probe({
          gainCurve: [
            [0, 1, shape],
            [9, 0],
          ],
        }),
      ),
    ).toThrow();
});
