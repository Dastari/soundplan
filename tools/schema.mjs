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
d.RowEffects.not = {
  anyOf: [{ required: ['pitchCurve', 'bendCents'] }, { required: ['pitchCurve', 'slideCents'] }],
};
const width = d.Insert.anyOf.find((item) => item.properties.width);
Object.assign(width.properties.width, { minimum: 0, maximum: 4 });
writeFileSync('song.schema.json', JSON.stringify(schema, null, 2) + '\n');
