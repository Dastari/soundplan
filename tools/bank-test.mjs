import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileSong, SampleBank } from '../dist/index.js';
import { sharedBank } from './bank.mjs';

const { map, ledger, aliases } = sharedBank();
const bank = new SampleBank(map);
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('Finale 29 preserves the published score, all instrument takes and every selected zone', () => {
  // Fingerprints from the published Composer demo (#22) before bank consolidation.
  const source = read('library/finale-29.song.json');
  assert.equal(digest(source), '4efdd7ed98d220d7395704af0e6a89c15bf98e3fc8fb7ad622db258f7f8c5d8b');
  const score = compileSong(source);
  assert.equal(score.notes.length, 2372);
  assert.equal(score.lengthSeconds, 130.8);
  assert.equal(source.recording, undefined);
  const defs = Object.keys(map).filter((name) => name.startsWith('Foundry ')).sort().map((name) => map[name]);
  assert.equal(digest(defs), 'c3def8749fab3e6e912846c5b44f2e1d0071e6bb9d3fc8cb7c887a30b52850dd');
  const zones = score.notes.map((n) =>
    bank.zone(n.effects?.sample ?? score.channels[n.channel].sample, n.midi, n.velocity, n.take),
  );
  assert.equal(digest(zones), '17d3238247d7ef0607b4cb691191104a9b16215d1e55063f24ad9e24fa9718eb');
  const files = new Set(defs.flatMap((d) => d.zones.map((z) => z.file)));
  assert.equal(files.size, 512);
  for (const file of bank.files(score)) files.add(file);
  const sums = new Map(ledger.map((r) => [r.file, r.sha256]));
  assert.equal(files.size, 596);
  assert.equal(digest([...files].sort().map((f) => [f, sums.get(f)])), 'bb2e0baa1bf65597d64327eeadb7bb572c0fed077db07aad66cf720cdf275892');
});

test('the shared map keeps core zones and only remaps calibrated versions of the same drum hits', () => {
  const core = read('bank/instruments.json');
  const files = new Map(ledger.map((r) => [r.file, r]));
  for (const [name, def] of Object.entries(core)) {
    for (const zone of def.zones ?? []) Object.assign(zone, aliases[zone.file]);
    assert.deepEqual(map[name], def);
  }
  for (const row of read('bank/ledger.json')) {
    const retained = files.get(aliases[row.file]?.file ?? row.file);
    assert.equal(row.sourceSha256, retained.sourceSha256);
    if (aliases[row.file]) assert.equal(retained.collection, 'kit');
  }
  assert.equal(Object.keys(aliases).length, 23);
});
