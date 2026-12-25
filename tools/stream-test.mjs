// A streamed score must render the same samples as a preloaded one, from a fraction of the decoded audio.
import { studio } from './listen.mjs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const server = await studio(0);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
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
