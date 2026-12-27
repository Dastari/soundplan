// A streamed score must render the same samples as a preloaded one, from a fraction of the decoded audio.
import { studio } from './listen.mjs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const server = await studio(0);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  await page.route('**/nylon-*.opus', (route) =>
    route.fulfill({ path: 'performance/' + new URL(route.request().url()).pathname.slice(1) }),
  );
  const deferred = await page.evaluate(async () => {
    const { Player } = await import('/dist/index.js');
    const layer = {
      name: 'base',
      floor: 1,
      ceiling: 0,
      fadeBeats: 0.25,
      quantize: 'beat',
      clips: [{ step: 0, frames: 96000, file: 'nylon-low-0.opus' }],
    };
    const extra = {
      ...layer,
      name: 'extra',
      floor: 0,
      ceiling: 1,
      clips: [{ ...layer.clips[0], file: 'nylon-low-1.opus', takes: [{ file: 'nylon-low-4.opus' }] }],
    };
    const score = {
      name: 'stream',
      bpm: 120,
      stepsPerBeat: 4,
      beatsPerBar: 4,
      loopBars: 1,
      swing: 0,
      masterGainDb: 0,
      channels: [],
      patterns: {},
      sections: [{ name: 'loop', entry: 0, exit: 1, repeat: true }],
      recording: [layer, extra],
    };
    async function render(defer) {
      const c = new OfflineAudioContext(2, 6 * 48000, 48000);
      const asked = [];
      const player = new Player(c, c.destination, (f) => (asked.push(f), '/' + f));
      await player.load(score, { ahead: 8, deferLayers: defer ? [1] : [] });
      player.play({ at: 0, repeat: true, intensity: 0, offlineSeconds: 6 });
      await player.fill();
      const initial = asked.length;
      const wait = c.suspend(2.25).then(async () => {
        try {
          if (defer) await player.prepareLayer(1);
          player.setIntensity(1);
        } finally {
          await c.resume();
        }
      });
      const [audio] = await Promise.all([c.startRendering(), wait]);
      player.dispose();
      return { audio, initial };
    }
    const eager = await render(false),
      lazy = await render(true);
    let peak = 0,
      error = 0;
    for (const ch of [0, 1]) {
      const a = eager.audio.getChannelData(ch),
        b = lazy.audio.getChannelData(ch);
      for (let i = 0; i < a.length; i++) {
        if (i > 3 * 48000) peak = Math.max(peak, Math.abs(a[i]));
        error = Math.max(error, Math.abs(a[i] - b[i]));
      }
    }
    return { peak, error, eager: eager.initial, lazy: lazy.initial };
  });
  console.log(deferred);
  assert(deferred.peak > 0.001 && deferred.error < 1e-6 && deferred.eager === 3 && deferred.lazy === 1);
  const result = await page.evaluate(async () => {
    const { Player } = await import('/dist/index.js');
    const score = await fetch('/examples/11-scifi-b-pulse.song.json').then((r) => r.json());
    const seconds = 30,
      rate = 48000;
    const render = async (options) => {
      const c = new OfflineAudioContext(2, seconds * rate, rate);
      const player = new Player(c, c.destination, (f) => '/phrases/' + f);
      await player.load(score, options);
      player.play({ at: 0, intensity: 1, offlineSeconds: seconds });
      let peak = player.bytes;
      const waits = [];
      if (options)
        for (let t = 0; t < seconds; t += 1)
          waits.push(
            c.suspend(t).then(async () => {
              await player.fill();
              peak = Math.max(peak, player.bytes);
              return c.resume();
            }),
          );
      const audio = await c.startRendering();
      await Promise.all(waits);
      const missed = player.missed;
      player.dispose();
      return { audio, peak, missed };
    };
    const whole = await render();
    const streamed = await render({ ahead: 4 });
    let difference = 0,
      level = 0;
    for (const ch of [0, 1]) {
      const a = whole.audio.getChannelData(ch),
        b = streamed.audio.getChannelData(ch);
      for (let i = 0; i < a.length; i++) {
        difference = Math.max(difference, Math.abs(a[i] - b[i]));
        level = Math.max(level, Math.abs(a[i]));
      }
    }
    return {
      difference,
      level,
      missed: streamed.missed,
      preloadedMB: whole.peak / 1e6,
      streamedMB: streamed.peak / 1e6,
    };
  });
  console.log(result);
  assert(result.level > 0.05);
  assert(result.difference < 1e-6);
  assert.equal(result.missed, 0);
  assert(result.streamedMB < result.preloadedMB / 2);
  // Two joined clips of a constant signal must stay constant, also when rounding puts a start
  // just after a sample.
  const most = await page.evaluate(async () => {
    const { Player } = await import('/dist/index.js');
    const rate = 48000,
      wav = new DataView(new ArrayBuffer(44 + rate * 4));
    [0x52494646, 0x57415645, 0x666d7420, 0x64617461].forEach((id, i) => wav.setUint32([0, 8, 12, 36][i], id));
    for (const [at, v] of [
      [4, 36 + rate * 4],
      [16, 16],
      [24, rate],
      [28, rate * 4],
      [40, rate * 4],
    ])
      wav.setUint32(at, v, true);
    for (const [at, v] of [
      [20, 1],
      [22, 2],
      [32, 4],
      [34, 16],
    ])
      wav.setUint16(at, v, true);
    for (let i = 0; i < rate * 2; i++) wav.setInt16(44 + i * 2, 8192, true);
    const url = URL.createObjectURL(new Blob([wav.buffer]));
    const clip = { file: 'a', frames: rate / 2, offset: 0.1, join: 0.012 };
    const layer = { name: 'a', floor: 1, quantize: 'bar', fadeBeats: 1 };
    layer.clips = [0, 1].map((step) => ({ ...clip, step }));
    const score = {
      name: 'a',
      bpm: 120,
      swing: 0,
      stepsPerBeat: 1,
      beatsPerBar: 1,
      loopBars: 2,
      masterGainDb: 0,
    };
    Object.assign(score, { channels: [], patterns: {}, recording: [layer] });
    let most = 0;
    for (const part of [0, 1e-7, 0.5]) {
      const c = new OfflineAudioContext(2, rate, rate);
      const player = new Player(c, c.destination, () => url);
      await player.load(score);
      player.play({ at: (4800 + part) / rate, offlineSeconds: 1 });
      const audio = await c.startRendering();
      for (const v of audio.getChannelData(0)) most = Math.max(most, v);
    }
    return most;
  });
  console.log({ joined: most });
  assert(Math.abs(most - 0.25) < 0.001);
} finally {
  await browser.close();
  server.close();
}
