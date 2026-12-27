import { expect, it } from 'vitest';
import { arrangeEncounter, type Encounter } from './encounter.js';
import { compileSong } from './sequencer.js';
import type { SongSource } from './types.js';

const source: SongSource = {
  name: 'encounter-test',
  bpm: 60,
  stepsPerBeat: 4,
  beatsPerBar: 4,
  loopBars: 10,
  swing: 0,
  masterGainDb: 0,
  channels: [{ patch: 'pluck', vol: 1, patterns: ['base'] }],
  patterns: {
    base: {
      steps: 160,
      notes: [
        [0, 'A3', 24],
        [144, 'C3', 3],
      ],
    },
  },
  intensity: [[0, 3]],
};
const plan: Encounter = {
  engageAt: 4.1,
  clearAt: 15,
  combatBpm: 120,
  fill: [
    {
      channel: { patch: 'wavetable', vol: 1, sample: 'snare' },
      notes: [
        [0, 'D2', 2, 0.5, { take: 2 }],
        [14, 'D2', 2],
      ],
    },
  ],
  layers: [
    {
      channel: { patch: 'subtractive', vol: 0.4 },
      notes: [
        [4, 'E2', 1],
        [0, 'E2', 1],
      ],
    },
  ],
};
it('follows the accelerated transport back to calm, preserving the melody', () => {
  const result = arrangeEncounter(source, plan);
  const song = compileSong(result);
  expect(result.intensity).toEqual([
    [0, 0],
    [32, 3],
    [96, 0],
  ]);
  expect(song.secondsAt(32)).toBe(8);
  expect(song.secondsAt(48)).toBeCloseTo(8 + 4 * Math.log(2));
  expect(song.secondsAt(80)).toBeLessThan(15);
  expect(song.secondsAt(96)).toBeGreaterThan(15);
  expect(song.secondsAt(144) - song.secondsAt(112)).toBeCloseTo(8);
  expect(song.notes.filter((n) => n.channel === 1).map((n) => n.step)).toEqual([32, 46]);
  expect(song.notes.find((n) => n.channel === 1)?.take).toBe(2);
  expect(song.notes.filter((n) => n.channel === 2).map((n) => n.step)).toEqual([
    32, 36, 48, 52, 64, 68, 80, 84,
  ]);
  expect(song.notes.filter((n) => n.channel === 0).map((n) => n.midi)).toEqual([57, 48]);
  expect(source.channels.length).toBe(1);
  expect(source.intensity).toEqual([[0, 3]]);
});
it('can enter at the first sample and return after a single accelerating bar', () => {
  const cue = arrangeEncounter(source, { ...plan, engageAt: 0, clearAt: 0.1 });
  expect(cue.intensity).toEqual([
    [0, 3],
    [16, 0],
  ]);
  expect(cue.tempo).toEqual([
    [0, 60],
    [16, 120, 'linear'],
    [32, 60, 'linear'],
  ]);
});
it('rejects incompatible clocks, truncated transitions and spill into another bar', () => {
  expect(() => arrangeEncounter({ ...source, tempo: [[0, 80]] }, plan)).toThrow(/constant/);
  expect(() => arrangeEncounter(source, { ...plan, clearAt: 40 })).toThrow(/return/);
  expect(() => arrangeEncounter(source, { ...plan, engageAt: 36, clearAt: 40 })).toThrow(/entry/);
  expect(() => arrangeEncounter(source, { ...plan, clearAt: NaN })).toThrow(/times/);
  expect(() =>
    arrangeEncounter(source, { ...plan, fill: [{ ...plan.fill[0]!, notes: [[15, 'D2', 2]] }] }),
  ).toThrow(/one bar/);
});
