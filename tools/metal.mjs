// Make a two-bar performance with a self-contained bank. Run after npm run build.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bassString,
  guitarRig,
  guitarStroke,
  guitarString,
  pickedString,
  kickStrike,
} from '../dist/index.js';

const folder = process.argv[2];
if (!folder) throw Error('Pass a new directory for the example and bank');
const song = {
  name: 'Downstrokes',
  bpm: 100,
  beatsPerBar: 4,
  stepsPerBeat: 96,
  swing: 0,
  humanize: 0,
  loopBars: 2,
  loop: false,
  masterGainDb: -6,
  channels: [],
  patterns: {},
};
function part(name, sample, notes, vol, pan, inserts = []) {
  song.channels.push({ patch: 'pluck', patterns: [name], sample, vol, pan, locked: true, inserts });
  song.patterns[name] = { steps: 768, notes };
}
const pickBanks = { down: 'downPick', up: 'upPick' };
const kick = [],
  snare = [];
for (let beat = 0; beat < 8; beat++) {
  const at = beat * 96;
  if (beat % 2) snare.push([at, 'C3', 24, 0.93, { take: beat === 3 ? 2 : 1 }]);
  for (const off of beat % 2 ? [24] : [0, 24, 48, 72]) {
    kick.push([at + off, 'C2', 14, off % 48 ? 0.85 : 0.98, { take: 1 + (kick.length % 3), releaseMs: 36 }]);
  }
}
part('pedals', 'head', kick, 0.34, 0);
part('backbeat', 'snare', snare, 0.43, -0.07, [{ type: 'room', size: 1.1, mix: 0.3 }]);
for (const [i, side] of ['left', 'right'].entries()) {
  const notes = [];
  for (let bar = 0; bar < 2; bar++) {
    const at = bar * 384,
      root = bar ? 0 : 2;
    for (const step of [0, 24, 48, 72, 96, 216, 240, 264, 288]) {
      const mute = step !== 96 && step !== 288;
      notes.push(
        ...guitarStroke({
          step: at + step + i,
          length: mute ? 18 : 90,
          tuning: ['D2', 'A2', 'D3', 'G3', 'B3', 'E4'],
          frets: [root, root, root],
          depth: mute ? 2 : 3,
          velocity: mute ? 0.89 : 0.985,
          direction: mute && step % 48 ? 'up' : 'down',
          take: 1 + ((step / 24 + i) % 3),
          samples: pickBanks,
          falloff: mute ? 0.86 : 0.94,
          cents: i ? 4 : -3,
          mute: mute ? 0.85 : 0,
        }),
      );
    }
  }
  part(side, pickBanks.down, notes, 0.9, i ? 0.86 : -0.86, guitarRig(side));
}
part(
  'bend',
  'feedbackLead',
  [
    [
      576,
      'A4',
      132,
      0.88,
      {
        pitchCurve: [
          [0, 0],
          [35, 0],
          [62, 200],
          [103, 200],
          [132, 0],
        ],
        vibratoCents: 17,
        vibratoDelay: 0.41,
      },
    ],
  ],
  0.7,
  0,
  guitarRig('lead'),
);

const source = JSON.parse(readFileSync('bank/instruments.json', 'utf8'));
const head = { attack: 0.0001, release: 0.09, oneShot: true, zones: [] };
const map = { snare: source.snare, head };
const rate = 48000;
const audio = new Map();
for (const direction of ['down', 'up']) {
  const zones = [];
  for (const root of [38, 40, 45, 47, 50, 52]) {
    for (let take = 1; take <= 3; take++) {
      const file = direction + '-' + root + '-' + take + '.wav';
      zones.push({ root, file, min: 0 });
      audio.set(file, wav(pickedString({ root, rate, seconds: 1, direction, take })));
    }
  }
  map[pickBanks[direction]] = { attack: 0.0006, release: 0.07, zones };
}
for (const [min, strength] of [
  [0, 0.77],
  [0.91, 1],
]) {
  for (let take = 1; take <= 3; take++) {
    const file = 'head-' + min * 100 + '-' + take + '.wav';
    head.zones.push({ root: 36, min, file });
    audio.set(file, wav(kickStrike(rate, strength, take)));
  }
}
// One root, two articulations. The wheel, timing and amp stay in the score.
const lead = { attack: 0.001, release: 0.12, zones: [] };
for (const harmonic of [1, 2]) {
  const file = 'string-' + harmonic + '.wav';
  audio.set(file, wav(guitarString({ rate, root: 69, seconds: 2, harmonic, rise: 0.48 })));
  lead.zones.push({ root: 69, file, min: harmonic === 1 ? 0 : 0.85 });
}
map.feedbackLead = lead;
// Keep the player's re-picks separate from the two rhythm guitar gates.
const bass = { attack: 0.001, release: 0.04, zones: [] };
const low = [];
for (const [bar, root] of [28, 26].entries()) {
  for (const take of [1, 2]) {
    const file = 'bass-' + root + '-' + take + '.wav';
    bass.zones.push({ root, file, min: 0 });
    audio.set(file, wav(bassString({ rate, root, seconds: 1, take, mute: 0.12 })));
  }
  for (let i = 0; i < 8; i++) {
    low.push([bar * 384 + i * 48, bar ? 'D1' : 'E1', 45, i % 2 ? 0.86 : 1, { take: 1 + (i % 2) }]);
  }
}
map.pickedBass = bass;
part('bass', 'pickedBass', low, 0.38, 0);
const used = new Set(Object.values(map).flatMap((sample) => sample.zones.map((z) => z.file)));
mkdirSync(folder);
for (const file of used) {
  if (audio.has(file)) writeFileSync(join(folder, file), audio.get(file));
  else copyFileSync(join('bank', file), join(folder, file));
}
for (const [file, data] of [
  ['instruments.json', map],
  ['metal.song.json', song],
])
  writeFileSync(join(folder, file), JSON.stringify(data, null, 2) + '\n');

function wav(mono) {
  const data = Buffer.alloc(44 + mono.length * 2);
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(data.length - 44, 40);
  mono.forEach((value, i) => data.writeInt16LE(Math.round(value * 32767), 44 + i * 2));
  return data;
}
