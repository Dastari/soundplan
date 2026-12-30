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

it('limits a late finger touch to its interval and keeps both edges continuous', () => {
  const touch = { seconds: 0.25, duration: 0.05, damping: 0.7, drive: 0.65, scrape: 0.41 };
  for (const rate of [16000, 44100, 96000]) {
    const note = { rate, root: 64, seconds: 0.48, rattle: 0.8 };
    const plain = guitarString(note);
    const played = guitarString({ ...note, touch });
    const start = Math.round(0.25 * rate),
      end = Math.round(0.3 * rate);
    expect(played.length).toBe(plain.length);
    expect(played.every((x, i) => (i > start && i < end - 1) || x === plain[i])).toBe(true);
    expect(played.some((x, i) => Math.abs(x - plain[i]!) > 0.08)).toBe(true);
    const idle = guitarString({ ...note, touch: { seconds: 0.25, duration: 0.05 } });
    expect(idle.every((x, i) => x === plain[i])).toBe(true);
    const tail = guitarString({ ...note, touch: { ...touch, seconds: 0.43 } });
    expect(Math.abs(tail.at(-1)!)).toBe(0);
    expect(tail.every((x) => Math.abs(x) <= 1)).toBe(true);
  }
});

it('excites the chosen partial at different frets and respects a pickup node', () => {
  for (const [root, f] of [
    [57, 220],
    [69, 440],
  ] as const) {
    const touch = { seconds: 0.4, duration: 0.2, partial: 3, drive: 1 };
    function difference(pickup: number) {
      const note = { ...opts, seconds: 0.7, root, pickup };
      const plain = guitarString(note);
      return guitarString({ ...note, touch }).map((x, i) => x - plain[i]!);
    }
    const extra = difference(0.13);
    expect(strength(extra, 0.43, 3 * f)).toBeGreaterThan(0.09);
    expect(strength(extra, 0.43, f)).toBeLessThan(0.002);
    expect(strength(difference(1 / 3), 0.43, 3 * f)).toBeLessThan(1e-6);
  }
});

it('separates damping, friction and repeatable takes on a single string', () => {
  const note = { ...opts, seconds: 0.23, rise: 0.08 };
  const touch = { seconds: 0.1, duration: 0.1 };
  const plain = guitarString(note);
  const muted = guitarString({ ...note, touch: { ...touch, damping: 1 } });
  const peak = Math.round(opts.rate * 0.132);
  expect(strength(muted, 0.1, 440)).toBeLessThan(strength(plain, 0.1, 440) * 0.6);
  expect(Math.abs(muted[peak]!)).toBeLessThan(1e-6);
  const scratch = (take: number, velocity = 1) =>
    guitarString({ ...note, velocity, touch: { ...touch, take, scrape: 1 } });
  const one = scratch(1);
  expect(one).toEqual(scratch(1));
  expect(scratch(2).some((x, i) => Math.abs(x - one[i]!) > 0.08)).toBe(true);
  expect(scratch(2, 0).every((x) => x === 0)).toBe(true);
  const mild = guitarString({ ...note, velocity: 0.25 });
  expect(scratch(1, 0.25).every((x, i) => Math.abs(x - mild[i]! - (one[i]! - plain[i]!) / 4) < 1e-6)).toBe(
    true,
  );
});

it('rejects impossible finger touches even on silent notes', () => {
  const touch = { seconds: 0.1, duration: 0.1 };
  for (const change of [
    { seconds: -1 },
    { seconds: NaN },
    { seconds: 1.51 },
    { duration: 0.001 },
    { duration: 0.201 },
    { duration: Infinity },
    { drive: NaN },
    { drive: -1 },
    { scrape: 1.1 },
    { damping: Infinity },
    { take: 0 },
    { take: 65536 },
    { take: 1.2 },
    { partial: 0 },
    { partial: 3.5 },
    { partial: 13 },
  ])
    expect(() => guitarString({ ...opts, velocity: 0, touch: { ...touch, ...change } })).toThrow(/touch/);
  const high = { root: 100, rate: 16000, seconds: 0.3 };
  expect(() => guitarString({ ...high, touch: { ...touch, drive: 1, partial: 4 } })).toThrow(/bandwidth/);
  expect(() => guitarString({ ...high, touch: { ...touch, scrape: 0.1 } })).not.toThrow();
});
