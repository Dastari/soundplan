import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import { SampleBank, compileSong } from '../dist/index.js';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const validate = new Ajv({ allErrors: true, strictTuples: false }).compile(read('song.schema.json'));
const args = process.argv.slice(2);
const root = args.find((a) => a.startsWith('--bank='))?.slice(7) ?? 'bank';
const filesToCheck = args.filter((a) => !a.startsWith('--bank='));
if (!filesToCheck.length) throw Error('Usage: npm run validate -- [--bank=bank] score.song.json ...');
const bank = new SampleBank(read(root + '/instruments.json'));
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
    const distant = song.notes.filter((n) => {
      const sample = song.channels[n.channel].sample;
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
