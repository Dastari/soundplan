// Build the optional, shared static bank. No recorded tracks or network access required.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => JSON.parse(readFileSync(join(root, 'library', file), 'utf8'));
const hash = (data) => createHash('sha256').update(data).digest('hex');

export function sharedBank(destination) {
  const map = read('instruments.json');
  const aliases = read('aliases.json');
  const rows = read('ledger.json');
  const wanted = new Set();
  for (const [name, def] of Object.entries(map)) {
    const source = def.alias ? map[def.alias] : def;
    if (!source?.zones?.length) throw Error('Empty instrument ' + name);
    for (const zone of source.zones) {
      wanted.add(zone.file);
      if (zone.releaseSample && !map[zone.releaseSample.instrument]) throw Error('Missing release on ' + name);
    }
  }
  const files = new Set();
  const hashes = new Set();
  const sources = new Set();
  const ledger = rows.map(({ path, ...item }) => {
    const { file, sha256 } = item;
    if (!/^[\w.-]+\.(flac|mp3|opus)$/.test(file) || !['bank/', 'performance/', 'performance/contacts/', 'library/audio/'].some((dir) => path === dir + file))
      throw Error('Invalid sample path ' + file);
    if (!wanted.delete(file) || hashes.has(sha256)) throw Error('Duplicate or unused take ' + file);
    if (!item.licence || !item.author || !item.seconds || hash(readFileSync(join(root, path))) !== sha256)
      throw Error('Check provenance and audio for ' + file);
    if (item.sourceSha256 && ['kit', 'core'].includes(item.collection)) {
      if (sources.has(item.sourceSha256)) throw Error('Repeated source recording ' + file);
      sources.add(item.sourceSha256);
    }
    hashes.add(sha256);
    files.add(file);
    return item;
  });
  if (wanted.size) throw Error('Missing audio ' + [...wanted].join(', '));
  for (const [old, { file, gain }] of Object.entries(aliases)) {
    if (files.has(old) || !files.has(file) || !(gain > 0)) throw Error('Invalid take alias ' + old);
  }
  for (const file of readdirSync(join(root, 'library/audio'))) {
    if (!files.has(file)) throw Error('Unlisted recording ' + file);
  }
  if (destination) {
    const output = resolve(destination);
    const indexes = { 'instruments.json': map, 'aliases.json': aliases, 'ledger.json': ledger };
    mkdirSync(output, { recursive: true });
    // Never clear a caller's directory or leave stale files in a new bank.
    for (const name of readdirSync(output)) {
      if (!files.has(name) && !Object.hasOwn(indexes, name)) throw Error('Use a fresh directory. Unexpected file ' + name);
    }
    for (const { file, path, sha256 } of rows) {
      const target = join(output, basename(file));
      if (existsSync(target)) {
        if (hash(readFileSync(target)) !== sha256) throw Error('Conflicting sample ' + file);
      } else writeFileSync(target, readFileSync(join(root, path)), { flag: 'wx' });
    }
    for (const [name, data] of Object.entries(indexes)) writeFileSync(join(output, name), JSON.stringify(data) + '\n');
  }
  return { map, ledger, aliases };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ?? 'build/bank';
  const { map, ledger, aliases } = sharedBank(target === '--verify' ? undefined : target);
  console.log(target, Object.keys(map).length, 'instruments,', ledger.length, 'unique takes,', Object.keys(aliases).length, 'legacy mappings');
}
