# Soundplan

A sample-based tracker for browser games. A JSON score compiles to timed notes. The sequencer schedules them on the audio clock and a deck mixes them through the game's existing Web Audio context. The TypeScript runtime has no dependencies.

## Listening room

From a checkout use Node 24, run `npm ci && npm run check`, install Chromium with `npx playwright install chromium`, then run `npm run listen`. Open http://127.0.0.1:4179. The page lists the examples and has two render modes, mute, solo, meters, seek and score download. Select Pulse or Riff combat, play from calm and press **Attack!**. Press **Calm** to hear the release. For a full-performance comparison, set intensity to 1 before playback. Put the matching versioned MP3s listed in [the reference ledger](phrases/sources.json) in a local references directory to enable A. Both A and B run from the same position on the same audio clock.

Run `npm run review` for the Chromium listening-room and transition checks. See the [authoring guide](COMPOSER.md) and [measurements](MEASUREMENTS.md). The release tarball contains the runtime, declarations and schema. The examples and recordings live in the checkout. Nothing is published to npm.

The [performance recipes](COMPOSER.md#performance-recipes) compare three scores with a driven lead and muted guitar, nylon guitar and alternating bows. They keep the same note data and provide level-matched listening files. The optional [generated instrument takes](performance/ledger.json) are separate from the CC0 bank and carry no separate licence.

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
