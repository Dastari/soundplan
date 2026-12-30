# Soundplan

A sample-based tracker for browser games. A JSON score compiles to timed notes. The sequencer schedules them on the audio clock and a deck mixes them through the game's existing Web Audio context. The TypeScript runtime has no dependencies.

## Shared instrument library

Run `npm run bank` in the source checkout. Serve `build/bank/` once alongside the game, and copy `library/finale-29.song.json` into the songs directory. Pass the path of a fresh output folder to `npm run bank -- path/to/bank` to choose a different destination. The static bank is separate from the engine tarball. The 0.20.0 runtime can play these scores.

```js
const map = await fetch('./bank/instruments.json').then(r => r.json())
const bank = new SampleBank(map, file => './bank/' + file)
const source = await fetch('./songs/finale-29.song.json').then(r => r.json())
const score = compileSong(source)
await bank.prepare(context, score)
```

Share this bank across songs. Each note selects a take by pitch, velocity and alternate number. A note can name its own instrument to play a different articulation. A channel’s insert chain processes all of those takes. Set `channel.inserts` to an array such as `[{ type: 'highGain', drive: 0.6 }, { type: 'cabinet' }]` on a sampled channel before compiling.

The shared bank has 57 instrument names and 1,079 audio files. Its ledger records sources, credits, processing and SHA-256 hashes. Five station instruments use individual notes extracted from a performance and can contain pitch movement or spill. The bank excludes full mixes and recorded passages.

The shared map uses gapless kit takes for 23 repeated drum sources. It retains the original velocity layers and take order and compensates for gain. Attack timing and decay can differ slightly from the legacy core bank. For saved custom zones with old filenames, look up the file in `aliases.json`, substitute its new file and multiply the zone gain by the alias gain. The map already includes this correction. Leave user-supplied recordings alone.

The original `bank/` and `performance/` directories remain available to existing projects. The builder reads their assets and the additional files under `library/audio/`, validates every file against the ledger and writes one copy of each selected take. Run `npm run bank -- --verify` for a read-only audit.

## Listening room

From a checkout use Node 24, run `npm ci && npm run check`, install Chromium with `npx playwright install chromium`, then run `npm run listen`. Open http://127.0.0.1:4179. The page lists the examples and has two render modes, mute, solo, meters, seek and score download. Select Pulse or Riff combat, play from calm and press **Attack!**. Press **Calm** to hear the release. For a full-performance comparison, set intensity to 1 before playback. Put the matching versioned MP3s listed in [the reference ledger](phrases/sources.json) in a local references directory to enable A. Both A and B run from the same position on the same audio clock.

Run `npm run review` for the Chromium listening-room and transition checks. See the [authoring guide](COMPOSER.md) and [measurements](MEASUREMENTS.md). The release tarball contains the runtime, declarations and schema. The examples and recordings live in the checkout. Nothing is published to npm.

