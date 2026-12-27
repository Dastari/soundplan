import { compileSong } from './sequencer.js';
import type { SongChannel, SongNote, SongPattern, SongSource } from './types.js';

/** One bar of independent rows, relative to the bar line. */
export interface EncounterPart {
  readonly channel: Omit<SongChannel, 'patterns' | 'layer'>;
  readonly notes: readonly SongNote[];
}

export interface Encounter {
  /** Elapsed audio seconds from the start of this performance. */
  readonly engageAt: number;
  readonly clearAt: number;
  readonly combatBpm: number;
  readonly calmLevel?: number;
  readonly combatLevel?: number;
  /** Opening bar only. Use several parts for separately routed kit pieces. */
  readonly fill: readonly EncounterPart[];
  /** Repeat once per combat bar, including the entry. */
  readonly layers: readonly EncounterPart[];
}

/** Plan one encounter before playback. Keep the original notes and their pitch.
 * Both requests snap forward on the running clock, with a one-bar tempo ramp
 * in each direction. The returned score needs no special player.
 */
export function arrangeEncounter(source: SongSource, plan: Encounter): SongSource {
  if (source.recording?.length || source.tempo?.length || source.meter?.length)
    throw Error('Expected a constant-tempo, fixed-meter note score');
  const { engageAt, clearAt, combatBpm, calmLevel = 0, combatLevel = 3 } = plan;
  if (!(engageAt >= 0 && clearAt > engageAt && Number.isFinite(clearAt)))
    throw Error('Invalid encounter times');
  if (!(combatBpm >= 20 && combatBpm <= 400 && combatLevel > calmLevel))
    throw Error('Invalid encounter tempo or levels');
  const clock = compileSong(source);
  const bar = source.stepsPerBeat * source.beatsPerBar;
  const enter = clock.barSteps.find((step) => clock.secondsAt(step) >= engageAt);
  if (enter === undefined || enter + bar >= clock.lengthSteps) throw Error('No room for the entry ramp');
  const entry: NonNullable<SongSource['tempo']> = [
    [enter, source.bpm],
    [enter + bar, combatBpm, 'linear'],
  ];
  const running = compileSong({ ...source, tempo: entry });
  const leave = running.barSteps.find((step) => step > enter && running.secondsAt(step) >= clearAt);
  if (leave === undefined || leave + bar >= clock.lengthSteps)
    throw Error('No room for the return ramp and calm ending');
  const tempo: NonNullable<SongSource['tempo']> = [
    ...entry,
    ...(leave > enter + bar ? [[leave, combatBpm] as const] : []),
    [leave + bar, source.bpm, 'linear'],
  ];
  const patterns: Record<string, SongPattern> = { ...source.patterns };
  const channels = [...source.channels];
  const add = (part: EncounterPart, repeat: boolean) => {
    const notes: SongNote[] = [];
    const key = 'encounter-' + channels.length;
    if (Object.hasOwn(patterns, key)) throw Error('Pattern name already used: ' + key);
    for (const [step, ...row] of part.notes) {
      if (step < 0 || step + row[1] > bar) throw Error('Encounter rows must fit one bar');
      for (let start = enter; start < (repeat ? leave : enter + bar); start += bar)
        notes.push([start + step, ...row]);
    }
    patterns[key] = { steps: clock.lengthSteps, notes: notes.sort((a, b) => a[0] - b[0]) };
    channels.push({ ...part.channel, patterns: [key], layer: 0 });
  };
  for (const part of plan.fill) add(part, false);
  for (const part of plan.layers) add(part, true);
  const result: SongSource = {
    ...source,
    tempo,
    channels,
    patterns,
    intensity: [...(enter ? [[0, calmLevel] as const] : []), [enter, combatLevel], [leave, calmLevel]],
  };
  compileSong(result);
  return result;
}
