export interface GuitarString {
  /** Sample rate in Hz. */
  rate: number;
  /** The one sounding pitch, as a MIDI key. */
  root: number;
  /** Seconds to prepare, including a short safety fade. */
  seconds: number;
  /** Pluck and pickup positions from the bridge, 0.005 to 0.5 of the speaking length. */
  pluck?: number;
  pickup?: number;
  /** Strength of the pick, between zero (silent) and one. */
  velocity?: number;
  /** Select the mode to sustain. 1 reinforces the fundamental, 2 the octave. */
  harmonic?: number;
  /** Time in seconds for the resonating string to approach the sustained tone. */
  rise?: number;
}

/**
 * Prepare one unamplified string for a sampler zone. The tracker owns the gate,
 * slide, pitch wheel and vibrato. A held note can change colour without looping
 * its pick attack or needing a second MIDI note to play the overtone.
 */
export function guitarString({
  rate,
  root,
  seconds,
  pluck = 0.19,
  pickup = 0.13,
  velocity = 1,
  harmonic = 1,
  rise = Math.min(0.5, seconds),
}: GuitarString): Float32Array {
  if (
    !(
      Number.isInteger(rate) &&
      rate >= 16000 &&
      rate <= 192000 &&
      Number.isInteger(root) &&
      root >= 23 &&
      root <= 100 &&
      Number.isFinite(seconds) &&
      seconds >= 0.04 &&
      seconds <= 15 &&
      Number.isFinite(pluck) &&
      pluck >= 0.005 &&
      pluck <= 0.5 &&
      Number.isFinite(pickup) &&
      pickup >= 0.005 &&
      pickup <= 0.5 &&
      Number.isFinite(velocity) &&
      velocity >= 0 &&
      velocity <= 1 &&
      Number.isInteger(harmonic) &&
      harmonic >= 1 &&
      harmonic <= 6 &&
      Number.isFinite(rise) &&
      rise >= 0.01 &&
      rise <= seconds
    )
  )
    throw Error('Invalid guitar string');
  const hz = 440 * 2 ** ((root - 69) / 12);
  const modeHz = (n: number) => hz * n * Math.sqrt(1 + 0.000045 * (n * n - 1));
  if (modeHz(harmonic) >= rate * 0.45) throw Error('Sustained harmonic above safe bandwidth');
  const count = Math.round(seconds * rate);
  const out = new Float32Array(count);
  if (velocity === 0) return out;

  // A triangular displacement contributes 1/n². The pickup senses velocity
  // (one power of n back) and samples each mode at its own position.
  const modes: number[] = [];
  let energy = 0;
  for (let n = 1; n <= 64 && modeHz(n) < rate * 0.45; n++) {
    const width = Math.PI * n * 0.016;
    const weight =
      (Math.sin(Math.PI * n * pluck) * Math.sin(Math.PI * n * pickup) * (Math.sin(width) / width)) /
      (n * (1 + (modeHz(n) / (3200 + 3800 * velocity)) ** 2));
    energy += weight * weight;
    modes.push(weight);
  }
  // The high modes lose energy fastest. Feed the selected mode smoothly
  // into the same oscillator so there is no second attack or phase jump.
  const norm = (0.23 * velocity) / Math.sqrt(energy);
  for (const [index, weight] of modes.entries()) {
    const n = index + 1;
    const w = (2 * Math.PI * modeHz(n)) / rate;
    const coeff = 2 * Math.cos(w);
    let previous = -Math.sin(w),
      current = 0;
    let amplitude = norm * weight;
    const decay = Math.exp(-(0.72 + 0.64 * (n - 1) + 0.052 * n * n) / rate);
    // An overtone cannot be detected at a pickup node.
    const coupling = Math.min(1, Math.abs(Math.sin(Math.PI * n * pickup)) / 0.14);
    const target = n === harmonic ? (weight < 0 ? -1 : 1) * 0.127 * velocity * coupling : 0;
    const approach = Math.exp(-3 / (rise * rate));
    let sustained = 0;
    for (let i = 0; i < count; i++) {
      out[i] = out[i]! + current * (amplitude + sustained);
      const next = current * coeff - previous;
      previous = current;
      current = next;
      amplitude *= decay;
      if (target) sustained = target + (sustained - target) * approach;
      else if (Math.abs(amplitude) < 1e-8) break;
    }
  }
  for (let i = 0; i < count; i++) {
    const gate = Math.min(1, i / (rate * 0.0015), (count - 1 - i) / (rate * 0.012));
    out[i] = Math.max(-1, Math.min(1, out[i]!)) * gate;
  }
  return out;
}
