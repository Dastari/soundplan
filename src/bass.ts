export interface BassString {
  /** Sample rate in Hz. */
  rate: number;
  /** Sounding MIDI note. Low B0 through C5. */
  root: number;
  /** Buffer duration, including a safety fade. */
  seconds: number;
  /** Strength of the pick, from silence to full force. */
  velocity?: number;
  /** Pressure on the string, from open to fully palm muted. */
  mute?: number;
  /** A repeatable, one-based pick variation. */
  take?: number;
  /** Relative amplitudes of the fundamental and successive partials. Up to 32 values from 0 to 1. */
  partials?: readonly number[];
}

/**
 * One dry bass attack. A low string often sounds loudest an octave above the
 * written pitch. Keep the fundamental and change the pickup balance instead
 * of moving that note in the score. The player controls the gate and bends.
 */
export function bassString({
  rate,
  root,
  seconds,
  velocity = 1,
  take = 1,
  mute = 0,
  partials = [0.84, 1, 0.54, 0.32, 0.14, 0.12, 0.075, 0.042, 0.02, 0.015],
}: BassString): Float32Array {
  if (
    !Number.isInteger(rate) ||
    rate < 16000 ||
    rate > 192000 ||
    !Number.isInteger(root) ||
    root < 23 ||
    root > 72 ||
    !Number.isFinite(seconds) ||
    seconds < 0.04 ||
    seconds > 15 ||
    !(velocity >= 0 && velocity <= 1) ||
    !(mute >= 0 && mute <= 1) ||
    !Number.isInteger(take) ||
    take < 1 ||
    take > 65535 ||
    !Array.isArray(partials) ||
    partials.length < 1 ||
    partials.length > 32
  )
    throw Error('Invalid bass string');

  const hz = 440 * 2 ** ((root - 69) / 12);
  const modeHz = (n: number) => hz * n * Math.sqrt(1 + 0.000088 * (n * n - 1));
  let seed = (Math.imul(take, 0x9e3779b1) ^ root) >>> 0;
  function noise() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  }
  // Vary contact position and brightness slightly for each pick direction.
  const offset = noise() * 0.052;
  const weights: number[] = [];
  for (const [index, gain] of partials.entries()) {
    if (!(Number.isFinite(gain) && gain >= 0 && gain <= 1)) throw Error('Invalid bass partial');
    if (modeHz(index + 1) >= 0.45 * rate) continue;
    const brightness = 1 / (1 + index ** 2 * (1 - velocity) * 0.045);
    weights.push(gain * brightness * (1 + noise() * 0.045));
  }
  const energy = Math.hypot(...weights);
  if (energy < 1e-9) throw Error('No audible bass partial');
  const frames = Math.round(rate * seconds);
  const output = new Float32Array(frames);
  if (velocity === 0) return output;
  for (const [index, weight] of weights.entries()) {
    if (!weight) continue;
    const n = index + 1;
    const omega = (2 * Math.PI * modeHz(n)) / rate;
    const phase = n * offset + (n % 4 < 2 ? 0 : Math.PI);
    // Bridge contact dissipates upper modes first. Apply the decay inside
    // the resonator so its output naturally tails off even before note-off.
    const loss = 0.32 + 0.21 * index + 0.105 * index ** 2 + mute * (13 + 3 * index);
    const r = Math.exp(-loss / rate);
    const a = 2 * Math.cos(omega) * r,
      b = r * r;
    const strength = (0.35 * velocity * weight) / energy;
    let current = Math.sin(phase) * strength;
    let previous = (Math.sin(phase - omega) * strength) / r;
    const end = Math.min(frames, Math.ceil((rate * 18) / loss));
    for (let i = 0; i < end; i++) {
      output[i] = output[i]! + current;
      const next = a * current - b * previous;
      previous = current;
      current = next;
    }
  }

  // Short band-limited pick contact, ahead of the sustained part of the note.
  const dull = 1 - Math.exp((-2 * Math.PI * 900) / rate);
  const bright = 1 - Math.exp((-2 * Math.PI * 4400) / rate);
  const fade = Math.exp(-1 / (0.005 * rate));
  let lo = 0,
    hi = 0,
    contact = 0.13 * velocity ** 2;
  for (let i = 0; i < frames; i++) {
    const x = noise();
    lo += (x - lo) * dull;
    hi += (x - hi) * bright;
    const gate = Math.min(1, i / (rate * 0.001), (frames - 1 - i) / (rate * 0.013));
    const sample = output[i]! + contact * (hi - lo);
    output[i] = Math.min(1, Math.max(-1, sample)) * gate;
    contact *= fade;
  }
  return output;
}
