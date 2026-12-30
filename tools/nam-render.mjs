// Run the same WASM audio kernel offline. Keep the source channel count and
// sample rate, including gapless trimming by ffmpeg for local MP3 files.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { endianness } from 'node:os';
import { extname, resolve } from 'node:path';
import { NamProcessor, NAM_BLOCK_FRAMES, NAM_MAX_BYTES } from '../dist/nam.js';

const [modelPath, input, output, trim = '0'] = process.argv.slice(2);
if (!modelPath || !input || !output || !/\.(?:wav|mp3)$/i.test(input) || !/\.(?:wav|mp3)$/i.test(output)) {
  throw Error('Usage: npm run render:nam -- amp.nam dry.wav wet.mp3 [output-dB]');
}
if (!Number.isFinite(+trim) || +trim < -90 || +trim > 36)
  throw Error('Output trim must be between −90 and +36 dB');
if (endianness() !== 'LE') throw Error('This ffmpeg adapter expects little-endian PCM');
if (statSync(modelPath).size > NAM_MAX_BYTES) throw Error('NAM file too large');
const wasm = new WebAssembly.Module(readFileSync(new URL('../dist/soundplan_dsp.wasm', import.meta.url)));
const model = readFileSync(modelPath);
const file = ['-v', 'error', '-f', extname(input).slice(1).toLowerCase(), '-i', resolve(input)];
const meta = JSON.parse(
  execFileSync('ffprobe', [
    ...file,
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=channels,sample_rate',
    '-of',
    'json',
  ]),
);
const { channels, sample_rate } = meta.streams[0];
if (channels !== 1 && channels !== 2) throw Error('Use a mono or stereo dry take');
const rate = Number(sample_rate);
const amps = Array.from({ length: channels }, () => new NamProcessor(wasm, model, rate));
const bytes = execFileSync('ffmpeg', [...file, '-map', '0:a:0', '-f', 'f32le', 'pipe:1'], {
  maxBuffer: 256 << 20,
});
const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const frames = pcm.length / channels;
const block = new Float32Array(NAM_BLOCK_FRAMES);
const gain = 10 ** (+trim / 20);
let peak = 0;
for (const [c, amp] of amps.entries()) {
  for (let start = 0; start < frames; start += block.length) {
    const n = Math.min(frames - start, block.length);
    for (let i = 0; i < n; i++) block[i] = pcm[(start + i) * channels + c];
    amp.process(n === block.length ? block : block.subarray(0, n));
    for (let i = 0; i < n; i++) {
      const value = block[i] * gain;
      peak = Math.max(peak, Math.abs(value));
      pcm[(start + i) * channels + c] = value;
    }
  }
}
if (peak >= 1) throw Error('Peak at or above full scale. Reduce output trim and retry.');
const codec = /\.mp3$/i.test(output) ? ['libmp3lame', '-b:a', '256k'] : ['pcm_s24le'];
execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-n',
    '-f',
    'f32le',
    '-ar',
    String(rate),
    '-ac',
    String(channels),
    '-i',
    'pipe:0',
    '-c:a',
    ...codec,
    resolve(output),
  ],
  { input: bytes },
);
console.log(JSON.stringify({ frames, channels, rate, peak }));
