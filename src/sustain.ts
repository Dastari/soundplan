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
  /** Strength of the short rattle as the vibrating string touches the next fret, 0 through 1. */
  rattle?: number;
  /** One brief finger lift or brush while the same note rings. */
  touch?: StringTouch;
  /** Optional sustain mix in place of harmonic. The first frame starts at zero seconds. */
  feedback?: readonly {
    seconds: number;
    /** Gains of partials 1 through 8, 0 through 1 each. Omitted higher modes get no drive. */
    partials: readonly number[];
  }[];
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
  rattle = 0,
  feedback,
  touch,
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
      rise <= seconds &&
      Number.isFinite(rattle) &&
      rattle >= 0 &&
      rattle <= 1
    )
  )
    throw Error('Invalid guitar string');
  const hz = 440 * 2 ** ((root - 69) / 12);
  const modeHz = (n: number) => hz * n * Math.sqrt(1 + 0.000045 * (n * n - 1));
  // Convert to sample positions once. Reject collisions even if the input times differ.
  if (feedback !== undefined && (!Array.isArray(feedback) || !feedback.length || feedback.length > 64))
    throw Error('Invalid feedback envelope');
  let last = -1;
  const frames = feedback?.map(({ seconds: time, partials }, i) => {
    const sample = Math.round(time * rate);
    if (
      !Number.isFinite(time) ||
      time < 0 ||
      time > seconds ||
      (i === 0 && time !== 0) ||
      sample <= last ||
      !Array.isArray(partials) ||
      !partials.length ||
      partials.length > 8
    )
      throw Error('Invalid feedback envelope');
    for (const gain of partials)
      if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw Error('Invalid feedback partial');
    last = sample;
    return { sample, partials };
  });
  const highest = frames ? Math.max(...frames.map((f) => f.partials.length)) : harmonic;
  if (modeHz(highest) >= rate * 0.45) throw Error('Sustained harmonic above safe bandwidth');
  const count = Math.round(seconds * rate);
  const applyTouch =
    touch !== undefined ? prepareTouch(count, rate, root, velocity, pickup, modeHz, touch) : undefined;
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
  // Track the initial free vibration at the adjacent fret separately from
  // the pickup signal. The feedback path need not retrigger the rattle.
  const motion = rattle ? new Float32Array(Math.min(count, Math.ceil(rate * 0.24))) : undefined;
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
    const drive = (weight < 0 ? -1 : 1) * 0.127 * velocity * coupling;
    let target = (frames ? (frames[0]!.partials[index] ?? 0) : n === harmonic ? 1 : 0) * drive;
    const variable = frames && frames.some((f) => f.partials[index]);
    let frame = 0,
      slope = 0;
    // The next fret is one semitone nearer the bridge. A triangular
    // displacement, unlike induced voltage, has a 1/n² mode envelope.
    const displacement = motion
      ? (2 * velocity * Math.sin(Math.PI * n * pluck) * Math.sin(Math.PI * n * 2 ** (-1 / 12))) /
        (Math.PI ** 2 * n * n * pluck * (1 - pluck))
      : 0;
    let position = displacement;
    const inverseSine = 1 / Math.sin(w);
    const approach = Math.exp(-3 / (rise * rate));
    let sustained = 0;
    for (let i = 0; i < count; i++) {
      out[i] = out[i]! + current * (amplitude + sustained);
      if (motion && i < motion.length) {
        const cosine = (current * coeff * 0.5 - previous) * inverseSine;
        motion[i] = motion[i]! + position * cosine;
        position *= decay;
      }
      const next = current * coeff - previous;
      previous = current;
      current = next;
      amplitude *= decay;
      if (variable) {
        if (i === frames[frame]!.sample) {
          target = (frames[frame]!.partials[index] ?? 0) * drive;
          const end = frames[frame + 1];
          slope = end ? ((end.partials[index] ?? 0) * drive - target) / (end.sample - i) : 0;
          if (end) frame++;
        }
        sustained = target + (sustained - target) * approach;
        target += slope;
      } else if (target) sustained = target + (sustained - target) * approach;
      else if (Math.abs(amplitude) < 1e-8) {
        if (!motion || i >= motion.length) break;
        amplitude = 0;
      }
    }
  }
  if (motion) {
    // Approximate first contact on successive cycles. A short band-limited
    // burst is driven by the impact speed, then decays between contacts.
    const clearance = (0.052 * (1 - 0.52 * rattle)) / (1 - pluck);
    const damping = Math.exp(-1 / (rate * 0.078));
    const decay = Math.exp(-1 / (rate * 0.0014));
    const upper = 1 - Math.exp((-2 * Math.PI * 5500) / rate);
    const lower = 1 - Math.exp((-2 * Math.PI * 2400) / rate);
    let level = 1,
      last = 0,
      burst = 0,
      hi = 0,
      lo = 0,
      seed = root + 19;
    for (let i = 0; i < motion.length; i++) {
      const y = motion[i]! * level;
      if (y > clearance && last <= clearance) {
        const speed = ((y - last) * rate) / hz;
        burst = Math.min(1, burst + Math.min(1, speed * 1.9));
      }
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const x = (seed / 2147483648 - 1) * burst;
      hi += upper * (x - hi);
      lo += lower * (x - lo);
      out[i] =
        out[i]! +
        (hi - lo) * rattle * velocity * 0.21 * Math.min(1, (motion.length - i - 1) / (0.009 * rate));
      last = y;
      level *= damping;
      burst *= decay;
    }
  }
  applyTouch?.(out);
  for (let i = 0; i < count; i++) {
    const gate = Math.min(1, i / (rate * 0.0015), (count - 1 - i) / (rate * 0.012));
    out[i] = Math.max(-1, Math.min(1, out[i]!)) * gate;
  }
  return out;
}

