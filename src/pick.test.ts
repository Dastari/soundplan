import { expect, it } from 'vitest';
import { guitarStroke } from './metal.js';
import { pickedString } from './pick.js';
import { compileSong } from './sequencer.js';

const base = {
  tuning: ['D2', 'A2', 'D3', 'G3'],
  frets: [2, 2, 2, null],
  step: 0,
  length: 20,
  depth: 2,
  rake: 2,
  velocity: 1,
  falloff: 0.8,
  samples: { down: 'hard', up: 'brush' },
};

it('reaches a different pair of strings from each end of the same grip', () => {
  const down = guitarStroke(base);
  const up = guitarStroke({ ...base, direction: 'up' });
  expect(down.map((n) => n.slice(0, 4))).toEqual([
    [0, 'E2', 20, 1],
    [2, 'B2', 18, 0.8],
  ]);
  expect(up.map((n) => n.slice(0, 4))).toEqual([
    [0, 'E3', 20, 1],
    [2, 'B2', 18, 0.8],
  ]);
  expect(up.map((n) => n[4]?.sample)).toEqual(['brush', 'brush']);
  expect(down.map((n) => n[4]?.sample)).toEqual(['hard', 'hard']);
});

it('keeps the direction of a single-string return through score compilation', () => {
  const grip = { ...base, frets: [2], depth: 1 };
  const notes = [...guitarStroke(grip), ...guitarStroke({ ...grip, direction: 'up', step: 24 })];
  const song = compileSong({
    name: 'Repeat',
    bpm: 100,
    stepsPerBeat: 96,
    beatsPerBar: 4,
    loopBars: 1,
    swing: 0,
    humanize: 0,
    masterGainDb: -3,
    channels: [{ patch: 'pluck', sample: 'hard', vol: 1, pan: 0, patterns: ['bar'] }],
    patterns: { bar: { steps: 384, notes } },
  });
  expect(song.notes.map((n) => n.effects?.sample)).toEqual(['hard', 'brush']);
  expect(song.notes[0]!.frequency).toBe(song.notes[1]!.frequency);
});

it('changes pick colour after matching level and accounting for reversed polarity', () => {
  const opts = { rate: 48000, root: 40, seconds: 0.24 };
  const down = pickedString({ ...opts, direction: 'down' });
  const up = pickedString({ ...opts, direction: 'up' });
  let xx = 0,
    yy = 0,
    xy = 0;
  for (let i = 0; i < 1920; i++) {
    xx += down[i]! ** 2;
    yy += up[i]! ** 2;
    xy += down[i]! * up[i]!;
  }
  expect(Math.abs(xy) / Math.sqrt(xx * yy)).toBeLessThan(0.95);
  const same = pickedString({ ...opts, direction: 'up' });
  const next = pickedString({ ...opts, direction: 'up', take: 2 });
  expect(up.every((x, i) => x === same[i] && Math.abs(x) <= 1)).toBe(true);
  expect(up.some((x, i) => Math.abs(x - next[i]!) > 0.01)).toBe(true);
  expect(Math.abs(up[0]!) + Math.abs(up.at(-1)!)).toBe(0);
  expect(pickedString({ ...opts, direction: 'down', velocity: 0 }).every((x) => x === 0)).toBe(true);
});
it('rejects unreachable, silent or invalid strokes', () => {
  for (const bad of [
    { depth: 0 },
    { depth: 1.5 },
    { depth: 4 },
    { falloff: 0 },
    { falloff: 1.5 },
    { samples: { up: ' ', down: 'DI' } },
  ])
    expect(() => guitarStroke({ ...base, ...bad })).toThrow();
  for (const bad of [{ contact: NaN }, { contact: 1.1 }, { take: 0 }, { take: 1.5 }])
    expect(() => pickedString({ rate: 48000, root: 40, seconds: 0.2, direction: 'down', ...bad })).toThrow();
});
