import { studio } from './listen.mjs';
import { chromium } from 'playwright';
import { readFile, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { compileSong, SampleBank } from '../dist/index.js';
import { MP3_RATES, mp3 } from './mp3.mjs';
import { performance } from 'node:perf_hooks';

const [input, output, ...flags] = process.argv.slice(2);
if (!input || !output)
  throw Error(
    'Usage: npm run render -- song.json mix.wav|mix.mp3 [--bitrate=192] [--phrases[=folder]|--demo|--ship] [--level=0..3] [--passes=n] [--stems] [--flat] [--bank=bank] [--packed]',
  );
const option = (name) => flags.find((x) => x.startsWith('--' + name + '='))?.split('=')[1];
const level = option('level') === undefined ? null : Number(option('level'));
if (level !== null && ![0, 1, 2, 3].includes(level)) throw Error('Invalid --level');
const passes = Number(option('passes') ?? 1);
if (!Number.isInteger(passes) || passes < 1) throw Error('Invalid --passes');
const kind = /\.mp3$/i.test(output) ? '.mp3' : '.wav';
const bitrate = Number(option('bitrate') ?? 192);
if (option('bitrate') !== undefined && kind !== '.mp3') throw Error('--bitrate applies to an .mp3 output');
if (!MP3_RATES.includes(bitrate)) throw Error('Invalid --bitrate. Use one of ' + MP3_RATES.join(', '));
const root = resolve(option('bank') ?? 'bank');
const map = JSON.parse(await readFile(root + '/instruments.json', 'utf8'));
const score = JSON.parse(await readFile(input, 'utf8'));
const ship = flags.includes('--ship');
if (ship) {
  if (score.name !== '19-riff-combat') throw Error('--ship requires 19-riff-combat');
  const quiet = JSON.parse(await readFile('examples/21-station-quiet-v02.song.json', 'utf8'));
  score.recording.push(...quiet.recording);
}
const song = compileSong(score);
const files = new SampleBank(map).files(song);
const demo = ship || flags.includes('--demo');
const phraseRoot = option('phrases');
const phrases = demo || phraseRoot !== undefined || flags.includes('--phrases');
const flat = flags.includes('--flat');
if (passes > 1 && (!phrases || demo)) throw Error('--passes applies to recorded phrases');
if (flat && phrases) throw Error('--flat applies to the note mixer only');
const packed = flags.includes('--packed');
if (packed && phrases) throw Error('--packed applies to the note mixer only');
const browser = await chromium.launch();
const server = await studio(0, packed ? resolve(root, 'samples.bin') : undefined);
try {
  const page = await browser.newPage();
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (phraseRoot && /^phrases\/[a-zA-Z0-9_.-]+\.(wav|mp3|flac|opus)$/.test(path))
      return route.fulfill({ path: resolve(phraseRoot, path.slice(8)) });
    if (packed && path === 'samples.bin') return route.continue();
    if (packed && path === 'index.json') return route.fulfill({ path: resolve(root, path) });
    if (path.startsWith('phrases/') || path === 'dist/peak.js') return route.continue();
    if (path === '')
      return route.fulfill({
        body: '<!doctype html>',
        contentType: 'text/html',
      });
    if (/^dist\/[a-z-]+\.js$/.test(path)) return route.fulfill({ path, contentType: 'text/javascript' });
    if (/^[a-zA-Z0-9_.-]+\.(wav|mp3|flac|opus)$/.test(path) && files.has(path))
      return route.fulfill({ path: resolve(root, path) });
    return route.abort();
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  let fd;
  await page.exposeFunction('writeFrames', async (bytes) => {
    await fd.writeFile(Buffer.from(bytes, 'base64'));
  });
  const stems = flags.includes('--stems') ? (phrases ? score.recording : song.channels).map((_, i) => i) : [];
  for (const solo of [-1, ...stems]) {
    const path = solo < 0 ? output : output.replace(/\.(wav|mp3)$/i, '') + '.' + solo + kind;
    const started = performance.now();
    fd = kind === '.mp3' ? await mp3(path, bitrate) : await open(path, 'w');
    try {
      const stats = await page.evaluate(
        async ({ score, map, level, solo, phrases, demo, ship, flat, passes, packed, header }) => {
          const {
            SampleBank,
            noteWindow,
            packedSamples,
            MusicMixer,
            Sequencer,
            compileSong,
            protectOutput,
            Player,
          } = await import('/dist/index.js');
          const song = compileSong(score);
          const encounter = demo && score.name === '19-riff-combat';
          const rate = 48000;
          const reader = packed
            ? packedSamples(
                await (await fetch('/samples.bin')).arrayBuffer(),
                await (await fetch('/index.json')).json(),
              )
            : undefined;
          const bank = new SampleBank(map, undefined, reader);
          // Leave room for the effects, and for cymbals that ring on after the last bar.
          const ring = phrases ? 0 : await bank.tail(new OfflineAudioContext(2, 1, rate), song);
          const tail = Math.max(4, ring && ring + 1);
          const frames = Math.round(
            (demo && !encounter ? 90 : phrases ? song.lengthSeconds * passes : song.lengthSeconds + tail) *
              rate,
          );
          const context = new OfflineAudioContext(2, frames, rate);
          const output = await protectOutput(context, context.destination);
          const checkpoints = [];
          let peakBankBytes = 0;
          let deck, mixer, player;
          if (phrases) {
            player = new Player(context, output.input, (f) => '/phrases/' + f, undefined, bank);
            // Decode a few seconds at a time, so long scores with many layers stay inside the PCM budget.
            await player.load(score, demo ? {} : { ahead: 6 });
            if (!demo)
              for (let t = 3; t < frames / rate; t += 3)
                checkpoints.push(
                  context.suspend(t).then(async () => {
                    await player.fill();
                    return context.resume();
                  }),
                );
            player.play({
              at: 0,
              repeat: demo || passes > 1,
              offlineSeconds: frames / rate,
              intensity: demo ? 0 : (level ?? 3) / 3,
            });
            if (solo >= 0)
              score.recording.forEach((_, i) => {
                if (i !== solo) player.tap(i).gain.value = 0;
              });
            if (demo) {
              for (const [t, state] of [
                [encounter ? 10.75 : 17.62, 'combat'],
                [encounter ? 40.2 : 61.23, 'calm'],
              ]) {
                checkpoints.push(
                  context.suspend(t).then(() => {
                    player.setState(state);
                    return context.resume();
                  }),
                );
              }
              // Let the returning calm section fade before the demo ends.
              score.recording.forEach((_, i) => {
                const gain = player.tap(i).gain;
                if (solo >= 0 && solo !== i) return;
                if (ship && (i === 0 || i >= 3)) {
                  // Open up the station recording before the attack. Both mixes
                  // share the same samples, so their gains should sum to one.
                  const calm = i === 0 ? 0 : 1;
                  gain.setValueAtTime(calm, 0);
                  gain.setValueAtTime(calm, 9);
                  gain.linearRampToValueAtTime(1 - calm, 12);
                  gain.setValueAtTime(1 - calm, 48);
                  gain.linearRampToValueAtTime(calm, 51);
                  gain.setValueAtTime(calm, frames / rate - 2.5);
                } else gain.setValueAtTime(1, frames / rate - 2.5);
                gain.linearRampToValueAtTime(0, frames / rate - 0.02);
              });
            }
          } else {
            // Only the offline transport can suspend until decode finishes.
            // Keep the encoded pack available, and page the decoded takes.
            const fill = async () => {
              const part = packed ? noteWindow(song, context.currentTime, 4) : song;
              bank.retain([part]);
              await bank.prepare(context, part);
              peakBankBytes = Math.max(peakBankBytes, bank.decodedBytes);
            };
            await fill();
            mixer = new MusicMixer(context, output.input, bank, undefined, flat ? 'flat' : 'standard');
            deck = mixer.createDeck(song);
            deck.fadeTo(1, 0.003, 0, 0);
            if (level !== null) deck.setIntensity(level, 0, 0.005);
            const seq = new Sequencer({
              currentTime: () => context.currentTime,
              automate: (...a) => deck.automate(...a),
              playVoice: (v) => {
                if (solo < 0 || v.note.channel === solo) deck.playVoice(v);
              },
              setIntensity: (...args) => {
                if (level === null) deck.setIntensity(...args);
              },
              setInterval: () => null,
              clearInterval: () => {},
            });
            seq.start(song, { at: 0, loop: false });
            // Schedule in bounded windows. Keeping the whole score wired throughout
            // an offline pass makes dense cues disproportionately expensive.
            for (let t = 1; t < song.lengthSeconds; t += 1) {
              checkpoints.push(
                context.suspend(t).then(async () => {
                  if (packed) await fill();
                  seq.tick();
                  return context.resume();
                }),
              );
            }
          }
          const start = performance.now();
          const buffer = await context.startRendering();
          await Promise.all(checkpoints);
          const renderMs = performance.now() - start;
          const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
          const send = async (array) => {
            let text = '';
            for (let i = 0; i < array.length; i += 16384)
              text += String.fromCharCode(...array.subarray(i, i + 16384));
            await window.writeFrames(btoa(text));
          };
          // 24-bit interleaved PCM, little endian.
          const head = new Uint8Array(44),
            view = new DataView(head.buffer);
          for (const [at, label] of [
            [0, 'RIFF'],
            [8, 'WAVEfmt '],
            [36, 'data'],
          ])
            head.set(new TextEncoder().encode(label), at);
          for (const [at, n] of [
            [4, 36 + 6 * frames],
            [16, 16],
            [24, rate],
            [28, rate * 6],
            [40, 6 * frames],
          ])
            view.setUint32(at, n, true);
          for (const [at, n] of [
            [20, 1],
            [22, 2],
            [32, 6],
            [34, 24],
          ])
            view.setUint16(at, n, true);
          if (header) await send(head);
          let peak = 0,
            sum = 0,
            clipped = 0;
          for (let first = 0; first < frames; first += 65536) {
            const end = Math.min(frames, first + 65536),
              chunk = new Uint8Array((end - first) * 6);
            let j = 0;
            for (let i = first; i < end; i++)
              for (const ch of channels) {
                const x = ch[i];
                peak = Math.max(peak, Math.abs(x));
                sum += x * x;
                if (Math.abs(x) > 1) clipped++;
                const v = Math.round(Math.max(-1, Math.min(1, x)) * 8388607);
                chunk[j++] = v;
                chunk[j++] = v >> 8;
                chunk[j++] = v >> 16;
              }
            await send(chunk);
          }
          deck?.dispose();
          mixer?.dispose();
          player?.stop();
          return {
            protection: output.mode,
            duration: frames / rate,
            renderMs,
            peakDb: 20 * Math.log10(peak),
            rmsDb: 10 * Math.log10(sum / (frames * 2)),
            clipped,
            decodedBytes: player?.bytes ?? peakBankBytes,
            voices: bank.peakVoices,
            steals: bank.steals,
            dropped: bank.dropped,
            missed: player?.missed ?? 0,
          };
        },
        { score, map, level, solo, phrases, demo, ship, flat, passes, packed, header: kind === '.wav' },
      );
      console.log(JSON.stringify({ path, ...stats, wallMs: performance.now() - started }));
    } finally {
      await fd.close();
    }
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
