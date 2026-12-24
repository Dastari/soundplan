import { studio } from './listen.mjs';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';

const server = await studio(0);
let browser;
try {
  browser = await { chromium, firefox, webkit }[process.env.BROWSER ?? 'chromium'].launch();
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  const results = await page.evaluate(async () => {
    const { Player, compileSong, boundary } = await import('/dist/index.js');
    const score = await fetch('/examples/11-scifi-b-pulse.song.json').then((r) => r.json());
    const song = compileSong(score);
    const rate = 48000,
      results = [];
    // Reduce decode work by using the same 12 seconds of the actual layered score.
    for (const layer of score.recording) layer.clips = layer.clips.filter((c) => c.step < 96 * 4 * 9);
    const base = new OfflineAudioContext(2, 14 * rate, rate);
    const reference = new Player(base, base.destination, (f) => '/phrases/' + f);
    await reference.load(score);
    reference.play({ at: 0, intensity: 0, offlineSeconds: 14 });
    const calm = await base.startRendering();
    const leftBase = calm.getChannelData(0),
      rightBase = calm.getChannelData(1);
    reference.dispose();
    for (const t of [0.19, 0.48, 0.96, 1.52, 1.64, 1.68, 2.25, 2.96, 3.29, 3.4]) {
      const length = 14;
      const c = new OfflineAudioContext(3, rate * length, rate);
      // Monitor both channels plus an isolated post-fade drum feed.
      const output = c.createChannelMerger(3),
        mix = c.createChannelSplitter(2);
      mix.connect(output, 0, 0);
      mix.connect(output, 1, 1);
      output.connect(c.destination);
      const player = new Player(c, mix, (f) => '/phrases/' + f);
      await player.load(score);
      player.play({ at: 0, intensity: 0, offlineSeconds: length });
      player.tap(3).connect(output, 0, 2);
      const trigger = t + 5;
      let drift = typeof c.suspend === 'function' ? 0 : null;
      const events = [
        [t, 'combat'],
        [trigger, 'calm'],
      ];
      const pending = events.map(([when, state]) => {
        // Firefox has no offline suspend. Exercise the scheduled API there.
        if (typeof c.suspend !== 'function') {
          player.setState(state, when);
          return Promise.resolve();
        }
        return c.suspend(when).then(() => {
          player.setState(state);
          drift = Math.max(drift, Math.abs(player.position - c.currentTime));
          return c.resume();
        });
      });
      const audio = await c.startRendering();
      await Promise.all(pending);
      player.dispose();
      const drums = audio.getChannelData(2);
      const from = drums.findIndex((v) => Math.abs(v) > 1e-6) / rate;
      const until = drums.findLastIndex((v) => Math.abs(v) > 1e-6) / rate;
      let quiet = 1,
        step = 0,
        monoChange = 0,
        excess = 0,
        change = 0,
        grid = 0,
        wait = 0;
      const samples = audio.getChannelData(0),
        right = audio.getChannelData(1);
      const power = (j) => (samples[j] ** 2 + right[j] ** 2) / 2;
      for (const [when] of events) {
        for (const rule of ['beat', 'bar', 'phrase']) {
          const at = boundary(song, when, rule),
            sample = Math.round(rate * at);
          const multiple = rule === 'beat' ? 1 : rule === 'bar' ? 4 : 8;
          const index = (at * score.bpm) / (60 * multiple);
          grid = Math.max(grid, Math.abs(index - Math.round(index)));
          wait = Math.max(wait, at - when);
          for (let j = sample - 96; j <= sample + 96; j++)
            step = Math.max(step, Math.abs(samples[j] - samples[j - 1]), Math.abs(right[j] - right[j - 1]));
          function rms(start, mono = false, baseline = false) {
            let energy = 0;
            for (let j = start; j < start + 9600; j++)
              energy += baseline
                ? ((leftBase[j] + rightBase[j]) / 2) ** 2
                : mono
                  ? ((samples[j] + right[j]) / 2) ** 2
                  : power(j);
            return 10 * Math.log10(energy / 9600);
          }
          const difference = Math.abs(rms(sample - 9600, true) - rms(sample, true));
          const natural = Math.abs(rms(sample - 9600, true, true) - rms(sample, true, true));
          monoChange = Math.max(monoChange, difference);
          excess = Math.max(excess, difference - natural);
          change = Math.max(change, Math.abs(rms(sample - 9600) - rms(sample)));
        }
      }
      for (let i = rate * 0.1; i < samples.length - 960; i += 960) {
        let sum = 0;
        for (let j = i; j < i + 960; j++) sum += power(j);
        quiet = Math.min(quiet, Math.sqrt(sum / 960));
      }
      const attackError = from - boundary(song, t, 'bar');
      const releaseError = until - boundary(song, trigger, 'bar') - (3 * 60) / score.bpm;
      results.push({
        t,
        monoChange,
        excess,
        attackError,
        releaseError,
        quietDb: 20 * Math.log10(quiet),
        maxDelta: step,
        maxChangeDb: change,
        drift,
        grid,
        wait,
      });
    }
    return results;
  });
  console.table(results);
  for (const r of results) {
    assert.ok(
      Math.abs(r.attackError) < 0.01 && Math.abs(r.releaseError) < 0.01,
      'drum layer outside its bar or release envelope',
    );
    assert.ok(r.quietDb > -60, 'gap over 20 ms');
    assert.ok(r.maxDelta < 0.36, 'unexpected adjacent sample step near a transition');
    assert.ok(r.maxChangeDb < 10 && r.excess < 10, 'large 200 ms RMS change');
    assert.ok(r.grid < 1e-8 && (r.drift === null || r.drift < 1 / 48000), 'transport drift');
    assert.ok(r.wait <= (8 * 60) / 144, 'more than two bars to react');
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
