// Instrument calibration using a small loop in a bundled recording.
// No generated oscillator signal is used as the audio input.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  const file = JSON.parse(readFileSync('bank/instruments.json')).riff.zones.find((z) => z.root >= 70).file;
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ body: '<!doctype html>', contentType: 'text/html' });
    if (path === '/probe') return route.fulfill({ path: 'bank/' + file });
    if (/^\/dist\/[a-z-]+\.js$/.test(path))
      return route.fulfill({ path: path.slice(1), contentType: 'text/javascript' });
    return route.abort();
  });
  await page.goto('http://127.0.0.1/');
  await page.evaluate(async () => {
    const { inserts } = await import('/dist/inserts.js');
    // An impulse gives the room's direct path and first reflection to the sample.
    const impulse = new OfflineAudioContext(2, 4800, 48000);
    const hit = impulse.createBufferSource();
    hit.buffer = impulse.createBuffer(1, 4800, 48000);
    hit.buffer.getChannelData(0)[0] = 1;
    inserts(impulse, hit, [{ type: 'room', size: 1, mix: 0.2 }], new Map(), new Set()).connect(
      impulse.destination,
    );
    hit.start();
    const taps = (await impulse.startRendering()).getChannelData(0);
    if (
      taps[0] !== 1 ||
      taps.slice(1, 431).some((v) => Math.abs(v) > 1e-6) ||
      Math.max(...taps.slice(431, 455)) < 0.001
    )
      throw Error('Room timing or dry gain changed');
    const params = new Map();
    const cabinet = new OfflineAudioContext(2, 4800, 48000);
    const feed = cabinet.createGain();
    inserts(
      cabinet,
      feed,
      [
        { type: 'cabinet', cutoff: 4200, presence: -3 },
        { type: 'compressor', threshold: -22, ratio: 1.5, attack: 0.02, release: 0.15, knee: 8 },
      ],
      params,
      new Set(),
    );
    if (
      params.get('0.presence').value !== -3 ||
      params.get('0.cutoff').value !== 4200 ||
      Math.abs(params.get('1.attack').value - 0.02) > 1e-6 ||
      params.get('1.knee').value !== 8
    )
      throw Error('Cabinet or compressor parameter mismatch');
    // Check the actual left and right samples, including a mono input.
    const raw = await (await fetch('/probe')).arrayBuffer();
    // Compare the flat master sample for sample against an unprocessed take.
    const { MusicMixer } = await import('/dist/index.js');
    const flat = new OfflineAudioContext(2, 4800, 48000);
    const mixer = new MusicMixer(flat, flat.destination, undefined, undefined, 'flat');
    const source = flat.createBufferSource();
    source.buffer = await flat.decodeAudioData(raw.slice(0));
    source.connect(mixer.inputs.dry);
    source.start(0, 0.25);
    const actual = await flat.startRendering();
    for (let ch = 0; ch < 2; ch++) {
      const reference = source.buffer
        .getChannelData(ch % source.buffer.numberOfChannels)
        .subarray(12000, 16800);
      if (
        reference.length !== 4800 ||
        !reference.some((v) => Math.abs(v) > 0.001) ||
        reference.some((v, i) => Math.abs(v - actual.getChannelData(ch)[i]) > 1e-6)
      )
        throw Error('Flat master changed channel ' + ch);
    }
    mixer.dispose();
    for (const channels of [1, 2]) {
      const ctx = new OfflineAudioContext(2, 4800, 48000);
      const take = await ctx.decodeAudioData(raw.slice(0));
      const src = ctx.createBufferSource(),
        clip = ctx.createBuffer(channels, 4800, 48000);
      for (let c = 0; c < channels; c++)
        clip.copyToChannel(take.getChannelData(0).subarray(14000 + c * 30, 18800 + c * 30), c);
      src.buffer = clip;
      const params = new Map();
      inserts(ctx, src, [{ type: 'width', width: 0 }], params, new Set()).connect(ctx.destination);
      const width = params.get('0.width');
      width.setValueAtTime(1, 0.025);
      width.setValueAtTime(2, 0.05);
      src.start();
      const result = await ctx.startRendering();
      let peak = 0;
      for (let i = 0; i < 4800; i++) {
        const left = clip.getChannelData(0)[i],
          right = clip.getChannelData(channels - 1)[i];
        const mid = (left + right) / 2,
          side = ((left - right) / 2) * (i < 1200 ? 0 : i < 2400 ? 1 : 2);
        if (i >= 2400) peak = Math.max(peak, Math.abs(side));
        if (
          Math.abs(result.getChannelData(0)[i] - mid - side) > 1e-6 ||
          Math.abs(result.getChannelData(1)[i] - mid + side) > 1e-6
        )
          throw Error('Width mismatch at frame ' + i);
      }
      if (channels === 2 && peak < 0.001) throw Error('Expected a stereo test signal');
    }
  });
  for (const live of [false, true])
    console.log(
      await page.evaluate(async (live) => {
        const { SampleBank, compileSong, Sequencer } = await import('/dist/index.js');
        const rate = 48000,
          frames = rate * 2,
          channels = 8;
        const ctx = live
          ? new AudioContext({ sampleRate: rate })
          : new OfflineAudioContext(channels, frames, rate);
        const merge = ctx.createChannelMerger(channels);
        const signal = await ctx.decodeAudioData(await (await fetch('/probe')).arrayBuffer());
        const offset = 0.3,
          period = 96 / rate;
        const probe = ctx.createBuffer(1, signal.length, rate);
        probe.copyToChannel(signal.getChannelData(0), 0);
        const data = Array.from({ length: channels }, () => new Float32Array(frames));
        let finish;
        const ready = new Promise((resolve) => {
          finish = resolve;
        });
        let tap;
        if (live) {
          await ctx.resume();
          const code = `registerProcessor('capture',class extends AudioWorkletProcessor{
      process([input]){if(input.length)this.port.postMessage([currentFrame,input]);return true;}
    })`;
          await ctx.audioWorklet.addModule(
            URL.createObjectURL(new Blob([code], { type: 'text/javascript' })),
          );
          tap = new AudioWorkletNode(ctx, 'capture', {
            channelCount: channels,
            channelCountMode: 'explicit',
          });
          merge.connect(tap).connect(ctx.destination);
        } else merge.connect(ctx.destination);
        const begin = live ? Math.ceil((ctx.currentTime * rate) / 128 + 40) * 128 : 0;
        if (tap)
          tap.port.onmessage = ({ data: [frame, input] }) => {
            const pos = frame - begin;
            if (pos >= 0 && pos < frames) input.forEach((x, i) => data[i].set(x, pos));
            if (pos + 128 >= frames) finish();
          };
        const pitchCurve = [
          [0, 0],
          [24, 0],
          [36, 80],
          [60, 80],
          [72, 0],
          [96, 0],
          [108, 50],
          [144, 50],
        ];
        const gainCurve = [
          [0, 1],
          [24, 1],
          [48, 0.5],
          [72, 0.5],
          [96, 1],
        ];
        const settings = [
          {},
          {},
          {},
          { pitchCurve },
          { pitchCurve, gainCurve },
          { gainCurve },
          {},
          { vibratoDelay: 0.3, vibratoCents: 12 },
        ];
        for (const [i, fx] of settings.entries()) {
          if (i === 6) continue;
          const cents = [0, -15, 15, 0, 0, 0, 0, 15][i];
          const bank = new SampleBank({
            pickedGuitar: { alias: 'riff', attack: 0.002, release: 0.025 },
            riff: {
              attack: 0.002,
              release: 0.025,
              zones: [{ file: 'probe', min: 0, root: 71, cents, offset, loop: [offset, offset + period] }],
            },
          });
          bank.decoded.set('probe', probe);
          const notes = [[0, 'B4', 192, 0.616, fx]];
          if (i === 5) notes.push([0, 'G2', 192, 0.616]);
          const song = compileSong({
            name: 'probe',
            bpm: 60,
            stepsPerBeat: 96,
            beatsPerBar: 4,
            loopBars: 1,
            swing: 0,
            humanize: 0,
            masterGainDb: 0,
            channels: [{ sample: 'pickedGuitar', patch: 'pluck', vol: 1, pan: 0, patterns: ['p'] }],
            patterns: { p: { steps: 384, notes } },
          });
          const sources = new Set();
          const seq = new Sequencer({
            currentTime: () => 0,
            setInterval: () => null,
            clearInterval: () => {},
            playVoice: (v) => {
              const out = ctx.createGain();
              out.connect(merge, 0, v.note.midi === 43 ? 6 : i);
              bank.play(ctx, v, out, sources);
            },
          });
          seq.start(song, { at: begin / rate, loop: false, fromStep: i === 4 ? 30 : 0 });
          if (bank.peakVoices !== notes.length || bank.dropped || bank.steals)
            throw Error('unexpected voice count');
        }
        if (live) {
          await Promise.race([
            ready,
            new Promise((_, reject) => setTimeout(() => reject(Error('capture timeout')), 7000)),
          ]);
          await ctx.close();
        } else {
          const audio = await ctx.startRendering();
          data.forEach((x, i) => x.set(audio.getChannelData(i)));
        }
        function level(i, t) {
          let power = 0;
          for (let j = Math.round(t * rate); j < Math.round(t * rate) + 4800; j++) power += data[i][j] ** 2;
          return 10 * Math.log10(power);
        }
        function pitch(i, t, span = 0.15) {
          // Estimate phase advance between two short windows near the stable partial.
          const start = Math.round(t * rate),
            n = Math.round(span * rate);
          function phase(pos) {
            let x = 0,
              y = 0;
            for (let j = 0; j < 960; j++) {
              const theta = (2 * Math.PI * j) / 96;
              const v = data[i][pos + j] * (1 - Math.cos((Math.PI * j) / 480));
              x += v * Math.cos(theta);
              y -= v * Math.sin(theta);
            }
            return Math.atan2(y, x);
          }
          let delta = 0;
          for (let j = 0; j < n; j += 480) {
            const a = phase(start + j + 480) - phase(start + j);
            delta += Math.atan2(Math.sin(a), Math.cos(a));
          }
          return 1200 * Math.log2(1 + delta / (2 * Math.PI * 500 * span));
        }
        function check(value, target, tolerance) {
          if (!Number.isFinite(value) || Math.abs(value - target) > tolerance)
            throw Error(JSON.stringify({ live, value, target, tolerance }));
          return Number(value.toFixed(3));
        }
        const tuning = [0, 1, 2].map((i) => check(pitch(i, 0.08), [0, -15, 15][i], 1));
        const contour = [0.05, 0.42, 0.79, 1.2].map((t, i) => check(pitch(3, t), [0, 80, 0, 50][i], 3));
        const seek = check(pitch(4, 0.095, 0.1), 80, 3);
        const seekGain = check(level(4, 0.03) - level(5, 0.03 + 30 / 96), 0, 0.5);
        // Both paths share the envelope before the first gain ramp.
        const onset = data[5].findIndex((v, i) => Math.abs(v - data[0][i]) > 1e-7);
        const timingFrames = check(onset - 12000, 0, 128);
        const gain = check(level(5, 0.54) - level(5, 0.05), -6.0206, 0.5);
        const adjacent = check(level(6, 0.54) - level(6, 0.05), 0, 0.2);
        const recovery = check(level(5, 1.1) - level(5, 0.05), 0, 0.5);
        const vibrato = check(pitch(7, 0.8, 0.6), 15, 1);
        return { live, tuning, contour, seek, seekGain, timingFrames, gain, adjacent, recovery, vibrato };
      }, live),
    );
} finally {
  await browser.close();
}
