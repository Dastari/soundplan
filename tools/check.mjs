import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import { SampleBank, compileSong, durationWarnings } from '../dist/index.js';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const validate = new Ajv({ allErrors: true, strictTuples: false }).compile(read('song.schema.json'));
const args = process.argv.slice(2);
const root = args.find((a) => a.startsWith('--bank='))?.slice(7) ?? 'bank';
const filesToCheck = args.filter((a) => a !== '--check-duration' && !a.startsWith('--bank='));
if (!filesToCheck.length)
  throw Error('Usage: npm run validate -- [--bank=bank] [--check-duration] score.song.json ...');
const bank = new SampleBank(read(root + '/instruments.json'));
// Decode through EOF so Opus pre-skip and encoder padding do not count as sustain.
const lengths = new Map();
function seconds(file) {
  if (!lengths.has(file)) {
    const output = execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-i',
        resolve(root, file),
        '-map',
        '0:a:0',
        '-af',
        'asetpts=N/SR/TB',
        '-progress',
        'pipe:1',
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8' },
    );
    const end = [...output.matchAll(/^out_time_us=(\d+)$/gm)].at(-1);
    if (!end) throw Error('No decoded audio in ' + file);
    lengths.set(file, Number(end[1]) / 1e6);
  }
  return lengths.get(file);
}
for (const file of filesToCheck) {
  try {
    const score = read(file);
    if (!validate(score))
      throw Error(
        validate.errors
          .slice(0, 12)
          .map((e) => e.instancePath + ' ' + e.message + ' ' + JSON.stringify(e.params))
          .join('\n'),
      );
    const conditions = score.channels.flatMap((c) => c.patterns.map((ref) => ref.when).filter(Boolean));
    const song = compileSong(score, { conditions });
    for (const [i, ch] of score.channels.entries()) {
      if (ch.sample) bank.zone(ch.sample, 60, 0.8);
      if (ch.bus && !Object.hasOwn(score.buses ?? {}, ch.bus))
        throw Error('channels[' + i + '] unknown bus ' + ch.bus);
    }
    const files = bank.files(song);
    if (args.includes('--check-duration'))
      for (const w of durationWarnings(song, bank.map, seconds))
        console.warn(
          file,
          'channel',
          w.channel,
          'step',
          w.step,
          'take',
          w.take,
          w.file,
          'required',
          w.required.toFixed(3),
          's (gate',
          w.gate.toFixed(3),
          '+ pedal',
          w.hold.toFixed(3),
          's), available',
          w.available.toFixed(3),
          's, shortfall',
          w.shortfall.toFixed(3),
          's',
        );
    const distant = song.notes.filter((n) => {
      const sample = n.effects?.sample ?? song.channels[n.channel].sample;
      return sample && Math.abs(bank.zone(sample, n.midi, n.velocity, n.take).root - n.midi) > 4;
    });
    if (distant.length)
      console.warn(
        file,
        distant.length,
        'notes shifted over four semitones, first at channel',
        distant[0].channel,
        'step',
        distant[0].step,
      );
    console.log(file, song.lengthSeconds.toFixed(2) + 's', song.notes.length, 'notes', files.size, 'samples');
  } catch (error) {
    console.error(file, error.message);
    process.exitCode = 1;
  }
}
