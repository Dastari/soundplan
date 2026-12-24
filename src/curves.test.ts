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
