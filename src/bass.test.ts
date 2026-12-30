import { expect, it } from 'vitest';
import { bassString } from './bass.js';

const options = { rate: 24000, root: 33, seconds: 1 };
function level(x: Float32Array, hz: number, start = 0.02) {
  let c = 0,
    s = 0;
  const count = 4800;
  for (let i = 0; i < count; i++) {
    const y = x[Math.round(start * options.rate) + i]!;
    const phase = (2 * Math.PI * i * hz) / options.rate;
    c += y * Math.cos(phase);
    s += y * Math.sin(phase);
  }
  return (2 * Math.hypot(c, s)) / count;
}

it('lets the octave dominate a picked A1 while retaining its written pitch', () => {
  const x = bassString({ ...options, partials: [0.3, 1, 0.34] });
  expect(level(x, 55)).toBeGreaterThan(0.075);
  expect(level(x, 110)).toBeGreaterThan(2.5 * level(x, 55));
  expect(level(x, 165)).toBeGreaterThan(0.06);
  expect(level(x, 220)).toBeLessThan(0.005);
});

it('damps the body while leaving a short pitched attack', () => {
  const open = bassString(options),
    stopped = bassString({ ...options, mute: 1 });
  expect(level(stopped, 55)).toBeGreaterThan(0.025);
  expect(level(stopped, 55, 0.6)).toBeLessThan(level(open, 55, 0.6) * 0.001);
  expect(level(open, 55, 0.6)).toBeGreaterThan(0.1);
});

it('renders distinct repeatable takes with bounded samples and silent ends', () => {
  for (const [rate, root] of [
    [16000, 72],
    [44100, 23],
    [48000, 41],
  ] as const) {
    const opts = { ...options, rate, root, seconds: 0.15 };
    const x = bassString(opts),
      y = bassString({ ...opts, take: 2 });
    expect(x.length).toBe(Math.round(rate * opts.seconds));
    expect(Math.abs(x[0]!) + Math.abs(x.at(-1)!)).toBe(0);
    expect(x.every((v) => Math.abs(v) <= 1)).toBe(true);
    expect(x.some((v, i) => Math.abs(v - y[i]!) > 0.005)).toBe(true);
    const again = bassString(opts);
    expect(x.every((v, i) => v === again[i])).toBe(true);
    expect(bassString({ ...opts, velocity: 0 }).every((v) => v === 0)).toBe(true);
  }
});

it('rejects unusable layouts and partials above the usable bandwidth', () => {
  for (const bad of [
    { take: 0 },
    { take: 1.1 },
    { seconds: 16 },
    { rate: NaN },
    { mute: -1 },
    { velocity: Infinity },
    { root: 22 },
    { root: 72.1 },
    { partials: [] },
    { partials: [NaN] },
    { partials: [0, 0] },
    { partials: [1, 1.1] },
    { partials: Array(33).fill(1) },
    { root: 72, rate: 16000, partials: [...Array(20).fill(0), 1] },
  ])
    expect(() => bassString({ ...options, ...bad })).toThrow();
});
