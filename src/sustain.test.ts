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
