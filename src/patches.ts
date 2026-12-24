import type { Instrument, InstrumentOverrides, PatchName } from './types.js';

/**
 * Mix and timing defaults for recorded channels and optional synth voices. Each patch is a small subtractive/additive voice:
 * detuned oscillator layers → optional breath/rattle noise → enveloped filter →
 * amplitude ADSR → channel pan → dry + reverb/chorus/echo sends. Parameters are
 * documented for composers on types.ts.
 */
export const PATCHES: Readonly<Record<PatchName, Instrument>> = {
  subtractive: {
    oscillators: [
      { wave: 'sawtooth', gain: 0.65 },
      { wave: 'triangle', gain: 1, detuneCents: -3 },
    ],
    amp: { attack: 0.012, decay: 0.24, sustain: 0.68, release: 0.23 },
    filter: {
      type: 'lowpass',
      cutoffHz: 650,
      q: 1.3,
      envOctaves: 2.1,
      envDecay: 0.33,
      keyTrack: 0.76,
      velocityOctaves: 1,
      lfo: { rateHz: 0.28, cents: 140 },
    },
    gain: 0.38,
    velocity: 0.95,
    pan: 0,
    sends: { reverb: 0.08, chorus: 0, delay: 0 },
    humanize: { timingMs: 0, velocity: 0 },
  },
  wavetable: {
    oscillators: [
      {
        wave: 'sine',
        table: [
          [1, 0.16, 0.07],
          [1, 0.28, 0.15, 0.1, 0.06, 0.05, 0.04],
          [1, 0.03, 0.25, 0.04, 0.09],
        ],
        scanHz: 0.12,
      },
    ],
    amp: { attack: 0.16, decay: 0.7, sustain: 0.78, release: 1.3 },
    filter: {
      type: 'lowpass',
      cutoffHz: 2700,
      q: 0.65,
      envOctaves: 0.6,
      envDecay: 0.65,
      keyTrack: 0.55,
      velocityOctaves: 1,
      lfo: { rateHz: 0.17, cents: 500 },
    },
    gain: 0.29,
    velocity: 0.95,
    pan: 0,
    sends: { reverb: 0.4, chorus: 0.25, delay: 0.04 },
    humanize: { timingMs: 0, velocity: 0 },
  },
  fm: {
    oscillators: [
      { wave: 'sine', fm: { ratio: 2.003, index: 1.45, decay: 0.48 } },
      { wave: 'triangle', gain: 0.23, detuneCents: 3 },
    ],
    amp: { attack: 0.015, decay: 0.32, sustain: 0.6, release: 0.44 },
    filter: {
      type: 'lowpass',
      cutoffHz: 2800,
      q: 0.45,
      envOctaves: 0.2,
      envDecay: 0.6,
      keyTrack: 0.52,
      velocityOctaves: 0.55,
    },
    vibrato: { rateHz: 4.6, depthCents: 5, delay: 0.31 },
    gain: 0.27,
    velocity: 0.94,
    pan: 0,
    sends: { reverb: 0.32, chorus: 0.12, delay: 0.1 },
    humanize: { timingMs: 0, velocity: 0 },
  },
  flute: {
    oscillators: [
      { wave: 'sine', gain: 1 },
      { wave: 'triangle', detuneCents: 4, gain: 0.22 },
      { wave: 'sine', ratio: 2, gain: 0.1 },
      { wave: 'sine', ratio: 3, gain: 0.04 },
    ],
    noise: { gain: 0.05, filterHz: 2400, q: 1.1, decay: 0 },
    amp: { attack: 0.07, decay: 0.35, sustain: 0.82, release: 0.32 },
    filter: {
      type: 'lowpass',
      cutoffHz: 3400,
      q: 0.7,
      envOctaves: 0.6,
      envDecay: 0.14,
      keyTrack: 0.5,
      velocityOctaves: 1,
    },
    vibrato: { rateHz: 5, depthCents: 13, delay: 0.32 },
    velocity: 0.6,
    gain: 0.95,
    pan: 0.12,
    sends: { reverb: 0.32, chorus: 0.08, delay: 0.16 },
    humanize: { timingMs: 10, velocity: 0.06 },
  },
  pluck: {
    oscillators: [
      { wave: 'sine', gain: 1 },
      { wave: 'triangle', gain: 0.3 },
      { wave: 'sine', ratio: 5.4, gain: 0.22, decay: 0.07 },
    ],
    amp: { attack: 0.003, decay: 1, sustain: 0, release: 0.3 },
    filter: {
      type: 'lowpass',
      cutoffHz: 2400,
      q: 1,
      envOctaves: 1.5,
      envDecay: 0.08,
      keyTrack: 0.7,
      velocityOctaves: 1.2,
    },
    pitchDrop: { cents: 14, seconds: 0.03 },
    velocity: 0.7,
    gain: 1,
    pan: 0.3,
    sends: { reverb: 0.3, chorus: 0.05, delay: 0.22 },
    oneShot: true,
    humanize: { timingMs: 8, velocity: 0.1 },
  },
  strings: {
    oscillators: [
      { wave: 'sawtooth', detuneCents: -6, gain: 0.8, pan: -0.5 },
      { wave: 'sawtooth', detuneCents: 6, gain: 0.8, pan: 0.5 },
      { wave: 'triangle', gain: 0.4, pan: 0 },
    ],
    noise: { gain: 0.02, filterHz: 3000, q: 0.8, decay: 0 },
    amp: { attack: 0.45, decay: 0.8, sustain: 0.9, release: 1.1 },
    filter: {
      type: 'lowpass',
      cutoffHz: 1500,
      q: 0.8,
      envOctaves: 0.4,
      envDecay: 0.6,
      keyTrack: 0.6,
      velocityOctaves: 1,
    },
    vibrato: { rateHz: 5.2, depthCents: 10, delay: 0.4 },
    velocity: 0.5,
    gain: 0.75,
    pan: -0.3,
    sends: { reverb: 0.5, chorus: 0.2, delay: 0 },
    humanize: { timingMs: 12, velocity: 0.06 },
  },
};

/** Apply a channel's additive overrides to a patch. Nested groups merge; `oscillators` replaces. */
export function mergeInstrument(base: Instrument, overrides: InstrumentOverrides | undefined): Instrument {
  if (!overrides) return base;
  const noise = overrides.noise && base.noise ? { ...base.noise, ...overrides.noise } : base.noise;
  const vibrato =
    overrides.vibrato && base.vibrato ? { ...base.vibrato, ...overrides.vibrato } : base.vibrato;
  return {
    ...base,
    oscillators: overrides.oscillators ?? base.oscillators,
    ...(noise ? { noise } : {}),
    amp: { ...base.amp, ...overrides.amp },
    filter: { ...base.filter, ...overrides.filter },
    ...(vibrato ? { vibrato } : {}),
    ...((overrides.pitchDrop ?? base.pitchDrop) ? { pitchDrop: overrides.pitchDrop ?? base.pitchDrop! } : {}),
    velocity: overrides.velocity ?? base.velocity,
    gain: overrides.gain ?? base.gain,
    pan: overrides.pan ?? base.pan,
    sends: { ...base.sends, ...overrides.sends },
    ...((overrides.oneShot ?? base.oneShot) ? { oneShot: true } : {}),
    humanize: { ...base.humanize, ...overrides.humanize },
  };
}

export function decibelsToGain(decibels: number): number {
  return 10 ** (decibels / 20);
}