The [performance recipes](COMPOSER.md#performance-recipes) compare three scores with a driven lead and muted guitar, nylon guitar and alternating bows. They keep the same note data and provide level-matched listening files. The optional [generated instrument takes](performance/ledger.json) are separate from the CC0 bank and carry no separate licence.

To try the [guitar, bass and kick helpers](COMPOSER.md#guitar-tablature-and-kick-strikes), run `node tools/metal.mjs /tmp/downstrokes` after building the checkout. It writes an editable score and a bank of individual takes.

## Optional Neural Amp Modeler processing

The separate `soundplan/nam` entry point processes a dry mono or stereo stream using a caller-supplied `.nam` model. It leaves the tracker, built-in amps and default build unchanged. Choose a model you have permission to use and check whether it includes the microphone and cabinet. The model determines the appropriate input level. Start with low monitor gain and protect the output.

Use Node 24, stable Rust and the WebAssembly target. From a checkout, after `npm ci` run

```sh
rustup target add wasm32-unknown-unknown
npm run build:nam
# Add ffmpeg, ffprobe and Playwright Chromium to run the standalone tests.
npx playwright install chromium
npm run test:nam
npm run render:nam -- amp.nam dry.wav wet.wav -6
npm run render:nam -- amp.nam dry.wav listen.mp3 -6
```

The last argument is optional post-amp trim in dB. The offline tool accepts mono or stereo WAV or MP3 input and writes 24-bit WAV or 256 kbit/s MP3. It uses a 256 MiB decoded PCM limit, refuses sample peaks at or above full scale and leaves existing outputs alone. Allow extra headroom for codec overshoot.

Run `npm pack` after `npm run build:nam` to include the binary. The unpacked package works without a workspace or package manager. Run `node tools/nam-render.mjs` from it with the same arguments. A plain TypeScript build from a clean checkout leaves the WASM binary out.

For a standalone browser deployment, copy `dist/soundplan_dsp.wasm`, `dist/nam-worklet.js`, `dist/nam.js`, `LICENSE` and `dsp/NOTICE`. Serve the binary as `application/wasm` and both ES modules from the same directory. Import from the URL of `nam.js` directly or use the package subpath below. Bundlers can pass an explicit `workletUrl`. The module must be your trusted Soundplan build. Compile it once and reuse it.

Bundlers can resolve the binary as `soundplan/soundplan_dsp.wasm`, the worklet as `soundplan/nam-worklet.js` and its notices as `soundplan/dsp/NOTICE`. For example, Vite can import the binary with `?url` and the notice with `?raw`. The worklet imports `./nam.js`, so bundle it as a module or serve both files together.

```js
import { createNamNode, NamProcessor } from 'soundplan/nam'
import { protectOutput } from 'soundplan'

const module = await WebAssembly.compileStreaming(fetch('/audio/soundplan_dsp.wasm'))
const bytes = new Uint8Array(await (await fetch('/audio/amp.nam')).arrayBuffer())

// Prepare the amp before starting playback in a secure context.
const amp = await createNamNode(context, module, bytes, {
  channels: 2,
  workletUrl: '/audio/nam-worklet.js',
})
const output = await protectOutput(context, context.destination)
drySource.connect(amp.node).connect(output.input)
// On teardown, disconnect drySource, then call amp.dispose() and output.dispose().

// Or process a mono Float32Array in place, with a separate processor per channel.
const processor = new NamProcessor(module, bytes, context.sampleRate)
processor.process(block)
processor.reset() // Start a fresh stream, for example after seeking.
```

Each processor owns independent prewarmed state. The native Rust equivalents are `soundplan_dsp::NamAmp::new(bytes, rate)`, `process(&mut frames)` and `reset()`. Process 1–512 finite frames at a time at the model's exact sample rate (8–192 kHz, legacy default 48 kHz). File loading and prewarming allocate and can be expensive. Worklet setup runs in its constructor before the node is ready. Prepare while playback is stopped and measure the model on your target device before using it live. An offline pass is useful for heavier captures.

The adapter accepts up to 1 MiB of model JSON, an 8 KiB config and 32,768 finite weights. Supported mono architectures are Linear (up to 4,096 taps), LSTM (up to two 32-unit layers) and classic WaveNet with string activations (up to four arrays of 32 layers, 32 channels, 16-tap kernels and 16,384 samples of history). It rejects nested models and extended WaveNet layers. There is no automatic resampling or dry fallback. No captures ship with Soundplan. Include the [MIT notices for nam-rs and its dependencies](dsp/NOTICE) with any distributed WASM build.

## Adaptive playback

For a note score with a bar-aligned drum fill, extra layers and a tempo change that returns to the original pulse, see [Plan a change of pace](COMPOSER.md#plan-a-change-of-pace).

```js
import { Player, protectOutput } from 'soundplan'

async function openScore(context, bus, score, assetURL) {
  const output = await protectOutput(context, bus)
  const player = new Player(context, output.input, assetURL)
  await player.load(score)
  player.play({ intensity: 0, repeat: true })
  return {
    attack: () => player.setState('combat'),
    calm: () => player.setState('calm'),
    intensity: value => player.setIntensity(value),
    accent: name => player.stinger(name),
    duck: seconds => player.duck(seconds),
    stop: () => player.stop(),
    dispose() { player.dispose(); output.dispose() }
  }
}
```

## Offline rendering

Run `npm run render -- examples/01-theme-piano.song.json mix.wav` for tracker notes. Add `--phrases` for the recorded performance. Use `--demo` on Pulse to render the 90-second state change. Add `--stems` for isolated passes through the master or `--level=0` through `--level=3` to override intensity. Add `--flat` to a note render to bypass master tone shaping, compression and makeup gain. Peak protection stays on. Output is stereo 48 kHz 24-bit PCM. Name the file `mix.mp3` for an MP3, with `--bitrate=256` if the default of 192 kbit/s is too low. This needs ffmpeg with libmp3lame. Decoders that read the LAME header return the exact length, so loops stay closed. Stems use the same format. The reported peaks are sample peaks. Nonlinear master processing means isolated passes need not sum to the mix.

Try `npm run render -- examples/19-riff-combat.song.json encounter.wav --demo` for the station transition or replace `--demo` with `--ship` for the quiet variant. Run `node tools/route.mjs route.wav` to hear a charge, travel loop and arrival at another score. Use a fresh output name.

See [the theme transcription](theme-transcription.json) for the estimated piano, guitar and bass parts behind the variations.

## Browser

Build with `npm run build`. Serve dist and bank as static assets.

```js
import {compileSong, SampleBank, MusicMixer, Sequencer} from './dist/index.js'

async function play(context, destination, score) {
  const song = compileSong(score)
  const map = await fetch('./bank/instruments.json').then(r => r.json())
  const bank = new SampleBank(map, file => './bank/' + file)
  await bank.prepare(context, song)
  const mixer = new MusicMixer(context, destination, bank)
  const deck = mixer.createDeck(song)
  const seq = new Sequencer({
    currentTime: () => context.currentTime,
    automate: (...args) => deck.automate(...args),
    playVoice: v => deck.playVoice(v),
    setIntensity: (...args) => deck.setIntensity(...args),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: id => window.clearInterval(id)
  })
  deck.fadeTo(1, 0.1)
  seq.start(song, {at: context.currentTime + 0.05, loop: !!score.loop})
  return () => { seq.stop(); deck.dispose(); mixer.dispose() }
}
```

Create or resume the context from a user gesture. For overlapping decks, share one bank and mixer. Call bank.retain with the compiled songs still needed when a transition ends. Decoded buffers are cached across songs. No timer can guarantee uninterrupted playback in a frozen page.

## Origins and rights

The tracker adapts the owner's Web Audio code and tests from [the reference revision](https://github.com/Dastari/orchard-cellar/tree/c2b97c1696cf76b0278a5b4d41d95f1e8dd31f48/packages/engine/src/audio). Soundplan is released under the [MIT licence](LICENSE), which covers the code, tools, documentation and example scores. Sample recordings and generated performances keep their own terms, described below.

The recordings in the core `bank/` directory are CC0. See [the per-file ledger](bank/ledger.json) for source URLs, authors, licence evidence, modifications and hashes. Direct electric guitar and bass retain their original mono signal. Acoustic instruments retain stereo. The example performances originated with OpenAI Sound. Their sample-based transcriptions are estimates, with timing and dynamics recovered from the recordings. The [phrase ledger](phrases/ledger.json) identifies the generated source and edits for each short FLAC. The long reference files and continuation data are excluded. See the [OpenAI terms](https://openai.com/policies/terms-of-use/) for output rights and limitations. The generated performances and arrangements are separate from the CC0 instrument bank.

For a rolling sample cache, see [Rolling playback](COMPOSER.md#rolling-playback). SampleBank accepts a custom byte reader and reports decoded sample availability. Player can also receive a live input on any active layer.
