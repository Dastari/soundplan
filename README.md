# Soundplan

A sample-based tracker for browser games. A JSON score compiles to timed notes. The sequencer schedules them on the audio clock and a deck mixes them through the game's existing Web Audio context. The TypeScript runtime has no dependencies.

Run `npm ci && npm run check`, then `npx playwright install chromium` for offline rendering. Use `npm run render -- examples/01-theme-piano.song.json mix.wav`. Add `--stems` for isolated channel passes through the master or `--level=0` through `--level=3` to override the intensity track. Output is stereo 48 kHz 24-bit PCM. Render statistics use sample peaks and decoded PCM bytes. Master processing means isolated passes need not sum exactly to the mix.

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

The tracker adapts the owner's Web Audio code and tests from [the reference revision](https://github.com/Dastari/orchard-cellar/tree/c2b97c1696cf76b0278a5b4d41d95f1e8dd31f48/packages/engine/src/audio). No licence has been chosen for this code or the example scores. Public visibility alone grants no general reuse licence.

The individual instrument recordings are CC0. See [the per-file ledger](bank/ledger.json) for source URLs, authors, licence evidence, modifications and hashes. Direct electric guitar and bass retain their original mono signal. Acoustic instruments retain stereo. The example performances originated with OpenAI Sound. Their sample-based transcriptions are estimates, with timing and dynamics recovered from the recordings. The original performances are excluded from this repository.
