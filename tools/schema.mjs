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
  curve.items.minItems = 2;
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
Object.assign(d.SongChannel.properties.offsetMs, { minimum: -100, maximum: 100 });
Object.assign(
  d.Shape.anyOf.find((item) => item.type === 'number'),
  { minimum: -1, maximum: 1 },
);
d.AutomationPoint.minItems = 2;
d.SongSource.properties.intensity.items.minItems = 2;
const key = d.SongSource.properties.keys.items;
Object.assign(key.items[0], { type: 'integer', minimum: 0 });
Object.assign(key.items[1], { type: 'integer', minimum: 0, maximum: 11 });
for (const [type, ranges] of Object.entries({
  delay: { feedback: [0, 0.95], mix: [0, 1], tone: [200, 20000] },
  room: { size: [0.25, 3], mix: [0, 1] },
  cabinet: { resonance: [60, 200], presence: [-12, 12], cutoff: [1800, 10000] },
  highGain: { drive: [0, 60], input: [-36, 36], output: [-48, 24], bassCut: [20, 1000], tone: [1000, 16000] },
  compressor: { attack: [0, 1], release: [0, 1], knee: [0, 40] },
})) {
  const insert = d.Insert.anyOf.find((item) => item.properties.type.const === type);
  for (const [key, [minimum, maximum]] of Object.entries(ranges))
    Object.assign(insert.properties[key], { minimum, maximum });
}
const { beats } = d.Insert.anyOf.find((item) => item.properties.type.const === 'delay').properties;
Object.assign(beats, { exclusiveMinimum: 0, maximum: 8 });
writeFileSync('song.schema.json', JSON.stringify(schema, null, 2) + '\n');
