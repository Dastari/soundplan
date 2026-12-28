import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  durationWarnings,
  compileSong,
  type InstrumentMap,
  type RowEffects,
  type SongSource,
} from './index.js';

const source: SongSource = {
  name: 'duration',
  bpm: 60,
  stepsPerBeat: 1,
  beatsPerBar: 4,
  loopBars: 2,
  swing: 0,
  masterGainDb: 0,
  channels: [{ patch: 'pluck', sample: 'alias', patterns: ['a'], vol: 1 }],
  patterns: {
    a: {
      steps: 8,
      notes: [
        [0, 'G2', 4, 0.7],
        [4, 'G2', 2, 0.7],
      ],
    },
  },
};
const song = compileSong(source);
const map: InstrumentMap = JSON.parse(readFileSync('performance/instruments.json', 'utf8'));
map.alias = { alias: 'fingerNylon', attack: 0, release: 0 };
it('checks actual contacts, aliases and decoded nylon length', () => {
  const warnings = durationWarnings(song, map, (file) => (file === 'nylon-low-0.opus' ? 117510 / 48000 : 8));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatchObject({ file: 'nylon-low-0.opus', take: 1, gate: 4 });
  expect(warnings[0]!.shortfall).toBeCloseTo(1.252, 3);
  expect(durationWarnings(song, map, () => 5)).toEqual([]);
});
it('accounts for entry, tuning, pitch, pedal and valid loops', () => {
  const z = { file: 'sample', root: 43, min: 0, offset: 0.1, cents: 1200 };
  const bank = { alias: { zones: [z], attack: 0, release: 0 } };
  const note = {
    ...song.notes[0]!,
    holdSeconds: 1,
    effects: { legatoMs: 200 },
    curves: {
      pitch: [
        [0, 0],
        [4, 1200],
      ] as const,
      gain: undefined,
    },
  };
  const one = { ...song, notes: [note] };
  const length = 0.2 + 2 * (4 / Math.LN2 + 1);
  expect(durationWarnings(one, bank, () => length)[0]!.available).toBeCloseTo(4.5);
  expect(durationWarnings(song, bank, () => 4.1)[0]!.available).toBeCloseTo(2);
  Object.assign(z, { loop: [0.1, 1] });
  expect(durationWarnings(one, bank, () => 1)).toEqual([]);
  expect(durationWarnings(one, bank, () => 0.9)).toHaveLength(1);
  Object.assign(z, { oneShot: true });
  expect(durationWarnings(one, bank, () => 0.9)).toEqual([]);
});
it('counts a release of the row, and leaves ringing takes alone', () => {
  const bank: InstrumentMap = {
    alias: { zones: [{ file: 'sample', root: 43, min: 0 }], attack: 0, release: 2 },
  };
  const row = (effects: RowEffects) => ({ ...song, notes: [{ ...song.notes[1]!, effects }] });
  expect(durationWarnings(row({}), bank, () => 2.1)).toEqual([]);
  expect(durationWarnings(row({ releaseMs: 80 }), bank, () => 2.1)).toEqual([]);
  const [warning] = durationWarnings(row({ releaseMs: 500 }), bank, () => 2.1);
  expect(warning).toMatchObject({ gate: 2, release: 0.5, required: 2.5 });
  expect(warning!.shortfall).toBeCloseTo(0.4);
  bank.alias!.ring = true;
  expect(durationWarnings(row({ releaseMs: 500 }), bank, () => 0.5)).toEqual([]);
});
