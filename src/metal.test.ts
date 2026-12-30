import { expect, it } from 'vitest';
import { guitarRig, guitarStroke, kickStrike } from './metal.js';
import { compileSong } from './sequencer.js';
import type { SongSource } from './types.js';

const strum = {
  tuning: ['D2', 'A2', 'D3', 'G3', 'B3', 'E4'],
  frets: [2, 2, 2],
  step: 12,
  length: 24,
  velocity: 0.95,
};

it('keeps a common stop and writes every picked string as an editable note', () => {
  const notes = guitarStroke({ ...strum, rake: 2, mute: 0.8, take: 2 });
  expect(notes.map((n) => n.slice(0, 3))).toEqual([
    [12, 'E2', 24],
    [14, 'B2', 22],
    [16, 'E3', 20],
  ]);
  for (const n of notes) expect(n[4]).toMatchObject({ take: 2, damping: 0.8, releaseMs: 26 });
  const up = guitarStroke({ ...strum, frets: [null, 0, 2, 2], direction: 'up', cents: -4 });
  expect(up.map((n) => n[1])).toEqual(['A3', 'E3', 'A2']);
  expect(up[0]![4]!.pitchCurve?.at(-1)).toEqual([6, -4]);
  expect(up[0]![4]!.releaseMs).toBeGreaterThan(notes[0]![4]!.releaseMs!);
});

it('serializes both rhythm players and the lead without audio layers or a new runtime format', () => {
  const score: SongSource = {
    name: 'guitar test',
    bpm: 100,
    swing: 0,
    masterGainDb: -5,
    beatsPerBar: 4,
    stepsPerBeat: 96,
    loopBars: 1,
    patterns: { a: { steps: 384, notes: guitarStroke({ ...strum, length: 3 }) } },
    channels: (['left', 'right', 'lead'] as const).map((part) => ({
      patch: 'pluck',
      sample: 'riff',
      vol: 0.8,
      patterns: ['a'],
      inserts: guitarRig(part),
    })),
  };
  const doc = JSON.parse(JSON.stringify(score));
  expect(doc.recording).toBeUndefined();
  const played = compileSong(doc);
  expect(played.notes).toHaveLength(9);
  expect(played.notes.every((n) => n.effects?.pitchCurve)).toBe(true);
  for (const ch of score.channels) {
    const types = ch.inserts!.map((i) => i.type);
    expect(types).toContain('highGain');
    expect(types.indexOf('cabinet')).toBeGreaterThan(types.indexOf('highGain'));
  }
  expect(guitarRig('left')).not.toEqual(guitarRig('right'));
});

it('rejects strokes that would lose strings or yield unplayable rows', () => {
  for (const change of [
    { rake: 12 },
    { step: -1 },
    { velocity: 0 },
    { cents: Infinity },
    { mute: 2 },
    { take: 0 },
    { frets: [null] },
    { frets: [1.1] },
    { frets: [-1] },
    { frets: [0, 1, 2, 3, 4, 5, 6] },
    { tuning: ['G9'], frets: [1] },
  ])
    expect(() => guitarStroke({ ...strum, ...change })).toThrow();
});

it('produces distinct reproducible strikes with a short body between double kicks', () => {
  const rate = 48000;
  const hit = kickStrike(rate, 0.9);
  expect(hit).toHaveLength(rate / 2);
  expect(Math.abs(hit[0]!)).toBe(0);
  expect(Math.abs(hit.at(-1)!)).toBe(0);
  expect(hit.every((x) => Math.abs(x) < 1)).toBe(true);
  const kick = kickStrike(rate, 0.9);
  expect(hit.every((x, i) => x === kick[i])).toBe(true);
  expect(kickStrike(rate, 0.9, 2)[37]).not.toBe(hit[37]);
  expect(kickStrike(rate, 0.4)[37]).not.toBe(hit[37]);
  const energy = (ms: number) => hit.slice(ms * 48, (ms + 20) * 48).reduce((a, x) => a + x * x, 0);
  expect(energy(10)).toBeGreaterThan(100);
  expect(energy(120)).toBeLessThan(energy(10) * 0.01);
  for (const args of [
    [0, 1],
    [48000, NaN],
    [44100, 1, 0],
    [44100, 1, 1, 200],
  ] as const)
    expect(() => kickStrike(args[0], args[1], args[2], args[3])).toThrow();
});
