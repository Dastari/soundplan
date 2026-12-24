// Prepare optional instrument maps and matched A/B renders of the existing score data.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { SampleBank, compileSong, noteMidi } from '../dist/index.js';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const [directory, ...args] = process.argv.slice(2);
if (!directory) throw Error('Specify an output directory');
const out = resolve(directory);
const bank = out + '/bank';
mkdirSync(bank, { recursive: true });
const base = read('bank/instruments.json');
const extra = read('performance/instruments.json');
const map = { ...base, ...extra };
for (const [name, source] of [
  ['bowSection', 'violins'],
  ['bowLow', 'cellos'],
]) {
  // Alternate the two recorded dynamics for distinct bow contacts.
  const section = base[source];
  map[name] = {
    ...section,
    zones: section.zones.map((z) => ({ ...z, min: 0, attack: z.min === 0 ? 0.027 : 0.011, release: 0.35 })),
  };
}
const write = (file, obj) => writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
write(bank + '/instruments.json', map);
for (const [name, def] of Object.entries({ ...base, ...extra }))
  for (const z of def.zones ?? [])
    copyFileSync((extra[name] ? 'performance/' : 'bank/') + z.file, bank + '/' + z.file);
const ids = ['06-theme-finale-v02b', '18-classical-guitar', '03-theme-development'];
for (const id of ids) {
  if (args.some((a) => /^\d\d$/.test(a)) && !args.includes(id.slice(0, 2))) continue;
  const s = read('examples/' + id + '.song.json');
  delete s.recording;
  delete s.stingers;
  delete s.sections;
  const old = compileSong(s);
  const render = (key, score) => {
    const path = out + '/' + id + '-' + key;
    write(path + '.song.json', score);
    if (!args.includes('--prepare'))
      execFileSync(
        process.execPath,
        ['tools/render.mjs', path + '.song.json', path + '.wav', '--flat', '--level=3', '--bank=' + bank],
        { stdio: 'inherit' },
      );
  };
  if (!args.includes('--after')) render('before', s);
  if (id.startsWith('06')) {
    for (const c of s.channels)
      if (['hat', 'snare'].includes(c.sample)) c.inserts = [{ type: 'eq', hz: 9200, q: 0.9, db: 5 }];
    const ch = s.channels.find((c) => c.sample === 'riff');
    const ref = ch.patterns.at(-1),
      part = s.patterns[ref];
    // Route existing attacks without moving them or adding notes.
    const held = (row) => noteMidi(row[1]) >= 55 || row[2] >= 42;
    s.patterns.muted = { ...part, notes: part.notes.filter((row) => !held(row)) };
    part.notes = part.notes.filter(held);
    s.channels.push({
      ...ch,
      patterns: [...ch.patterns.slice(0, -1), 'muted'],
      sample: 'palmMute',
      vol: 0.45,
      inserts: [
        { type: 'amp', drive: 4, tone: 6500 },
        { type: 'eq', hz: 3500, q: 0.8, db: 4 },
      ],
    });
    Object.assign(ch, {
      sample: 'drivenLead',
      vol: 0.41,
      inserts: [
        { type: 'amp', drive: 4, tone: 7400 },
        { type: 'eq', hz: 3500, q: 0.8, db: 4 },
      ],
    });
  } else if (id.startsWith('18')) {
    const contacts = read('performance/nylon-expression.json');
    const part = s.patterns[s.channels[0].patterns[0]];
    for (const row of part.notes) {
      const contact = contacts[row[0] + '-' + row[1]];
      if (contact) row[4] = { ...row[4], ...contact };
    }
    Object.assign(s.channels[0], {
      sample: 'fingerNylon',
      inserts: [
        { type: 'filter', hz: 3500, q: -2 },
        { type: 'eq', hz: 2050, q: 0.8, db: -5 },
      ],
    });
  } else {
    s.articulation = 'flowing';
    for (const ch of [...s.channels]) {
      ch.inserts = [{ type: 'filter', hz: 5900, q: -2 }];
      if (ch.sample === 'grand') ch.inserts.unshift({ type: 'eq', hz: 2500, q: 1.1, db: -3 });
      if (!['violins', 'cellos'].includes(ch.sample)) continue;
      ch.sample = ch.sample === 'violins' ? 'bowSection' : 'bowLow';
      ch.articulation = 'bowed';
      if (ch.sample === 'bowSection') {
        const part = s.patterns[ch.patterns[0]];
        const low = part.notes.filter((row) => noteMidi(row[1]) < 60);
        part.notes = part.notes.filter((row) => noteMidi(row[1]) >= 60);
        s.patterns.lowerLine = { steps: part.steps, notes: low };
        s.channels.push({ ...ch, sample: 'bowLow', patterns: ['lowerLine'], vol: 0.57 });
      }
      ch.inserts.unshift({ type: 'eq', hz: 2800, q: 0.7, db: -7 });
    }
  }
  const song = compileSong(s);
  const signature = (x) =>
    x.notes.map((n) => [n.midi, n.startSeconds, n.durationSeconds, n.velocity].join('/')).sort();
  if (JSON.stringify(signature(old)) !== JSON.stringify(signature(song)))
    throw Error('Performance notes changed');
  console.log(
    id,
    song.notes.length,
    'events',
    new SampleBank(map).files(song).size,
    'files',
    song.notes.filter((n) => n.bowJoin).length,
    'joins',
  );
  render('after', s);
  if (args.includes('--parts')) {
    const solo = (key, keep) => render(key, { ...s, channels: s.channels.filter(keep) });
    if (id.startsWith('06')) {
      solo('lead', (c) => c.sample === 'drivenLead');
      solo('band', (c) => ['drivenLead', 'palmMute', 'picked', 'kick', 'snare', 'hat'].includes(c.sample));
    }
    if (id.startsWith('03')) solo('no-piano', (c) => c.sample !== 'grand');
  }
}
