import { studio } from './listen.mjs';
import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const server = await studio(0);
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  const data = await page.evaluate(async () => {
    const { Player, protectOutput } = await import('/dist/index.js');
    const rate = 48000,
      seconds = 90;
    const ctx = new OfflineAudioContext(2, rate * seconds, rate);
    const out = await protectOutput(ctx, ctx.destination);
    async function load(name) {
      const score = await fetch('/examples/' + name + '.song.json').then((r) => r.json());
      const p = new Player(ctx, out.input, (f) => '/phrases/' + f);
      await p.load(score);
      return p;
    }
    const station = await load('21-station');
    const travel = await load('22-quantum-v02');
    const destination = await load('16-violin-synth');
    station.play({ at: 0, offlineSeconds: seconds });
    const charge = station.transitionTo(travel, {
      at: 11.9,
      quantize: 'bar',
      overlap: 16.8,
      repeat: true,
      offlineSeconds: seconds,
    });
    const arrival = travel.transitionTo(destination, {
      at: 67.09,
      quantize: 'beat',
      overlap: 6,
      offlineSeconds: seconds,
    });
    destination.tap(0).gain.setValueAtTime(1, 86);
    destination.tap(0).gain.linearRampToValueAtTime(0, 89.99);
    const buffer = await ctx.startRendering();
    const bytes = station.bytes + travel.bytes + destination.bytes;
    const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
    const stats = [];
    for (const t of [charge, charge + 16.8, arrival, arrival + 6]) {
      const mid = Math.round(t * rate) + 72;
      const power = (start) => {
        let sum = 0;
        for (const ch of channels) for (let i = start; i < start + 9600; i++) sum += ch[i] * ch[i];
        return 10 * Math.log10(sum / 19200);
      };
      let jump = 0;
      for (const ch of channels)
        for (let i = mid - 96; i < mid + 96; i++) jump = Math.max(jump, Math.abs(ch[i] - ch[i - 1]));
      stats.push([t, power(mid - 9600), power(mid), jump]);
    }
    window.rendered = channels;
    station.dispose();
    travel.dispose();
    destination.dispose();
    return { charge, arrival, bytes, stats, frames: buffer.length };
  });
  console.log(data);
  assert.ok(Math.abs(data.charge - 12) < 1e-6 && Math.abs(data.arrival - 67.2) < 1e-6);
  for (const [, before, after, jump] of data.stats)
    assert.ok(Math.min(before, after) > -60 && jump < 0.36 && Math.abs(before - after) < 10);
  const fade = await page.evaluate(async () => {
    const { Player } = await import('/dist/index.js');
    const ctx = new OfflineAudioContext(2, 48000 * 14, 48000);
    const score = await fetch('/examples/21-station.song.json').then((r) => r.json());
    score.sections = [{ name: 'loop', entry: 0, exit: score.loopBars, repeat: true }];
    score.recording[0].ceiling = 0;
    score.recording[0].clips = score.recording[0].clips.slice(0, 3);
    const p = new Player(ctx, ctx.destination, (f) => '/phrases/' + f);
    await p.load(score);
    p.play({ at: 0, intensity: 0, repeat: true, offlineSeconds: 14 });
    const attached = await p.addLayer({ ...score.recording[0], floor: 0, ceiling: 1, gain: 0 });
    p.setIntensity(1, 2);
    p.setIntensity(0, 7);
    const buf = await ctx.startRendering();
    const rms = (t) =>
      Math.sqrt(
        buf
          .getChannelData(0)
          .slice(t * 48000, (t + 1) * 48000)
          .reduce((s, x) => s + x * x, 0) / 48000,
      );
    p.dispose();
    return { attached, before: rms(1), during: rms(5), after: rms(11) };
  });
  assert.ok(
    fade.attached && fade.before > 0.0001 && fade.during < 1e-6 && fade.after > 0.0001,
    JSON.stringify(fade),
  );
  if (process.argv[2]) {
    const wav = Buffer.alloc(44 + data.frames * 6);
    wav.write('RIFF', 0);
    wav.write('WAVEfmt ', 8);
    wav.write('data', 36);
    for (const [i, n] of [
      [4, wav.length - 8],
      [16, 16],
      [24, 48000],
      [28, 288000],
      [40, wav.length - 44],
    ])
      wav.writeUInt32LE(n, i);
    for (const [i, n] of [
      [20, 1],
      [22, 2],
      [32, 6],
      [34, 24],
    ])
      wav.writeUInt16LE(n, i);
    for (let start = 0; start < data.frames; start += 65536) {
      const text = await page.evaluate((start) => {
        const data = window.rendered;
        const bytes = new Uint8Array(Math.min(65536, data[0].length - start) * 6);
        for (let i = 0, j = 0; i < bytes.length / 6; i++)
          for (const ch of data) {
            const v = Math.round(Math.min(1, Math.max(-1, ch[start + i])) * 8388607);
            bytes[j++] = v;
            bytes[j++] = v >> 8;
            bytes[j++] = v >> 16;
          }
        let s = '';
        for (let i = 0; i < bytes.length; i += 16384)
          s += String.fromCharCode(...bytes.subarray(i, i + 16384));
        return btoa(s);
      }, start);
      Buffer.from(text, 'base64').copy(wav, 44 + start * 6);
    }
    await writeFile(process.argv[2], wav, { flag: 'wx' });
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
