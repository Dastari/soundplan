import { guitarString, type GuitarString } from './sustain.js';

export interface PickedString extends GuitarString {
  direction: 'up' | 'down';
  /** Select a reproducible variation of pick angle and position. */
  take?: number;
  /** Amount of short pick/string contact noise, 0 through 1. */
  contact?: number;
}

/**
 * Prepare a dry pluck for one zone of a directional bank. These are playable
 * starting points: a deeper stroke and a shallower return closer to the bridge.
 * Override pluck to choose the player's hand position explicitly.
 */
export function pickedString({
  direction,
  take = 1,
  contact = 0.45,
  velocity = 1,
  ...string
}: PickedString): Float32Array {
  if (
    (direction !== 'up' && direction !== 'down') ||
    !Number.isInteger(take) ||
    take < 1 ||
    take > 65535 ||
    !Number.isFinite(contact) ||
    contact < 0 ||
    contact > 1
  )
    throw Error('Invalid pick articulation');
  const up = direction === 'up';
  let seed = (Math.imul(take, 0x9e3779b1) ^ (string.root << 8) ^ (up ? 123 : 43)) >>> 0;
  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  }
  const pluck = string.pluck ?? (up ? 0.117 : 0.206) + noise() * 0.012;
  const rate = string.rate;
  const out = guitarString({ ...string, pluck, velocity });
  if (velocity === 0) return out;
  // Model the brief scrape across the winding before the string slips off
  // the edge. Keep the transient separate from the resonating string so the
  // pickup, mute and amp can still shape it with the rest of the note.
  const low = 1 - Math.exp((-2 * Math.PI * (up ? 1670 : 870)) / rate);
  const high = 1 - Math.exp((-2 * Math.PI * (up ? 6180 : 4480)) / rate);
  const decay = Math.exp(-1 / (rate * (up ? 0.0036 : 0.0058)));
  const slip = rate * (up ? 0.0016 : 0.0028);
  let lo = 0,
    hi = 0,
    scrape = contact * velocity * (up ? 0.58 : 0.49);
  for (let i = 0; i < out.length; i++) {
    let sample = out[i]! * (up ? -1 : 1);
    if (i < rate * 0.035) {
      const x = noise();
      lo += low * (x - lo);
      hi += high * (x - hi);
      const fraction = Math.min(1, i / slip);
      sample = sample * fraction + (hi - lo) * scrape * Math.min(1, i / (rate * 0.00027));
      if (i >= slip) scrape *= decay;
    }
    out[i] = Math.max(-1, Math.min(1, sample));
  }
  return out;
}
