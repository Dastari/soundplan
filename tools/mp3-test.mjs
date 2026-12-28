// The same score as WAV and MP3, with stems, must decode to the same length and line up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mp3 } from './mp3.mjs';
import { gaplessRange } from '../dist/index.js';

const folder = mkdtempSync(join(tmpdir(), 'soundplan-mp3-'));
try {
  const score = join(folder, 'loop.song.json');
  writeFileSync(
    score,
    JSON.stringify({
      ...{ name: 'loop', bpm: 113, swing: 0, stepsPerBeat: 4, beatsPerBar: 4, loopBars: 1, masterGainDb: -6 },
      channels: [
        { patch: 'pluck', sample: 'kick', vol: 0.9, patterns: ['a'] },
        { patch: 'pluck', sample: 'harp', vol: 0.9, patterns: ['b'] },
      ],
      patterns: {
        a: {
          steps: 16,
          notes: [
            [0, 'C3', 1, 0.9],
            [8, 'C3', 1, 0.9],
          ],
        },
        b: {
          steps: 16,
          notes: [
            [0, 'C4', 4, 0.8],
            [6, 'G4', 4, 0.8],
          ],
        },
      },
    }),
  );
  const render = (name, ...flags) =>
    execFileSync(process.execPath, ['tools/render.mjs', score, join(folder, name), ...flags], {
      stdio: 'pipe',
    });
  render('mix.wav', '--stems');
  render('mix.mp3', '--stems', '--bitrate=256');
  const decode = (name) => {
    const bytes = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', join(folder, name), '-f', 'f32le', '-ac', '2', '-'],
      {
        maxBuffer: 1 << 28,
      },
    );
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  };
  for (const part of ['mix', 'mix.0', 'mix.1']) {
    const wav = decode(part + '.wav'),
      small = decode(part + '.mp3');
    assert.equal(small.length, wav.length, part + ' length');
    let error = 0,
      power = 0;
    for (let i = 0; i < wav.length; i++) {
      error += (wav[i] - small[i]) ** 2;
      power += wav[i] ** 2;
    }
    // Two renders differ a little by themselves. A shift of one MP3 delay would be far above this.
    assert.ok(error < power / 10, part + ' must line up: ' + error / power);
    // Browsers that ignore the header are corrected with the same numbers.
    const file = readFileSync(join(folder, part + '.mp3'));
    const range = gaplessRange(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
    assert.equal(range.frames * 2, wav.length, part + ' header');
  }
  for (const [flags, message] of [
    [['no.mp3', '--bitrate=100'], /Invalid --bitrate/],
    [['no.wav', '--bitrate=128'], /applies to an \.mp3/],
  ])
    assert.throws(() => render(...flags), message);
  await assert.rejects(
    mp3(join(folder, 'no.mp3'), 192, 'ffmpeg-is-not-here').then((file) => file.close()),
    /needs ffmpeg with libmp3lame/,
  );
  console.log('MP3 length, alignment, stems and messages passed.');
} finally {
  rmSync(folder, { recursive: true });
}
