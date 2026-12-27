import { sourceSeconds, type Curve } from './curves.js';
import { sampleZone, zoneRate, type InstrumentMap } from './sample-bank.js';
import type { CompiledSong } from './sequencer.js';

/** Compare the authored gate (including pedal, excluding fade) with untrimmed recordings. */
export function durationWarnings(song: CompiledSong, map: InstrumentMap, seconds: (file: string) => number) {
  const warnings = [];
  for (const note of song.notes) {
    const name = note.effects?.sample ?? song.channels[note.channel]!.sample;
    if (!name || song.source.channels[note.channel]?.articulation === 'oneShot') continue;
    const z = sampleZone(map, name, note.midi, note.velocity, note.take);
    if (z.oneShot ?? map[name]?.oneShot ?? map[map[name]?.alias ?? name]?.oneShot) continue;
    const length = seconds(z.file);
    if (!(Number.isFinite(length) && length >= 0)) throw Error('Invalid duration for ' + z.file);
    if (z.loop && z.loop[0] >= 0 && z.loop[0] < z.loop[1] && z.loop[1] <= length) continue;
    const gate = note.durationSeconds,
      hold = note.holdSeconds ?? 0,
      required = gate + hold;
    const fx = note.effects;
    const entry = Math.max(z.offset, (fx?.legatoMs ?? (note.bowJoin ? 110 : 0)) / 1000);
    const capacity = (length - entry) / zoneRate(z, note.midi);
    const bend = fx?.bendCents ?? 0;
    const curve: Curve = note.curves?.pitch ?? [
      [0, bend],
      ...(bend ? [[Math.min(0.33, gate * 0.43), 0] as const] : []),
      [required, fx?.slideCents ?? 0],
    ];
    if (sourceSeconds(curve, required) <= capacity + 1e-6) continue;
    // Invert the monotone source cursor, even for descending and multi-segment ramps.
    let available = 0,
      high = required;
    for (let i = 0; i < 36; i++) {
      const mid = (available + high) / 2;
      if (sourceSeconds(curve, mid) <= capacity) available = mid;
      else high = mid;
    }
    warnings.push({
      channel: note.channel,
      step: note.step,
      take: note.take ?? 1,
      file: z.file,
      gate,
      hold,
      required,
      available,
      shortfall: required - available,
    });
  }
  return warnings;
}
