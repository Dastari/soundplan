// Offline difference test using a bundled key-off sample as a timing probe.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ body: '<!doctype html>', contentType: 'text/html' });
    if (/^\/dist\/[a-z-]+\.js$/.test(path))
      return route.fulfill({ path: path.slice(1), contentType: 'text/javascript' });
    if (path === '/probe')
      return route.fulfill({
        path: 'bank/' + JSON.parse(readFileSync('bank/instruments.json')).keyOff.zones[0].file,
      });
    return route.abort();
  });
  await page.goto('http://127.0.0.1/');
  await page.evaluate(
    async (score) => {
      const { SampleBank, compileSong } = await import('/dist/index.js');
      const song = compileSong(score);
      const first = song.notes.find((n) => n.durationSeconds > 1);
      const note = { ...first, velocity: 0.7, take: 2, holdSeconds: 0.125 };
      const channel = { ...song.channels[first.channel], sample: 'finger' };
      const data = await (await fetch('/probe')).arrayBuffer();
      async function render(enabled, stopped = false, joined = false) {
        const c = new OfflineAudioContext(2, 48000, 48000);
        const base = { root: note.midi, min: 0, file: 'main' };
        const bank = new SampleBank(
          {
            finger: {
              attack: 0,
              release: 0.1,
              zones: [{ ...base, releaseSample: enabled ? { instrument: 'lift', gain: 0.04 } : undefined }],
            },
            lift: {
              attack: 0,
              release: 0,
              zones: [base, { ...base, min: 0.6, file: 'other' }, { ...base, min: 0.6, file: 'lift' }],
            },
          },
          (f) => f,
          async () => data.slice(0),
        );
        const n = { ...note, channel: 0, joinedToNext: joined };
        const test = { ...song, channels: [channel], notes: [n] };
        await bank.prepare(c, test);
        bank.retain([test]);
        if (bank.ready('lift') !== (enabled && !joined) || bank.ready('other'))
          throw Error('wrong release take');
        const sources = new Set();
        bank.play(
          c,
          { note: n, channel, start: 0, duration: 0.5, velocity: 0.7, resumed: false },
          c.destination,
          sources,
        );
        if (stopped) for (const s of sources) s.stop(0.4);
        const out = (await c.startRendering()).getChannelData(0);
        bank.retain([]);
        if (bank.ready('lift')) throw Error('leaked contact');
        return out;
      }
      const dry = await render(false),
        wet = await render(true),
        stopped = await render(true, true),
        joined = await render(true, false, true);
      const probe = (await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(data)).getChannelData(0);
      let peak = 0;
      for (let i = 0; i < wet.length; i++) {
        const difference = wet[i] - dry[i];
        peak = Math.max(peak, Math.abs(difference));
        if (
          Math.abs(difference - (probe[i - 30000] ?? 0) * 0.028) > 1e-6 ||
          joined[i] !== dry[i] ||
          (i >= 30000 && stopped[i] !== 0)
        )
          throw Error('Unexpected release at frame ' + i);
      }
      if (peak < 1e-6) throw Error('Silent release');
    },
    JSON.parse(readFileSync('examples/18-classical-guitar.song.json')),
  );
} finally {
  await browser.close();
}
