import { noteMidi } from './sequencer.js';
import type { Insert, SongNote } from './types.js';

export interface GuitarStroke {
  /** Sounding open pitches, from the lowest string to the highest. */
  tuning?: readonly string[];
  /** Same order as tuning. Omit trailing silent strings. null skips one string. */
  frets: readonly (number | null)[];
  step: number;
  /** Steps from the first pick to a common string stop. */
  length: number;
  velocity: number;
  /** Space between picked strings, in steps. Set to zero for a simultaneous chord. */
  rake?: number;
  direction?: 'down' | 'up';
  /** How many sounding strings to reach, starting on the pick side. */
  depth?: number;
  /** Per-string velocity multiplier in pick order. */
  falloff?: number;
  /** Dry single-note banks. Both directions retain the channel's amp and routing. */
  samples?: { down: string; up: string };
  /** 0 for ringing notes, 1 for heavy palm pressure. */
  mute?: number;
  /** One-based alternate take. */
  take?: number;
  /** Fine tuning in cents. Use a different offset and take for each player. */
  cents?: number;
}

const STANDARD = ['E2', 'A2', 'D3', 'G3', 'B3', 'E4'];
const NAMES = 'C C# D D# E F F# G G# A A# B'.split(' ');

/** Expand tablature into ordinary, independently editable notes. Route one guitar through one amp. */
export function guitarStroke({
  tuning = STANDARD,
  frets,
  step,
  length,
  velocity,
  rake = 1,
  direction = 'down',
  depth,
  falloff = 0.95,
  samples,
  mute = 0,
  take = 1,
  cents = 0,
}: GuitarStroke): SongNote[] {
  if (
    !Number.isSafeInteger(step) ||
    step < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    !Number.isSafeInteger(step + length) ||
    !Number.isSafeInteger(rake) ||
    rake < 0 ||
    !Number.isSafeInteger(take) ||
    take < 1 ||
    take > 65535 ||
    !(velocity > 0 && velocity <= 1) ||
    (depth !== undefined && (!Number.isInteger(depth) || depth < 1)) ||
    !(falloff > 0 && falloff <= 1) ||
    (samples !== undefined && (!samples?.up?.trim() || !samples?.down?.trim())) ||
    !(mute >= 0 && mute <= 1) ||
    !(Math.abs(cents) <= 100) ||
    !['down', 'up'].includes(direction)
  )
    throw Error('Invalid guitar stroke');
  if (frets.length > tuning.length) throw Error('More frets than strings');
  const pitches: string[] = [];
  for (const [i, fret] of frets.entries()) {
    if (fret === null) continue;
    const midi = noteMidi(tuning[i]!) + fret;
    if (!Number.isInteger(fret) || fret < 0 || fret > 36 || midi < 0 || midi > 127)
      throw Error('Invalid fretted pitch');
    pitches.push(NAMES[midi % 12]! + (Math.floor(midi / 12) - 1));
  }
  if (direction === 'up') pitches.reverse();
  if (depth !== undefined) {
    if (depth > pitches.length) throw Error('More strokes than sounding strings');
    pitches.length = depth;
  }
  if (!pitches.length || rake * (pitches.length - 1) >= length) throw Error('No time for the guitar stroke');
  return pitches.map((pitch, i) => {
    const offset = i * rake,
      gate = length - offset;
    // The pick stretches the string briefly. A stopped note needs a short fade
    // before a second hard attack drives the same amp.
    return [
      step + offset,
      pitch,
      gate,
      velocity * falloff ** i,
      {
        take,
        ...(samples && { sample: samples[direction] }),
        damping: mute,
        releaseMs: Math.round(64 - 47 * mute),
        pitchCurve: [
          [0, cents + 14 * velocity],
          [Math.min(6, gate), cents],
        ],
      },
    ];
  });
}

/** A direct-input chain, expressed in stock inserts so scores remain portable.
 * Tighten the bass before clipping. Shape the cone and microphone after it. */
export function guitarRig(part: 'left' | 'right' | 'lead'): Insert[] {
  const right = part === 'right';
  if (part === 'lead')
    return [
      { type: 'eq', hz: 970, db: 2.5, q: 0.72 },
      { type: 'highGain', bassCut: 150, input: 8, drive: 26, tone: 7200, output: -9 },
      { type: 'cabinet', resonance: 124, cutoff: 5450, presence: 1.6 },
      { type: 'eq', hz: 3200, db: 2, q: 1.5 },
      { type: 'delay', beats: 0.75, feedback: 0.18, mix: 0.12, tone: 3700 },
    ];
  return [
    { type: 'eq', hz: 1750, db: 3, q: 0.8 },
    {
      type: 'highGain',
      input: right ? 10 : 12,
      drive: right ? 29 : 27,
      bassCut: right ? 145 : 132,
      tone: 7600,
      output: -8,
    },
    { type: 'cabinet', resonance: right ? 115 : 103, presence: 1.2, cutoff: right ? 5050 : 5530 },
    { type: 'eq', hz: 122, db: -4, q: 1.1 },
    { type: 'eq', hz: 240, db: 3, q: 1.2 },
    { type: 'eq', hz: right ? 1270 : 1180, db: -5.5, q: 1.4 },
    { type: 'eq', hz: right ? 3390 : 3780, db: 3.8, q: 2.1 },
  ];
}

/** A single mono kick strike, ready for an AudioBuffer or a WAV zone.
 * Velocity changes the impact, pitch excursion and decay. Apply note level once in the player.
 * The beater and head share an onset. No recording, loop or backing track. */
export function kickStrike(rate: number, velocity: number, take = 1, fundamental = 58): Float32Array {
  if (
    !(
      Number.isInteger(rate) &&
      rate >= 16000 &&
      rate <= 192000 &&
      velocity > 0 &&
      velocity <= 1 &&
      Number.isSafeInteger(take) &&
      take > 0 &&
      take <= 65535 &&
      fundamental >= 30 &&
      fundamental <= 110
    )
  )
    throw Error('Invalid kick strike');
  let seed = take,
    phase = 0,
    previous = 0;
  const out = new Float32Array(Math.round(rate * 0.5));
  const pitch = fundamental * (1 + 0.006 * Math.sin(take * 2.4));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const head =
      Math.sin(phase) +
      0.23 * Math.sin(1.59 * phase) * Math.exp(-t * 24) +
      0.16 * Math.sin(2.14 * phase) * Math.exp(-t * 31);
    phase +=
      (2 * Math.PI * pitch * (1 + velocity * (1.25 * Math.exp(-t / 0.005) + 0.28 * Math.exp(-t / 0.019)))) /
      rate;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    const click =
      (noise - previous + 0.75 * Math.sin(2 * Math.PI * (3190 + 130 * Math.sin(take)) * t)) *
      velocity *
      velocity *
      Math.exp(-t * 216);
    previous = noise;
    const attack = 1 - Math.exp(-t * 3400);
    const fade = Math.min(1, (out.length - 1 - i) / (0.01 * rate));
    out[i] =
      0.94 *
      fade *
      Math.tanh(
        attack *
          (1.64 * head * Math.exp(-t * (18 - 5 * velocity) - Math.max(0, t - 0.04) * 36) + 0.38 * click),
      );
  }
  return out;
}
