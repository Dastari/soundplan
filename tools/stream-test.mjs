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
} finally {
  await browser.close();
  server.close();
}
