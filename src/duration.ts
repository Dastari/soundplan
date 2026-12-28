import { secondsUntil, sourceSeconds } from './curves.js';
import { sampleZone, zoneRate, type InstrumentMap } from './sample-bank.js';
import type { CompiledSong } from './sequencer.js';
import { entrySeconds, gatePitch } from './voice.js';

/**
 * Compare the authored gate with untrimmed recordings. This includes the pedal and a `releaseMs` of the
 * row, but not the usual fade of an instrument.
 */
export function durationWarnings(song: CompiledSong, map: InstrumentMap, seconds: (file: string) => number) {
  const warnings = [];
  for (const note of song.notes) {
    const name = note.effects?.sample ?? song.channels[note.channel]!.sample;
    if (!name || ['oneShot', 'ring'].includes(song.source.channels[note.channel]?.articulation ?? ''))
      continue;
    const z = sampleZone(map, name, note.midi, note.velocity, note.take);
    if (z.ring) continue;
    if (z.oneShot ?? map[name]?.oneShot ?? map[map[name]?.alias ?? name]?.oneShot) continue;
    const length = seconds(z.file);
    if (!(Number.isFinite(length) && length >= 0)) throw Error('Invalid duration for ' + z.file);
    if (z.loop && z.loop[0] >= 0 && z.loop[0] < z.loop[1] && z.loop[1] <= length) continue;
    const gate = note.durationSeconds,
      hold = note.holdSeconds ?? 0,
      release = (note.effects?.releaseMs ?? 0) / 1000,
      required = gate + hold + release;
    const capacity = (length - entrySeconds(z, note)) / zoneRate(z, note.midi);
    const curve = gatePitch(note, gate, gate + hold);
    if (sourceSeconds(curve, required) <= capacity + 1e-6) continue;
    const available = secondsUntil(curve, capacity);
    warnings.push({
      channel: note.channel,
      step: note.step,
      take: note.take ?? 1,
      file: z.file,
      gate,
      hold,
      release,
      required,
      available,
      shortfall: required - available,
    });
  }
  return warnings;
}
