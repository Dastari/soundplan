import { createGenerator } from 'ts-json-schema-generator';
import { writeFileSync } from 'node:fs';
const schema = createGenerator({
  path: 'src/types.ts',
  type: 'SongSource',
  tsconfig: 'tsconfig.json',
}).createSchema('SongSource');
// Named optional tuple members need explicit arity in draft 7.
const d = schema.definitions;
d.SongNote.minItems = 3;
d.SongSource.properties.tempo.items.minItems = 2;
Object.assign(d.SongNote.items[0], { type: 'integer', minimum: 0 });
Object.assign(d.SongNote.items[1], { pattern: '^[A-G][#b]?-?[0-9]$' });
Object.assign(d.SongNote.items[2], { type: 'integer', minimum: 1 });
Object.assign(d.SongNote.items[3], { minimum: 0, maximum: 1 });
Object.assign(d.SongSource.properties.bpm, { minimum: 20, maximum: 400 });
for (const key of ['gainCurve', 'pitchCurve']) {
  const curve = d.RowEffects.properties[key];
  curve.minItems = 1;
  curve.items.items[0].minimum = 0;
  Object.assign(
    curve.items.items[1],
    key === 'pitchCurve' ? { minimum: -1200, maximum: 1200 } : { minimum: 0 },
  );
}
Object.assign(d.RowEffects.properties.take, { type: 'integer', minimum: 1, maximum: 65535 });
Object.assign(d.RowEffects.properties.pan, { minimum: -1, maximum: 1 });
Object.assign(d.RowEffects.properties.releaseMs, { minimum: 5, maximum: 10000 });
Object.assign(d.RowEffects.properties.damping, { minimum: 0, maximum: 1 });
d.RowEffects.not = {
  anyOf: [{ required: ['pitchCurve', 'bendCents'] }, { required: ['pitchCurve', 'slideCents'] }],
};
Object.assign(d.SongChannel.properties.parallel.properties.mix, { minimum: 0, maximum: 1 });
const width = d.Insert.anyOf.find((item) => item.properties.width);
Object.assign(width.properties.width, { minimum: 0, maximum: 4 });
for (const [type, ranges] of Object.entries({
  room: { size: [0.25, 3], mix: [0, 1] },
  cabinet: { resonance: [60, 200], presence: [-12, 12], cutoff: [1800, 10000] },
  highGain: { drive: [0, 60], input: [-36, 36], output: [-48, 24], bassCut: [20, 1000], tone: [1000, 16000] },
  compressor: { attack: [0, 1], release: [0, 1], knee: [0, 40] },
})) {
  const insert = d.Insert.anyOf.find((item) => item.properties.type.const === type);
  for (const [key, [minimum, maximum]] of Object.entries(ranges))
    Object.assign(insert.properties[key], { minimum, maximum });
}
writeFileSync('song.schema.json', JSON.stringify(schema, null, 2) + '\n');
