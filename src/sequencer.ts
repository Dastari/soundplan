import { checkAutomation, checkShape, noteCurves, unbend } from './curves.js';
import type { SongChannel, SongNote } from './types.js';
import { decibelsToGain, mergeInstrument, PATCHES } from './patches.js';

import type { Instrument, InstrumentSends, RowEffects, SampleName, SongSource } from './types.js';

const NOTE_NAMES: Readonly<Record<string, number>> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

export const DEFAULT_NOTE_VELOCITY = 0.8;

export function noteMidi(note: string): number {
  const match = /^([A-G](?:#|b)?)(-?\d)$/.exec(note);
  if (!match) throw new Error(`Invalid tracker note ${note}`);
  const semitone = NOTE_NAMES[match[1] ?? ''];
  if (semitone === undefined) throw new Error(`Invalid tracker note ${note}`);
  return (Number(match[2]) + 1) * 12 + semitone;
}

export function noteFrequency(note: string): number {
  return 440 * 2 ** ((noteMidi(note) - 69) / 12);
}

/**
 * Deterministic hash → [-1, 1). Humanisation must not use Math.random so the same
 * song renders identically in the browser, in tests, and in offline renders.
 */
export function humanizeUnit(...values: readonly number[]): number {
  let hash = 0x811c9dc5;
  for (const value of values) {
    hash ^= Math.round(value * 1000) | 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x2c1b3c6d) >>> 0;
  }
  hash ^= hash >>> 12;
  return (hash >>> 0) / 0x80000000 - 1;
}

function nameSeed(name: string): number {
  let seed = 0;
  for (let index = 0; index < name.length; index += 1)
    seed = (Math.imul(seed, 31) + name.charCodeAt(index)) | 0;
  return seed;
}

export interface CompiledChannel {
  readonly chokeGroup?: number | undefined;
  /** Play every recording to its end. */
  readonly ring?: boolean;
  /** Seconds that the part leads (negative) or trails the grid. */
  readonly offsetSeconds: number;
  readonly sample?: SampleName | undefined;
  readonly instrument: Instrument;
  /** Channel `vol` × song master gain. */
  readonly level: number;
  readonly pan: number;
  readonly sends: InstrumentSends;
}

export interface CompiledNote {
  readonly take?: number;
  readonly holdSeconds?: number;
  readonly releaseSeconds?: number;
  readonly bowJoin?: boolean;
  /** The following contact continues this gesture without a lift. */
  readonly joinedToNext?: boolean;
  readonly effects?: RowEffects | undefined;
  readonly curves?: ReturnType<typeof noteCurves>;
  readonly channel: number;
  readonly step: number;
  readonly lengthSteps: number;
  readonly midi: number;
  readonly frequency: number;
  readonly velocity: number;
  /** Nominal start in seconds from the start of a pass, swing applied, before humanisation. */
  readonly startSeconds: number;
  readonly durationSeconds: number;
}

export interface CompiledSong {
  readonly source: SongSource;
  readonly secondsPerStep: number;
  readonly barSteps: readonly number[];
  readonly beatAt: (step: number) => number;
  readonly secondsAt: (step: number) => number;
  readonly stepAt: (seconds: number) => number;
  readonly bpmAt: (step: number) => number;
  /** The key at a step, from `keys` and before them from `markers`. */
  readonly keyAt: (step: number) => { readonly tonic: number; readonly minor: boolean } | undefined;
  /** Levels on the beat, with the ones that a gradual change passes on its way. */
  readonly intensity: readonly (readonly [step: number, level: number])[];
  readonly lengthSteps: number;
  readonly lengthSeconds: number;
  readonly channels: readonly CompiledChannel[];
  /** Every note of one pass, sorted by nominal start time. */
  readonly notes: readonly CompiledNote[];
  readonly seed: number;
}

function validateEffects(effects: RowEffects): void {
  const bounds = {
    grace: [1, 1],
    bendCents: [-1200, 1200],
    vibratoDelay: [0, 4],
    legatoMs: [0, 200],
    delay: [0, 0.99],
    retrigger: [1, 8],
    take: [1, 65535],
    slideCents: [-1200, 1200],
    vibratoCents: [0, 100],
    endVolume: [0, 2],
    pan: [-1, 1],
    releaseMs: [5, 10000],
    damping: [0, 1],
  } as const;
  for (const [key, value] of Object.entries(effects)) {
    if (key === 'sample' && typeof value === 'string' && value.trim()) continue;
    if (key === 'gainCurve' || key === 'pitchCurve') continue;
    const range = bounds[key as keyof typeof bounds];
    if (
      !Object.hasOwn(bounds, key) ||
      !Number.isFinite(value) ||
      value < range[0] ||
      value > range[1] ||
      ((key === 'retrigger' || key === 'take') && !Number.isInteger(value))
    )
      throw new Error('Invalid tracker effect ' + key);
  }
}

function clock(song: SongSource) {
  if (
    ![song.loopBars, song.beatsPerBar, song.stepsPerBeat].every((n) => Number.isSafeInteger(n) && n > 0) ||
    song.loopBars > 65536 ||
    !(song.bpm >= 20 && song.bpm <= 400)
  )
    throw new Error('Invalid tracker grid');
  const meters = song.meter ?? [];
  let previous = -1;
  for (const [bar, beats, unit] of meters) {
    if (
      !Number.isInteger(bar) ||
      bar <= previous ||
      bar >= song.loopBars ||
      !Number.isInteger(beats) ||
      beats < 1 ||
      ![2, 4, 8, 16].includes(unit) ||
      (4 * song.stepsPerBeat) % unit !== 0
    )
      throw new Error('Invalid meter');
    previous = bar;
  }
  const barSteps = [0];
  const grid = [{ step: 0, beat: song.stepsPerBeat }];
  let beats = song.beatsPerBar;
  let beat = song.stepsPerBeat;
  let index = 0;
  let lengthSteps = 0;
  for (let bar = 0; bar < song.loopBars; bar++) {
    const change = meters[index];
    if (change && change[0] === bar) {
      beats = change[1];
      beat = (4 * song.stepsPerBeat) / change[2];
      grid.push({ step: lengthSteps, beat });
      index++;
    }
    lengthSteps += beats * beat;
    if (lengthSteps > 65536) throw new Error('Invalid tracker grid');
    barSteps.push(lengthSteps);
  }
  const beatAt = (step: number) => grid.findLast((g) => g.step <= step)!.beat;
  previous = -1;
  for (const [step, value, shape] of song.intensity ?? []) {
    checkShape(shape);
    const g = grid.findLast((entry) => entry.step <= step);
    if (
      !g ||
      !Number.isInteger(step) ||
      step <= previous ||
      step >= lengthSteps ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 3 ||
      (step - g.step) % g.beat !== 0
    )
      throw new Error('Invalid tracker intensity');
    previous = step;
  }
  const intensity: [number, number][] = [];
  for (const [i, [step, level, shape]] of (song.intensity ?? []).entries()) {
    intensity.push([step, level]);
    const next = song.intensity![i + 1];
    if (typeof shape !== 'number' || !next) continue;
    const way = next[1] - level;
    for (let k = 1; k < Math.abs(way); k++) {
      const exact = step + (next[0] - step) * unbend(shape, k / Math.abs(way));
      const g = grid.findLast((entry) => entry.step <= exact)!;
      const at = g.step + Math.round((exact - g.step) / g.beat) * g.beat;
      if (at >= next[0]) break;
      if (at <= intensity.at(-1)![0]) intensity.pop();
      intensity.push([Math.max(at, step), level + k * Math.sign(way)]);
    }
  }
  previous = -1;
  for (const [bar, tonic, minor] of song.keys ?? []) {
    if (
      !Number.isInteger(bar) ||
      bar <= previous ||
      bar >= song.loopBars ||
      !(Number.isInteger(tonic) && tonic >= 0 && tonic < 12) ||
      typeof minor !== 'boolean'
    )
      throw new Error('Invalid key change');
    previous = bar;
  }
  // Integrating 60/BPM gives a logarithm for a linear BPM ramp. Its analytic
  // inverse keeps a fractional checkpoint and live beat scheduling on one clock.
  const scale = 60 / song.stepsPerBeat;
  const parts = [{ step: 0, seconds: 0, bpm: song.bpm, slope: 0 }];
  const secondsAt = (step: number) => {
    const part = parts.findLast((p) => p.step <= step)!;
    const delta = step - part.step;
    return (
      part.seconds +
      scale * (part.slope === 0 ? delta / part.bpm : Math.log1p((part.slope * delta) / part.bpm) / part.slope)
    );
  };
  previous = -1;
  for (const [step, bpm, curve] of song.tempo ?? []) {
    if (
      !Number.isInteger(step) ||
      step <= previous ||
      step >= lengthSteps ||
      !Number.isFinite(bpm) ||
      bpm < 20 ||
      bpm > 400 ||
      (curve !== undefined && (curve !== 'linear' || !step))
    )
      throw new Error('Invalid tracker tempo');
    const last = parts.at(-1)!;
    if (curve) last.slope = (bpm - last.bpm) / (step - last.step);
    parts.push({ step, seconds: secondsAt(step), bpm, slope: 0 });
    previous = step;
  }
  return {
    lengthSteps,
    barSteps,
    beatAt,
    secondsAt,
    intensity,
    bpmAt(step: number) {
      const part = parts.findLast((p) => p.step <= step)!;
      return part.bpm + part.slope * (step - part.step);
    },
    keyAt(step: number) {
      const change = song.keys?.findLast(([bar]) => barSteps[bar]! <= step + 1e-7);
      if (change) return { tonic: change[1], minor: change[2] };
      return song.markers && { tonic: song.markers.tonic, minor: song.markers.minor };
    },
    stepAt(seconds: number) {
      const part = parts.findLast((p) => p.seconds <= seconds)!;
      const delta = (seconds - part.seconds) / scale;
      return part.step + part.bpm * (part.slope === 0 ? delta : Math.expm1(delta * part.slope) / part.slope);
    },
  };
}

const pianos = new Set(['grand', 'upright']);
const bows = new Set(['violins', 'violas', 'cellos', 'cello', 'basses']);

/** Resolve damper and bow marks against the same non-linear clock as the notes.
 * A new pedal point clears the old harmony, including repeated 'down' events. */
function articulate(
  song: SongSource,
  notes: CompiledNote[],
  timing: Pick<CompiledSong, 'intensity' | 'barSteps' | 'lengthSteps' | 'secondsAt' | 'stepAt'>,
): CompiledNote[] {
  let previous = -1;
  for (const [step, depth] of song.pedal ?? []) {
    if (
      !Number.isInteger(step) ||
      step <= previous ||
      step > timing.lengthSteps ||
      !['down', 'half', 'up'].includes(depth)
    )
      throw new Error('Invalid piano pedal');
    previous = step;
  }
  const dramatic = song.kind === 'combat' || song.character === 'combat' || song.character === 'boss';
  const lastBow = new Map<number, number>();
  const result = notes.map((note, index) => {
    const name = note.effects?.sample ?? song.channels[note.channel]!.sample;
    if (!name) return note;
    const bowed = bows.has(name) || song.channels[note.channel]!.articulation === 'bowed';
    if (!pianos.has(name) && !bowed) return note;
    const force = timing.intensity.findLast(([step]) => step <= note.step)?.[1] ?? (dramatic ? 2 : 0);
    const soft = song.articulation ? song.articulation === 'flowing' : force < 2;
    const end = note.startSeconds + note.durationSeconds;
    if (bowed) {
      const join = soft && Math.abs((lastBow.get(note.channel) ?? -1) - note.startSeconds) < 0.16;
      lastBow.set(note.channel, end);
      const release = Math.max(0.85, Math.min(1.8, 1.33 + (60 - note.midi) * 0.016));
      const lowBow =
        (name === 'basses' || name === 'cellos' || name === 'cello') && note.lengthSteps >= song.stepsPerBeat;
      return {
        ...note,
        releaseSeconds: lowBow ? Math.max(1.5, release) : soft ? release : 0.36,
        bowJoin: join,
      };
    }
    const off = timing.stepAt(end);
    const pedal = song.pedal?.findLast(([step]) => step < off - 1e-6)?.[1] ?? (soft ? 'down' : 'up');
    const lift =
      song.pedal?.find(([step]) => step >= off - 1e-6)?.[0] ??
      timing.barSteps.find((step) => step >= off - 1e-6) ??
      timing.lengthSteps;
    let hold =
      Math.max(0, timing.secondsAt(lift) - end) * (pedal === 'down' ? 1 : pedal === 'half' ? 0.5 : 0);
    let release = soft ? Math.max(1.1, Math.min(2.8, 1.91 + (60 - note.midi) * 0.033)) : 0.44;
    for (let i = index + 1; i < notes.length; i++) {
      const next = notes[i]!;
      if (next.startSeconds > end + hold + release) break;
      const sample = next.effects?.sample ?? song.channels[next.channel]!.sample;
      if (!sample || !pianos.has(sample) || next.startSeconds < end - 0.01) continue;
      const interval = Math.abs(next.midi - note.midi) % 12;
      if (interval === 1 || interval === 11 || (note.midi < 53 && next.midi < 53 && interval !== 0)) {
        hold = Math.min(hold, Math.max(0, next.startSeconds - end - 0.12));
        release = Math.min(release, Math.max(0.32, next.startSeconds - end - hold + 0.22));
        break;
      }
    }
    return { ...note, holdSeconds: hold, releaseSeconds: release };
  });
  const last = new Map<number, number>();
  for (const [i, next] of result.entries()) {
    const index = last.get(next.channel);
    last.set(next.channel, i);
    if (index === undefined || !(next.bowJoin || next.effects?.legatoMs)) continue;
    const prev = result[index]!;
    const gap = next.startSeconds - prev.startSeconds - prev.durationSeconds;
    if (next.bowJoin || (next.startSeconds > prev.startSeconds && Math.abs(gap) < 0.16))
      result[index] = { ...prev, joinedToNext: true };
  }
  return result;
}

/** One note without an end, for a key that is still down. */
export function liveNote(
  song: CompiledSong,
  channel: number,
  midi: number,
  velocity: number,
  effects: RowEffects | undefined,
  take: number,
): CompiledNote {
  const def = song.channels[channel];
  if (!def) throw new Error('Unknown channel ' + channel);
  if (!(Number.isFinite(midi) && midi >= 0 && midi <= 127 && velocity >= 0 && velocity <= 1))
    throw new Error('Invalid live note');
  if (effects) {
    validateEffects(effects);
    for (const key of [
      'delay',
      'retrigger',
      'grace',
      'slideCents',
      'endVolume',
      'pitchCurve',
      'gainCurve',
    ] as const)
      if (effects[key] !== undefined) throw new Error(key + ' needs a written length');
    if (!def.sample) checkSynthEffects(effects);
  }
  const [note] = articulate(
    song.source,
    [
      {
        ...{ channel, midi, velocity, effects, take: effects?.take ?? take },
        ...{ step: 0, lengthSteps: song.source.stepsPerBeat, startSeconds: 0 },
        frequency: 440 * 2 ** ((midi - 69) / 12),
        durationSeconds: 60 / song.source.bpm,
      },
    ],
    song,
  );
  // The release suits the instrument. The length and the pedal belong to the player.
  return { ...note!, durationSeconds: Infinity, holdSeconds: 0 };
}

function checkSynthEffects(effects: RowEffects) {
  if (effects.grace || effects.legatoMs || effects.vibratoCents || effects.vibratoDelay)
    throw Error('Grace, sample legato and per-note vibrato require a sample');
  if (effects.pitchCurve !== undefined || effects.gainCurve !== undefined)
    throw Error('pitchCurve and gainCurve require a sample');
  if (effects.sample !== undefined) throw Error('Row sample requires a sampled channel');
  if (effects.take !== undefined) throw Error('take requires a sample');
  if (effects.releaseMs !== undefined || effects.damping !== undefined)
    throw Error('releaseMs and damping require a sample');
}

/** Arpeggiate only the pitches and duration supplied by the author. */
export function arpeggiate(rows: readonly SongNote[], options: SongChannel['arp']): readonly SongNote[] {
  if (!options) return rows;
  const { every, order = 'up', gate = 1 } = options;
  if (!Number.isSafeInteger(every) || every < 1 || !(gate > 0 && gate <= 1))
    throw Error('Invalid arpeggiator interval or gate');
  const groups = new Map<number, SongNote[]>();
  for (const row of rows) {
    const group = groups.get(row[0]) ?? [];
    group.push(row);
    groups.set(row[0], group);
  }
  const result: SongNote[] = [];
  for (const [step, group] of groups) {
    group.sort((a, b) => noteMidi(a[1]) - noteMidi(b[1]));
    if (order === 'down') group.reverse();
    const span = Math.max(...group.map((n) => n[2]));
    if (!Number.isSafeInteger(span) || span > 65536) throw Error('Invalid arpeggiator span');
    for (let delta = 0; delta < span; delta += every) {
      const held = group.filter((n) => n[2] > delta);
      const cycle = order === 'bounce' ? [...held, ...held.slice(1, -1).reverse()] : held;
      const [, pitch, length, velocity, effects] = cycle[(delta / every) % cycle.length]!;
      result.push([
        step + delta,
        pitch,
        Math.min(length - delta, Math.max(1, Math.round(every * gate))),
        velocity,
        effects,
      ]);
    }
  }
  return result;
}

export function compileSong(
  song: SongSource,
  options: { themes?: SongSource['patterns']; conditions?: readonly string[] } = {},
): CompiledSong {
  const secondsPerStep = 60 / song.bpm / song.stepsPerBeat;
  const timing = clock(song);
  const { lengthSteps } = timing;
  const songGain = decibelsToGain(song.masterGainDb);
  const channels: CompiledChannel[] = [];
  const notes: CompiledNote[] = [];
  checkAutomation(song.master?.automation);
  for (const layer of song.recording ?? []) checkAutomation(layer.automation);
  const piano = song.sharedPulse ? song.channels.find((c) => c.sample && pianos.has(c.sample)) : undefined;
  song.channels.forEach((channel, channelIndex) => {
    const atPiano = piano && channel.sample && pianos.has(channel.sample);
    if (
      channel.articulation !== undefined &&
      !['short', 'oneShot', 'ring', 'bowed'].includes(channel.articulation)
    ) {
      throw new Error('Invalid channel articulation');
    }
    const base = PATCHES[channel.patch];
    if (!base) throw new Error(`Song ${song.name} uses unknown patch ${channel.patch}`);
    const instrument = mergeInstrument(base, channel.instrument);
    for (const layer of instrument.oscillators) {
      if (
        layer.table &&
        (!layer.table.length ||
          layer.table.length > 8 ||
          layer.table.some((frame) => !frame.length || frame.length > 256 || !frame.every(Number.isFinite)))
      )
        throw Error('Invalid wavetable on channel ' + channelIndex);
      if (layer.fm && (!(layer.fm.ratio > 0) || !(layer.fm.decay > 0) || !(layer.fm.index >= 0)))
        throw Error('Invalid FM on channel ' + channelIndex);
    }
    if (!Number.isFinite(channel.vol) || channel.vol < 0 || Math.abs(channel.pan ?? 0) > 1)
      throw new Error('Invalid mix on channel ' + channelIndex);
    if (channel.layer !== undefined && ![0, 1, 2, 3].includes(channel.layer))
      throw new Error('Invalid tracker layer');
    if (
      channel.chokeGroup !== undefined &&
      (!Number.isSafeInteger(channel.chokeGroup) || channel.chokeGroup < 1)
    ) {
      throw new Error('Invalid choke group');
    }
    if (channel.offsetMs !== undefined && !(Math.abs(channel.offsetMs) <= 100))
      throw new Error('Invalid offset on channel ' + channelIndex);
    checkAutomation(channel.automation);
    let take = (channel.pan ?? 0) > 0 ? 1 : 0;
    channels.push({
      chokeGroup: channel.chokeGroup,
      ...(channel.articulation === 'ring' ? { ring: true } : {}),
      offsetSeconds: (channel.offsetMs ?? 0) / 1000,
      sample: channel.sample,
      instrument,
      level: channel.vol * songGain,
      pan: atPiano ? 0 : Math.max(-1, Math.min(1, channel.pan ?? instrument.pan)),
      sends: { ...instrument.sends, ...(atPiano ? piano.sends : channel.sends) },
    });
    let patternOffset = 0;
    for (const ref of channel.patterns) {
      const entry = typeof ref === 'string' ? { name: ref } : ref;
      const patternName = entry.name;
      const pattern = song.patterns[patternName] ?? options.themes?.[patternName];
      if (!pattern) throw new Error(`Song ${song.name} references missing pattern ${patternName}`);
      if (!Number.isInteger(pattern.steps) || pattern.steps <= 0) throw new Error('Invalid pattern length');
      if (entry.when && !options.conditions?.includes(entry.when)) {
        patternOffset += pattern.steps;
        continue;
      }
      for (const [step, note, length, velocity = DEFAULT_NOTE_VELOCITY, effects] of arpeggiate(
        pattern.notes,
        channel.arp,
      )) {
        if (effects !== undefined) {
          if (!effects || typeof effects !== 'object' || Array.isArray(effects))
            throw new Error('Invalid note effects');
          if (!channel.sample) checkSynthEffects(effects);
          validateEffects(effects);
        }
        if (
          !Number.isInteger(step) ||
          step < 0 ||
          !Number.isInteger(length) ||
          length < 1 ||
          step + length > pattern.steps ||
          !(velocity >= 0 && velocity <= 1)
        )
          throw new Error('Invalid sample note');
        const absolute = patternOffset + step;
        if (absolute >= lengthSteps) continue;
        const delay = (absolute % 2 === 1 ? song.swing : 0) + (effects?.delay ?? 0);
        const midi = noteMidi(note) + (entry.transpose ?? 0);
        const count = effects?.retrigger ?? 1;
        if (delay >= length || midi < 0 || midi > 127) throw new Error('Invalid pitch or delay');
        const span = (length - (effects?.delay ?? 0)) / count;
        for (let hit = 0; hit < count; hit++) {
          const position = absolute + delay + hit * span;
          // Preserve the round-robin position of later rows when one attack is pinned.
          const automaticTake = 1 + take++;
          notes.push({
            ...(effects && (effects.pitchCurve !== undefined || effects.gainCurve !== undefined)
              ? { curves: noteCurves(effects, position, span, song.tempo, timing) }
              : {}),
            take: effects?.take === undefined ? automaticTake : effects.take + hit,
            channel: channelIndex,
            step: absolute,
            lengthSteps: length,
            effects,
            midi,
            frequency: 440 * 2 ** ((midi - 69) / 12),
            velocity: Math.max(0, Math.min(1, velocity * (entry.velocity ?? 1))),
            startSeconds: timing.secondsAt(position),
            durationSeconds: timing.secondsAt(position + span) - timing.secondsAt(position),
          });
        }
      }
      patternOffset += pattern.steps;
    }
  });
  notes.sort(
    (left, right) =>
      left.startSeconds - right.startSeconds || left.channel - right.channel || left.midi - right.midi,
  );
  return {
    source: song,
    secondsPerStep,
    ...timing,
    lengthSeconds: timing.secondsAt(lengthSteps),
    channels,
    notes: articulate(song, notes, timing),
    seed: nameSeed(song.name),
  };
}

/** Humanised timing offset (seconds) and velocity for one note on one pass. */
export function humanizeNote(
  song: CompiledSong,
  note: CompiledNote,
  pass: number,
): { offsetSeconds: number; velocity: number } {
  const amount = song.source.humanize ?? 1;
  const sample = note.effects?.sample ?? song.channels[note.channel]?.sample;
  const locked =
    song.source.channels[note.channel]?.locked ||
    (sample &&
      (song.source.character === 'boss' ||
        song.source.character === 'combat' ||
        song.source.kind === 'combat') &&
      [
        'kick',
        'snare',
        'drum',
        'floor',
        'timpani',
        'hat',
        'crash',
        'lowtom',
        'hightom',
        'mute',
        'picked',
        'riff',
      ].includes(sample));
  const { timingMs, velocity } = song.channels[note.channel]!.instrument.humanize;
  const drift = song.source.sharedPulse
    ? humanizeUnit(song.seed, note.step, pass) * 12
    : humanizeUnit(song.seed, note.channel, note.step, note.midi, pass) * timingMs;
  const dynamics = humanizeUnit(song.seed ^ 0x5bd1e995, note.channel, note.step, note.midi, pass);
  return {
    offsetSeconds: locked ? 0 : (drift * amount) / 1000,
    velocity: Math.max(0.05, Math.min(1, note.velocity * (1 + dynamics * velocity * amount))),
  };
}

export interface ScheduledVoice {
  readonly note: CompiledNote;
  readonly channel: CompiledChannel;
  /** Absolute audio-context time. */
  readonly start: number;
  readonly duration: number;
  readonly velocity: number;
  /** True for notes re-entered mid-way when resuming from a saved position. */
  readonly resumed: boolean;
  readonly elapsed?: number;
}

export interface SequencerHost {
  currentTime(): number;
  playVoice(voice: ScheduledVoice): void;
  automate?(at: number, fromStep: number): void;
  setIntensity?(level: number, at: number, beatSeconds: number): void;
  setInterval(callback: () => void, milliseconds: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface SequencerStartOptions {
  /** Audio time at which playback starts. */
  readonly at: number;
  /** Song position (in steps) to start from. */
  readonly fromStep?: number;
  readonly loop: boolean;
  /** Playback goes on from another place in the song, so a late part has no attack left over from before. */
  readonly continues?: boolean;
  readonly onEnded?: () => void;
}

/** Shortest remaining tail worth re-entering when resuming mid-note. */
const RESUME_MINIMUM_SECONDS = 0.35;

/**
 * Look-ahead tracker scheduler. A coarse timer (default 250 ms) queues every note
 * starting within the next `lookaheadSeconds` onto the sample-accurate audio clock.
 * The generous look-ahead keeps playback seamless when a background tab throttles
 * timers to once per second.
 */
export class Sequencer {
  private song: CompiledSong | null = null;
  private origin = 0;
  private startAt = 0;
  private cursor = 0;
  private loop = false;
  private timer: unknown = null;
  private onEnded: (() => void) | null = null;
  private ended = false;

  constructor(
    private readonly host: SequencerHost,
    private readonly lookaheadSeconds = 1.5,
    private readonly tickMilliseconds = 250,
  ) {}

  get playing(): boolean {
    return this.song !== null && !this.ended;
  }
  get currentSong(): CompiledSong | null {
    return this.song;
  }

  start(song: CompiledSong, options: SequencerStartOptions): void {
    this.stop();
    const fromStep = Math.max(0, Math.min(song.lengthSteps, options.fromStep ?? 0));
    const fromSeconds = song.secondsAt(fromStep);
    this.song = song;
    this.loop = options.loop;
    this.startAt = options.at;
    this.origin = options.at - fromSeconds;
    this.cursor = options.at;
    this.onEnded = options.onEnded ?? null;
    this.ended = false;
    if (fromSeconds > 0) {
      const level = song.intensity.findLast(([step]) => step <= fromStep)?.[1];
      if (level !== undefined) this.host.setIntensity?.(level, options.at, 0.03);
      this.resumeSustainedNotes(fromSeconds, options.continues);
    }
    this.host.automate?.(options.at, fromStep);
    this.tick();
    if (!this.ended) this.timer = this.host.setInterval(() => this.tick(), this.tickMilliseconds);
  }

  stop(): void {
    if (this.timer !== null) this.host.clearInterval(this.timer);
    this.timer = null;
    this.song = null;
    this.onEnded = null;
    this.ended = false;
  }

  /** Song position in steps at audio time `at`; wraps when looping, clamps otherwise. */
  positionSteps(at = this.host.currentTime()): number {
    const song = this.song;
    if (!song) return 0;
    const elapsed = Math.max(0, at - this.origin);
    return song.stepAt(this.loop ? elapsed % song.lengthSeconds : Math.min(song.lengthSeconds, elapsed));
  }

  /** Seconds until a non-looping song ends (Infinity when looping or stopped). */
  remainingSeconds(at = this.host.currentTime()): number {
    const song = this.song;
    if (!song || this.loop) return Number.POSITIVE_INFINITY;
    return Math.max(0, this.origin + song.lengthSeconds - at);
  }

  /** Schedule every note up to `horizon` (defaults to now + look-ahead). Offline renders pass the song end. */
  tick(horizon = this.host.currentTime() + this.lookaheadSeconds): void {
    const song = this.song;
    if (!song || this.ended) return;
    const end = this.loop ? Number.POSITIVE_INFINITY : this.origin + song.lengthSeconds;
    const limit = Math.min(horizon, end);
    // A throttled tab may miss an entire window. Never replay a burst of stale attacks.
    if (this.cursor < this.host.currentTime() - 0.1) this.cursor = this.host.currentTime();
    while (this.cursor < limit) {
      const pass = Math.max(0, Math.floor((this.cursor - this.origin) / song.lengthSeconds + 1e-9));
      const passStart = this.origin + pass * song.lengthSeconds;
      if (pass > 0 && Math.abs(this.cursor - passStart) < 1e-7 && this.cursor > this.startAt)
        this.host.automate?.(passStart, 0);
      const windowEnd = Math.min(limit, passStart + song.lengthSeconds);
      for (const [step, level] of song.intensity) {
        const at = passStart + song.secondsAt(step);
        if (at >= this.cursor && at < windowEnd) {
          this.host.setIntensity?.(
            level,
            at,
            song.secondsAt(step + song.beatAt(step)) - song.secondsAt(step),
          );
        }
      }
      for (const note of song.notes) {
        const nominal = passStart + note.startSeconds;
        if (nominal < this.cursor) continue;
        if (nominal >= windowEnd) break;
        if (nominal < this.startAt) continue;
        const human = humanizeNote(song, note, pass);
        const channel = song.channels[note.channel]!;
        // A part ahead of the grid waits for the loop point. The grid itself decides which pass a note is in.
        const placed = channel.offsetSeconds ? Math.max(passStart, nominal + channel.offsetSeconds) : nominal;
        this.host.playVoice({
          note,
          channel,
          start: Math.max(this.startAt, placed + human.offsetSeconds),
          duration: note.durationSeconds,
          velocity: human.velocity,
          resumed: false,
        });
      }
      this.cursor = windowEnd;
    }
    if (this.host.currentTime() >= end) {
      this.ended = true;
      if (this.timer !== null) this.host.clearInterval(this.timer);
      this.timer = null;
      const callback = this.onEnded;
      this.onEnded = null;
      callback?.();
    }
  }

  private resumeSustainedNotes(fromSeconds: number, continues = false): void {
    const song = this.song!;
    for (const note of song.notes) {
      if (note.startSeconds >= fromSeconds) break;
      const channel = song.source.channels[note.channel]!;
      const compiled = song.channels[note.channel]!;
      const started = Math.max(0, note.startSeconds + compiled.offsetSeconds);
      if (started >= fromSeconds) {
        // A late part still has this attack to come.
        if (continues) continue;
        this.host.playVoice({
          ...{ note, channel: compiled, start: this.startAt + started - fromSeconds },
          ...{ duration: note.durationSeconds, velocity: note.velocity, resumed: false },
        });
        continue;
      }
      if (
        channel.articulation === 'short' ||
        channel.articulation === 'oneShot' ||
        channel.articulation === 'ring' ||
        (!channel.sample && song.channels[note.channel]!.instrument.oneShot)
      )
        continue;
      const remaining = started + note.durationSeconds + (note.holdSeconds ?? 0) - fromSeconds;
      if (remaining < RESUME_MINIMUM_SECONDS) continue;
      this.host.playVoice({
        note,
        channel: compiled,
        start: this.startAt,
        duration: remaining,
        elapsed: fromSeconds - started,
        velocity: note.velocity,
        resumed: true,
      });
    }
  }
}

/** Drop only marked doubles before both sample preparation and scheduling. */
export function arrangeForDevice(source: SongSource, cores: number, gib?: number): SongSource {
  if (cores > 4 && (gib === undefined || gib > 4)) return source;
  const channels = source.channels.filter((channel) => !channel.optional);
  return channels.length ? { ...source, channels } : source;
}
