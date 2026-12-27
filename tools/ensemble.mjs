// Build a separate performance from the existing attacks. No changes to default examples or banks.
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { compileSong, noteMidi, SampleBank } from '../dist/index.js';
const out = process.argv[2];
if (!out) throw Error('Supply a fresh directory for the ensemble');
mkdirSync(out);
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, value) =>
  writeFileSync(out + '/' + file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const bank = read('bank/instruments.json');
const extras = read('performance/instruments.json');
const contacts = read('performance/contacts/ledger.json').files;
const map = { ...bank, ...extras };
map.stringLift = {
  attack: 0,
  release: 0,
  oneShot: true,
  zones: [40, 48, 56, 64, 72, 80].flatMap((root) => contacts.map(({ file }) => ({ file, root, min: 0 }))),
};
for (const key of ['riff', 'palmMute', 'drivenLead']) {
  for (const z of map[key].zones)
    z.releaseSample = { instrument: 'stringLift', gain: key === 'palmMute' ? 0.025 : 0.04 };
}
for (const key of ['kick', 'snare', 'hat', 'palmMute']) map[key].oneShot = true;
const sources = new Map();
for (const [key, def] of Object.entries(map)) {
  const directory = key === 'stringLift' ? 'performance/contacts' : extras[key] ? 'performance' : 'bank';
  for (const z of def.zones ?? []) sources.set(z.file, directory);
}
write('instruments.json', map);
for (const [file, dir] of sources) copyFileSync(dir + '/' + file, out + '/' + file);
const kit = {
  gain: 1,
  inserts: [
    { type: 'compressor', threshold: -22, ratio: 1.6, knee: 9, attack: 0.021, release: 0.145 },
    { type: 'room', size: 0.84, mix: 0.14 },
  ],
};
for (const name of ['19-riff-combat', '06-theme-finale-v02b', '03-theme-development']) {
  const score = read('examples/' + name + '.song.json');
  delete score.recording;
  delete score.stingers;
  delete score.sections;
  const old = compileSong(score);
  score.buses = { ...score.buses, kit };
  for (const c of score.channels) {
    if (c.sample === 'riff') {
      c.inserts = [
        { type: 'amp', drive: 3.4, tone: 6100 },
        { type: 'cabinet', presence: -1.5, cutoff: 5300 },
        { type: 'room', size: 1.2, mix: 0.1 },
      ];
      for (const ref of c.patterns) {
        const part = score.patterns[typeof ref === 'string' ? ref : ref.name];
        for (const row of part.notes) {
          const pitch = noteMidi(row[1]);
          const sample =
            pitch >= 55
              ? 'drivenLead'
              : pitch >= 40 && row[2] < score.stepsPerBeat * 0.42
                ? 'palmMute'
                : 'riff';
          if (sample === 'riff') continue;
          row[3] ??= 0.8;
          row[4] = { ...row[4], sample };
        }
      }
    } else if (['snare', 'hat', 'kick'].includes(c.sample)) {
      c.bus = 'kit';
      if (c.sample === 'snare') c.inserts = [{ type: 'eq', hz: 220, q: 1, db: 1.8 }];
    } else if (c.sample === 'picked') {
      c.inserts = [
        { type: 'eq', hz: 95, q: 0.8, db: 2.3 },
        { type: 'compressor', threshold: -24, ratio: 2, attack: 0.025, release: 0.17 },
      ];
    } else if (['cellos', 'violins', 'basses'].includes(c.sample)) {
      c.articulation = 'bowed';
      c.inserts = [{ type: 'room', size: 1.8, mix: 0.17 }];
    }
  }
  const song = compileSong(score);
  const events = (s) => s.notes.map((n) => [n.startSeconds, n.durationSeconds, n.midi, n.velocity]);
  if (JSON.stringify(events(old)) !== JSON.stringify(events(song))) throw Error('Changed notes in ' + name);
  console.log(name, song.notes.length, 'events', new SampleBank(map).files(song).size, 'files');
  write(name + '.song.json', score);
}
