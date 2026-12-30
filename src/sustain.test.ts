import { it, expect } from 'vitest';
import { guitarString } from './sustain.js';

const opts = { rate: 24000, root: 69, seconds: 1.6, rise: 0.55 };
function strength(x: Float32Array, at: number, hz: number) {
  let a = 0,
    b = 0;
  const start = Math.round(opts.rate * at);
  const size = opts.rate / 10;
  for (let i = 0; i < size; i++) {
    const w = (2 * Math.PI * hz * i) / opts.rate;
    a += Math.cos(w) * x[start + i]!;
    b += Math.sin(w) * x[start + i]!;
  }
  return (Math.hypot(a, b) * 2) / size;
}

it('lets the octave emerge on the same held note, without retuning its attack', () => {
  const held = guitarString({ ...opts, harmonic: 2 });
  const ordinary = guitarString(opts);
  expect(strength(ordinary, 1.4, 440)).toBeGreaterThan(0.1);
  expect(strength(held, 1.4, 880)).toBeGreaterThan(0.1);
  expect(strength(held, 1.4, 440)).toBeLessThan(strength(held, 0, 440) * 0.5);
  expect(strength(held, 1.4, 880)).toBeGreaterThan(3 * strength(held, 1.4, 440));
  expect(strength(held, 0.02, 440)).toBeCloseTo(strength(ordinary, 0.02, 440), 1);
});

it('places the pickup at a node of the even modes when centred', () => {
  const neck = guitarString({ ...opts, pickup: 0.5, harmonic: 2 });
  const bridge = guitarString({ ...opts, pickup: 0.12 });
  expect(strength(neck, 0, 880)).toBeLessThan(strength(bridge, 0, 880) * 0.1);
  expect(strength(neck, 1.4, 880)).toBeLessThan(0.001);
  expect(strength(neck, 0, 440)).toBeGreaterThan(0.1);
});

it('makes a repeatable finite one-note buffer with silent ends', () => {
  for (const rate of [16000, 44100, 48000]) {
    const args = { rate, seconds: 0.16, root: 32 };
    const x = guitarString(args);
    expect(x.length).toBe(Math.round(rate * 0.16));
    expect(Math.abs(x[0]!) + Math.abs(x.at(-1)!)).toBe(0);
    expect(x.every((y) => Math.abs(y) <= 1)).toBe(true);
    const again = guitarString(args);
    expect(x.every((y, i) => y === again[i])).toBe(true);
    expect(guitarString({ ...args, velocity: 0 }).every((y) => y === 0)).toBe(true);
  }
});

it('rejects invalid positions, durations, keys, or inaudible harmonics', () => {
  for (const change of [
    { pickup: 0 },
    { pluck: Infinity },
    { rate: 9000 },
    { root: 60.3 },
    { velocity: NaN },
    { seconds: -1 },
    { seconds: 600 },
    { rise: 0 },
    { rise: 5 },
    { harmonic: 1.5 },
    { root: 100, harmonic: 4, rate: 16000 },
  ]) {
    expect(() => guitarString({ ...opts, ...change })).toThrow();
  }
});

it('moves sustain into upper modes on the held string without a second pick', () => {
  const feedback = [
    { seconds: 0, partials: [0, 1] },
    { seconds: 0.51, partials: [0, 1] },
    { seconds: 0.82, partials: [0, 0, 0.45, 0.8] },
  ];
  const x = guitarString({ ...opts, rise: 0.04, feedback });
  const fixed = guitarString({ ...opts, rise: 0.04, harmonic: 2 });
  expect(x.slice(0, 12000)).toEqual(fixed.slice(0, 12000));
  expect(strength(x, 1.38, 1320)).toBeGreaterThan(0.04);
  expect(strength(x, 1.38, 1760)).toBeGreaterThan(0.08);
  expect(strength(x, 1.38, 880)).toBeLessThan(0.02);
  const centered = guitarString({ ...opts, pickup: 0.5, feedback });
  expect(strength(centered, 1.4, 1760)).toBeLessThan(0.001);
  expect(guitarString({ ...opts, feedback, velocity: 0, rattle: 1 }).every((v) => v === 0)).toBe(true);
});
it('lets a hard pluck hit the next fret and lets the buzz die before the sustain', () => {
  for (const rate of [16000, 44100, 96000]) {
    const play = (velocity: number, rattle: number) =>
      guitarString({ root: 64, seconds: 0.34, rate, velocity, rattle });
    const dry = play(1, 0),
      hard = play(1, 0.82);
    expect(hard).toEqual(play(1, 0.82));
    expect(hard.every((x) => Number.isFinite(x) && Math.abs(x) <= 1)).toBe(true);
    expect(hard.some((x, i) => i < rate * 0.05 && Math.abs(x - dry[i]!) > 0.005)).toBe(true);
    expect(hard.slice(rate * 0.24)).toEqual(dry.slice(rate * 0.24));
    expect(play(0.06, 0.82)).toEqual(play(0.06, 0));
    expect(Math.abs(hard[0]!)).toBe(0);
    expect(Math.abs(hard.at(-1)!)).toBe(0);
  }
});
it('rejects invalid contact, feedback timing, strengths and unsupported modes', () => {
  const first = { seconds: 0, partials: [1] };
  for (const feedback of [
    [],
    [{ seconds: 0.01, partials: [1] }],
    [first, first],
    [first, { ...first, seconds: 1e-7 }],
    [first, { ...first, seconds: 2 }],
    [first, { ...first, seconds: NaN }],
    [{ seconds: 0, partials: [] }],
    [{ seconds: 0, partials: [Number.NaN] }],
    [{ seconds: 0, partials: [1.01] }],
    [{ seconds: 0, partials: [-0.2] }],
    [{ seconds: 0, partials: Array(9).fill(0) }],
    Array(65).fill(first),
  ])
    expect(() => guitarString({ ...opts, feedback })).toThrow();
  for (const rattle of [-0.001, NaN, 1.001]) expect(() => guitarString({ ...opts, rattle })).toThrow();
  expect(() =>
    guitarString({ ...opts, rate: 16000, root: 100, feedback: [{ seconds: 0, partials: [0, 0, 0, 1] }] }),
  ).toThrow(/bandwidth/);
});
