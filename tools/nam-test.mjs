// Standalone integration tests. A tiny synthetic WaveNet implements
// tanh(x[t] - 0.25 * x[t - 1]); the second channel always has a separate history.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { studio } from './listen.mjs';
import { chromium } from 'playwright';
import { NamProcessor, NAM_MAX_BYTES, NAM_BLOCK_FRAMES } from 'soundplan/nam';

const wasmPath = new URL(import.meta.resolve('soundplan/soundplan_dsp.wasm'));
const wasm = readFileSync(wasmPath);
const module = new WebAssembly.Module(wasm);
const model = {
  version: '0.5.4',
  sample_rate: 48000,
  architecture: 'WaveNet',
  config: {
    layers: [
      {
        input_size: 1,
        condition_size: 1,
        head_size: 1,
        channels: 1,
        kernel_size: 2,
        dilations: [1],
        activation: 'Tanh',
        gated: false,
        head_bias: true,
      },
    ],
    head_scale: 1,
  },
  weights: [1, -0.25, 1, 0, 0, 0, 0, 1, 0, 1],
};
const bytes = Buffer.from(JSON.stringify(model));
const make = () => new NamProcessor(module, bytes, 48000);

test('bundlers can resolve the worklet and third-party notice', () => {
  const asset = (name) => readFileSync(new URL(import.meta.resolve(name)), 'utf8');
  assert.match(asset('soundplan/nam-worklet.js'), /registerProcessor/);
  assert.match(asset('soundplan/dsp/NOTICE'), /nam-rs/);
});

test('WASM matches the nonlinear recurrence across split blocks and reset', () => {
  const left = make(),
    right = make();
  const dry = Float32Array.from({ length: NAM_BLOCK_FRAMES }, (_, i) => 0.4 * Math.sin(i / 9));
  dry[0] = -0.25;
  const out = new Float32Array(dry.length);
  left.process(dry.subarray(0, 127), out.subarray(0, 127));
  right.process(dry.subarray(0, 9), new Float32Array(9));
  left.process(dry.subarray(127), out.subarray(127));
  for (const [i, x] of out.entries()) assert.ok(Math.abs(x - Math.tanh(dry[i] - 0.25 * (dry[i - 1] ?? 0))) < 1e-5);
  right.reset();
  right.process(dry);
  assert.deepEqual(dry, out);
});

test('refuses invalid rates, oversized models, truncated weights and bad blocks', () => {
  for (const rate of [44100, 48000.5, NaN, 2 ** 32 + 48000])
    assert.throws(() => new NamProcessor(module, bytes, rate), /sample rates/);
  assert.throws(() => new NamProcessor(module, new Uint8Array(NAM_MAX_BYTES + 1), 48000), /file size/);
  assert.throws(
    () => new NamProcessor(module, Buffer.from(JSON.stringify({ ...model, weights: [1] })), 48000),
    /weights/,
  );
  const amp = make();
  assert.throws(() => amp.process(new Float32Array(0)), /block/);
  assert.throws(() => amp.process(new Float32Array(NAM_BLOCK_FRAMES + 1)), /block/);
  assert.throws(() => amp.process(Float32Array.of(0), new Float32Array(2)), /block/);
  assert.throws(() => amp.process(Float32Array.of(Infinity)), /non-finite/);
});

test(
  'AudioWorklet processes independent channels and preserves history across a quantum',
  { timeout: 30000 },
  async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    // Chromium loads worklet ES modules outside the page's route interceptor.
    const server = await studio(0, wasmPath);
    t.after(() => server.close());
    await page.goto('http://127.0.0.1:' + server.address().port + '/songs');
    const result = await page.evaluate(async (model) => {
      const { createNamNode } = await import('/dist/nam.js');
      const module = await WebAssembly.compile(await (await fetch('/samples.bin')).arrayBuffer());
      const bytes = new TextEncoder().encode(JSON.stringify(model));
      const ctx = new OfflineAudioContext(2, 384, 48000);
      let rejected = false;
      try {
        await createNamNode(ctx, module, bytes.subarray(0, 12));
      } catch (e) {
        rejected = String(e).includes('malformed');
      }
      const { node, dispose } = await createNamNode(ctx, module, bytes, { channels: 2 });
      const input = ctx.createBufferSource();
      input.buffer = ctx.createBuffer(2, 256, ctx.sampleRate);
      input.buffer.getChannelData(0)[127] = 0.5;
      input.buffer.getChannelData(1)[255] = -0.25;
      input.connect(node).connect(ctx.destination);
      input.start();
      const audio = await ctx.startRendering();
      dispose();
      return { rejected, data: [...audio.getChannelData(0), ...audio.getChannelData(1)] };
    }, model);
    assert.equal(result.rejected, true);
    const expected = new Map([
      [127, 0.5],
      [128, -0.125],
      [384 + 255, -0.25],
      [384 + 256, 0.0625],
    ]);
    for (const [i, v] of result.data.entries())
      assert.ok(Math.abs(v - Math.tanh(expected.get(i) ?? 0)) < 1e-5, 'frame ' + i);
  },
);

test('WAV and gapless MP3 preserve rate, length, channels and the processed impulse', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'soundplan-nam-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (name) => join(dir, name);
  writeFileSync(path('test.nam'), bytes);
  const frames = 10243;
  const dry = new Float32Array(2 * frames);
  dry[511 * 2] = 0.5;
  dry[4101 * 2 + 1] = -0.5;
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0', path('dry.wav')],
    { input: Buffer.from(dry.buffer), timeout: 10000 },
  );
  for (const [from, to] of [
    ['dry.wav', 'wet.wav'],
    ['dry.wav', 'wet.mp3'],
    ['wet.mp3', 'again.wav'],
  ]) {
    const stats = JSON.parse(
      execFileSync(process.execPath, ['tools/nam-render.mjs', path('test.nam'), path(from), path(to)]),
    );
    assert.equal(stats.frames, frames);
    assert.equal(stats.channels, 2);
    assert.equal(stats.rate, 48000);
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', path(to), '-f', 'f32le', 'pipe:1']);
    const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
    assert.equal(pcm.length, frames * 2);
    assert.ok(pcm[511 * 2] > 0.2 && pcm[4101 * 2 + 1] < -0.2);
    if (to === 'wet.wav') {
      assert.ok(Math.abs(pcm[511 * 2] - Math.tanh(0.5)) < 1e-5);
      assert.ok(Math.abs(pcm[512 * 2] - Math.tanh(-0.125)) < 1e-5);
    }
  }
});
