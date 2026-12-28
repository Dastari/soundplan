import type { Curve } from './curves.js';
import type { sampleZone, Zone } from './sample-bank.js';
import type { CompiledNote } from './sequencer.js';

/** A note that sounds until its key comes up. All changes are smoothed. Times default to now. */
export interface LiveVoice {
  /** Cents from the pitch that was played. */
  bend(cents: number, at?: number): void;
  /** Multiplier on the level of this note. */
  level(multiplier: number, at?: number): void;
  /** Key up. The note ends as a written one does, with the release and the lift of its instrument. */
  off(at?: number): void;
}
export const SILENT: LiveVoice = { bend() {}, level() {}, off() {} };

/** The nodes that a player's hand moves while a note sounds. */
export function touch(context: BaseAudioContext, start: number, sources: Set<AudioScheduledSourceNode>) {
  const cents = context.createConstantSource(),
    level = context.createGain();
  cents.offset.value = 0;
  cents.start(start);
  sources.add(cents);
  cents.onended = () => sources.delete(cents);
  const glide = (param: AudioParam, value: number, at = context.currentTime) => {
    if (!Number.isFinite(value)) throw Error('Invalid live control');
    param.setTargetAtTime(value, Math.max(start, at), 0.012);
  };
  return {
    cents,
    output: level,
    bend: (value: number, at?: number) => glide(cents.offset, value, at),
    level: (value: number, at?: number) => glide(level.gain, Math.max(0, value), at),
  };
}

/** Seconds of fade after the gate. The row decides, then the take, the phrasing and the instrument. */
export function releaseSeconds(zone: ReturnType<typeof sampleZone>, note: CompiledNote) {
  const row = note.effects?.releaseMs;
  return row === undefined ? (zone.release ?? note.releaseSeconds ?? zone.instrument.release) : row / 1000;
}

/** Seconds into the recording at which a note enters. */
export function entrySeconds(zone: ReturnType<typeof sampleZone>, note: CompiledNote) {
  return Math.max(zone.offset, (note.effects?.legatoMs ?? (note.bowJoin ? 110 : 0)) / 1000);
}

/** Stereo position of a voice beside its channel's. */
export function voicePan(zone: Pick<Zone, 'pan'> | undefined, note: CompiledNote) {
  return (zone?.pan ?? 0) + (note.effects?.pan ?? 0);
}

/** An input of a channel for one voice with a stereo position of its own. Call `leave` when it has ended. */
export type Place = (pan: number) => { input: AudioNode; leave: () => void };

export function seatVoice(context: BaseAudioContext, output: AudioNode, centre?: AudioNode): Place {
  return (pan) => {
    const input = context.createStereoPanner();
    input.pan.value = pan;
    centre?.connect(input.pan);
    input.connect(output);
    return {
      input,
      leave() {
        centre?.disconnect(input.pan);
        input.disconnect();
      },
    };
  };
}

/** Cents over the length of a note, from its own curve or its bend and slide. */
export function gatePitch(note: CompiledNote, gate: number, end = gate): Curve {
  const bend = note.effects?.bendCents ?? 0;
  return (
    note.curves?.pitch ?? [
      [0, bend],
      ...(bend ? [[Math.min(0.33, gate * 0.43), 0] as const] : []),
      [end, note.effects?.slideCents ?? 0],
    ]
  );
}

/**
 * The edge of the hand on a string. The attack passes whole. Then the highs fall to a few harmonics
 * and the level dies away. A seek enters both envelopes where they would have been.
 */
export function damp(
  context: BaseAudioContext,
  input: AudioNode,
  amount: number,
  frequency: number,
  start: number,
  attack: number,
  elapsed: number,
) {
  const tone = context.createBiquadFilter(),
    level = context.createGain();
  // A shelf at 0 dB lets the pick through untouched, which a low-pass never does.
  tone.type = 'highshelf';
  tone.frequency.value = Math.max(500, Math.min(8000, frequency * 13));
  const settle = (param: AudioParam, from: number, to: number, after: number, seconds: number) => {
    const past = elapsed - after;
    param.setValueAtTime(past > 0 ? to + (from - to) * Math.exp(-past / seconds) : from, start);
    param.setTargetAtTime(to, start + Math.max(0, -past), seconds);
  };
  settle(tone.gain, 0, -28 * amount, attack + 0.008, 0.03);
  settle(level.gain, 1, 0, attack + 0.02, 0.13 / amount ** 2);
  return input.connect(tone).connect(level);
}