export interface StringTouch {
  /** Contact starts this many seconds into the untransposed dry take. */
  seconds: number;
  /** Total duration in seconds, including both ramps (0.002 to 0.2). */
  duration: number;
  /** Temporary attenuation while the finger rests on the string, 0 to 1. */
  damping?: number;
  /** A mode to excite on contact, from 1 to 12. Defaults to the third. */
  partial?: number;
  /** Strength of that mode, 0 to 1. */
  drive?: number;
  /** Strength of the short friction transient, 0 to 1. */
  scrape?: number;
  /** Repeatable variation of the friction noise, 1 to 65535. */
  take?: number;
}

function prepareTouch(
  count: number,
  rate: number,
  root: number,
  velocity: number,
  pickup: number,
  modeHz: (n: number) => number,
  { seconds, duration, damping = 0, partial = 3, drive = 0, scrape = 0, take = 1 }: StringTouch,
) {
  const start = Math.round(seconds * rate);
  const end = Math.round((seconds + duration) * rate);
  if (
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    !Number.isFinite(duration) ||
    duration < 0.002 ||
    duration > 0.2 ||
    end > count ||
    !Number.isInteger(partial) ||
    partial < 1 ||
    partial > 12 ||
    !Number.isInteger(take) ||
    take < 1 ||
    take > 65535 ||
    [damping, drive, scrape].some((v) => !Number.isFinite(v) || v < 0 || v > 1)
  )
    throw Error('Invalid string touch');
  if (drive && modeHz(partial) >= rate * 0.45) throw Error('String touch above safe bandwidth');
  return (out: Float32Array) => {
    // Use the same clock and stiffness as the ringing modes. The pickup sees
    // little of a mode near a node, even with strong excitation at the fret.
    const phase = (2 * Math.PI * modeHz(partial)) / rate;
    const level = 0.18 * drive * Math.min(1, Math.abs(Math.sin(Math.PI * partial * pickup)) / 0.14);
    const high = 1 - Math.exp((-2 * Math.PI * 5100) / rate);
    const low = 1 - Math.exp((-2 * Math.PI * 2100) / rate);
    let seed = (root + take * 12397) >>> 0;
    let hi = 0,
      lo = 0;
    const length = end - start - 1;
    const rise = Math.max(1, Math.round(0.32 * length));
    for (let j = 0; j <= length; j++) {
      const i = start + j;
      const shape = j < rise ? j / rise : (length - j) / (length - rise);
      const window = Math.sin(0.5 * Math.PI * shape) ** 2;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 2147483648 - 1;
      hi += high * (noise - hi);
      lo += low * (noise - lo);
      const friction = 0.52 * scrape * (hi - lo);
      out[i] =
        out[i]! * (1 - damping * window) + velocity * window * (level * Math.sin(phase * i) + friction);
    }
  };
}
