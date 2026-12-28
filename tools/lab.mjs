// A browser page with the built library, for measurements on real Web Audio.
import { chromium, firefox, webkit } from 'playwright';

/** Runs `test` in a page. It gets the library, the inserts and the helpers below. */
export async function lab(test, data) {
  const name = process.env.BROWSER ?? 'chromium';
  const browser = await { chromium, firefox, webkit }[name].launch({
    args: name === 'chromium' ? ['--autoplay-policy=no-user-gesture-required'] : [],
  });
  try {
    const page = await browser.newPage();
    page.on('console', (message) => console.log(message.text()));
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ body: '<!doctype html>', contentType: 'text/html' });
      if (/^\/dist\/[a-z-]+\.js$/.test(path))
        return route.fulfill({ path: path.slice(1), contentType: 'text/javascript' });
      return route.abort();
    });
    await page.goto('http://127.0.0.1/');
    await page.evaluate(helpers);
    return await page.evaluate('(' + test + ')(' + JSON.stringify(data ?? null) + ')');
  } finally {
    await browser.close();
  }
}

async function helpers() {
  const rate = 48000;
  const S = await import('/dist/index.js');
  const { inserts } = await import('/dist/inserts.js');
  const signal = (seconds, f) =>
    Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => f(i / rate, i));
  /** A mono or stereo file with 32-bit samples. */
  const wav = (...channels) => {
    const n = channels.length,
      frames = channels[0].length;
    const view = new DataView(new ArrayBuffer(44 + frames * n * 4));
    const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    text(8, 'WAVEfmt ');
    text(36, 'data');
    for (const [at, v] of [
      [4, 36 + frames * n * 4],
      [16, 16],
      [24, rate],
      [28, rate * n * 4],
      [40, frames * n * 4],
    ])
      view.setUint32(at, v, true);
    for (const [at, v] of [
      [20, 3],
      [22, n],
      [32, n * 4],
      [34, 32],
    ])
      view.setUint16(at, v, true);
    for (let i = 0; i < frames; i++)
      channels.forEach((c, k) => view.setFloat32(44 + (i * n + k) * 4, c[i], true));
    return view.buffer;
  };
  /** A picked string: a burst of noise in a delay line that loses highs on every turn. */
  const pluck = (hz, seconds, level = 0.35, loss = 0.998) => {
    const n = Math.round(rate / hz),
      line = new Float32Array(n);
    let seed = 7;
    for (let i = 0; i < n; i++) line[i] = (seed = (seed * 16807) % 2147483647) / 1073741823 - 1;
    for (let i = n - 1; i > 0; i--) line[i] = 0.6 * line[i] + 0.4 * line[i - 1];
    const mean = line.reduce((a, v) => a + v, 0) / n;
    return signal(seconds, (_, i) => {
      const v = line[i % n];
      line[i % n] = loss * 0.5 * (v + line[(i + 1) % n]);
      return level * (v - mean);
    });
  };
  const db = (x, from = 0, to = x.length / rate) => {
    let sum = 0;
    const a = Math.round(from * rate),
      b = Math.min(x.length, Math.round(to * rate));
    for (let i = a; i < b; i++) sum += x[i] * x[i];
    return 10 * Math.log10(sum / (b - a) + 1e-20);
  };
  const minus = (a, b) => a.map((v, i) => v - b[i]);
  const peak = (x, from = 0, to = x.length / rate) =>
    x.slice(Math.round(from * rate), Math.round(to * rate)).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  /** Largest step between neighbouring samples. A click stands out here. */
  const step = (x, from = 0, to = x.length / rate) => {
    let most = 0;
    for (let i = Math.round(from * rate) + 1; i < Math.min(x.length, Math.round(to * rate)); i++)
      most = Math.max(most, Math.abs(x[i] - x[i - 1]));
    return most;
  };
  const check = (ok, what, ...values) => {
    if (!ok)
      throw Error(what + ' ' + values.map((v) => (typeof v === 'number' ? v.toFixed(4) : v)).join(' '));
  };
  /** Any graph, offline. */
  const graph = async (seconds, build, channels = 2) => {
    const c = new OfflineAudioContext(channels, Math.round(seconds * rate), rate);
    await build(c);
    const out = await c.startRendering();
    return Array.from({ length: channels }, (_, i) => out.getChannelData(i));
  };
  const chain = (source, list, move) =>
    graph(
      source.length / rate,
      (c) => {
        const src = c.createBufferSource();
        src.buffer = c.createBuffer(1, source.length, rate);
        src.buffer.copyToChannel(source, 0);
        const params = new Map();
        inserts(c, src, list, params, new Set()).connect(c.destination);
        move?.(params, c);
        src.start();
      },
      1,
    ).then(([x]) => x);
  /** A score of sampled channels at 60 BPM and four steps a beat, so a step is a quarter of a second. */
  const score = (channels, patterns, more = {}) => ({
    ...{
      name: 'lab',
      bpm: 60,
      swing: 0,
      stepsPerBeat: 4,
      beatsPerBar: 4,
      loopBars: 1,
      masterGainDb: 0,
      humanize: 0,
    },
    channels: channels.map((c) => ({
      patch: 'wavetable',
      vol: 1,
      sends: { reverb: 0, chorus: 0, delay: 0 },
      ...c,
    })),
    patterns: Object.fromEntries(Object.entries(patterns).map(([k, notes]) => [k, { steps: 16, notes }])),
    ...more,
  });
  /** Play a score through a deck, offline or on the live clock, from any step. */
  const play = async (
    source,
    map,
    files,
    { live = false, from = 0, seconds = 4, loop = false, stretch, during } = {},
  ) => {
    const frames = Math.round(seconds * rate);
    const c = live ? new AudioContext({ sampleRate: rate }) : new OfflineAudioContext(2, frames, rate);
    const bank = new S.SampleBank(map, undefined, async (f) => files[f].slice(0));
    const song = S.compileSong(source);
    await bank.prepare(c, song);
    const end = c.createGain();
    end.connect(c.destination);
    const mixer = new S.MusicMixer(c, end, bank, c.createBuffer(2, 128, rate), 'flat');
    const deck = mixer.createDeck(song);
    const data = [new Float32Array(frames), new Float32Array(frames)];
    let begin = 0,
      done;
    if (live) {
      await c.resume();
      const code = `registerProcessor('capture',class extends AudioWorkletProcessor{
        process([input]){if(input.length)this.port.postMessage([currentFrame,input]);return true;}})`;
      await c.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      const tap = new AudioWorkletNode(c, 'capture', { channelCount: 2, channelCountMode: 'explicit' });
      end.disconnect();
      end.connect(tap).connect(c.destination);
      begin = Math.ceil((c.currentTime * rate) / 128 + 60) * 128;
      done = new Promise((resolve) => {
        tap.port.onmessage = ({ data: [frame, input] }) => {
          const at = frame - begin;
          if (at >= 0 && at < frames) input.forEach((x, i) => data[i].set(x.subarray(0, frames - at), at));
          if (at >= frames) resolve();
        };
      });
    }
    const at = begin / rate;
    deck.fadeTo(1, 0.0001, at, 1);
    const sequencer = new S.Sequencer({
      currentTime: () => c.currentTime,
      automate(at, step) {
        if (!stretch) return deck.automate(at, step);
        const start = song.secondsAt(step);
        for (let t = 0; t < seconds; t += stretch) deck.automate(at + t, song.stepAt(start + t), stretch);
      },
      playVoice: (v) => deck.playVoice(v),
      setIntensity: (...a) => deck.setIntensity(...a),
      setInterval: (f, ms) => (live ? setInterval(f, ms) : null),
      clearInterval: (id) => clearInterval(id),
    });
    sequencer.start(song, { at, fromStep: from, loop });
    sequencer.tick(at + seconds + 0.2);
    await during?.({ deck, context: c, at, bank, song });
    if (live) await done;
    const out = live ? null : await c.startRendering();
    const result = live ? data : [out.getChannelData(0), out.getChannelData(1)];
    sequencer.stop();
    deck.dispose();
    mixer.dispose();
    if (live) await c.close();
    return Object.assign(result, { bank });
  };
  Object.assign(globalThis, {
    S,
    inserts,
    rate,
    signal,
    wav,
    pluck,
    db,
    minus,
    peak,
    step,
    check,
    graph,
    chain,
    score,
    play,
  });
}
