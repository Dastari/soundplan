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
writeFileSync('song.schema.json', JSON.stringify(schema, null, 2) + '\n');
