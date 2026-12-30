# Authoring and playback

Start with [Pulse](examples/11-scifi-b-pulse.song.json) for a layered arrangement or [Piano study A](examples/01-theme-piano.song.json) for a single instrument. The examples contain both an inferred tracker score and a recorded performance. They are alternative renderings. Switching to tracker notes makes the losses from transcription audible.

## Score

Use [the JSON schema](song.schema.json) for editing and run `npm run validate -- examples/*.song.json` after building. Positions count from zero. BPM counts quarters, independent of meter. The layout uses stepsPerBeat, beatsPerBar and loopBars. A meter event sets the bar, numerator and denominator. A tempo event sets the step and BPM. Adding linear to the destination interpolates BPM in step space. Integration and inversion use the same map.

Set the key with `tonic`, a pitch class from 0 for C, and `minor` in `markers`. When the song modulates, add `"keys": [[8, 2, false]]` for D major from bar 9 on, with bars counted from zero. `song.keyAt(step)` on a compiled song and `player.keyAt(at)` on a running one give the key at that point, so a game can choose the next piece by the key where this one is left.

Give each named pattern a step count and an array of rows. A row holds step, pitch name with octave, duration in steps, optional velocity and optional effects. Each channel specifies patch, vol and its pattern order. A pattern reference may include name, transpose in semitones, velocity multiplier and a condition in when. Supply shared patterns through compileSong's themes option and an array of active conditions through conditions. Inactive patterns reserve their time. Arpeggiation cycles only the simultaneously held notes at every steps, with a gate fraction and up, down or bounce order. inScale tests a supplied set of intervals and invertChord moves existing voices up by octaves.

Use locked on rhythm parts. Deterministic humanization follows the song's humanize multiplier and the patch's timing and velocity range. delay offsets an attack by a fraction of one step, retrigger divides the remaining gate, bendCents slides into the note and slideCents glides toward its end. endVolume shapes expression. Sample parts accept grace, vibratoCents, vibratoDelay and legatoMs to skip part of the attack. A bow change blends envelopes and trims the new attack. This bank has no individually recorded interval transitions. The piano pedal track accepts down, half and up.

`offsetMs` on a channel moves the whole part against the grid, from −100 to 100 milliseconds. Use a negative value for strings that speak late and a positive one for a drummer behind the beat. It comes after swing and `delay` and before humanization, and does not change with the tempo. A part that is ahead waits for the start of the song and for each loop point.

## Instrument and mix

The instrument file maps each sample name to attack and release seconds and zones. A zone contains file, root as a MIDI number, min as a velocity threshold, and optional offset and loop endpoints in seconds. An optional zone `cents` corrects tuning after selection. Positive values raise playback pitch. For a sample recorded 15 cents sharp, use −15. Aliases inherit the correction from the selected recording. Loop points stay in source seconds. Equal root and threshold entries cycle as alternate takes. Use `python tools/measure.py bank/riff-*.mp3` to inspect candidate edges and loops. Audition before adopting them. The bundled sustains have crossfades baked in. Key releases are separate recordings on grand.

A drum kit fits in one instrument with a pad on each key. A zone's `gain` multiplies its level and its `pan` moves it from the channel's position, −1 to 1. Give the hats one `chokeGroup`. A zone's group takes over from the channel's and only stops voices of the same group on the same channel, so a closed hat ends the open one and leaves the kick and the crash alone.

```json
{ "kit": { "attack": 0.002, "release": 0.05, "ring": true, "zones": [
  { "file": "kick.wav", "root": 36, "min": 0 },
  { "file": "hat-closed.wav", "root": 42, "min": 0, "pan": 0.3, "chokeGroup": 1 },
  { "file": "hat-open.wav", "root": 46, "min": 0, "pan": 0.3, "chokeGroup": 1 },
  { "file": "crash.wav", "root": 49, "min": 0, "pan": -0.4, "gain": 0.8 } ] } }
```

`ring` plays a recording to its end, however short the note is written. Set it on a zone, on an instrument, or on a whole channel with `"articulation": "ring"`. A choke, a stop, a seek or a full voice limit still ends the sound. `oneShot` only switches off the length check and keeps the written length, so older scores sound the same. The render tool waits for the last cymbal. In your own renderer, add `await bank.tail(context, song)` seconds.

Omit sample for synthesis. The patches include subtractive, wavetable and fm. Inside instrument, oscillators can carry a table of frames with harmonic amplitudes beginning at the fundamental, a scanHz, or an fm ratio, index and decay. The amplitude envelope has attack, decay, sustain and release. Filter motion combines envOctaves, envDecay and an optional lfo with rateHz, cents and wave.

Use inserts in signal order. Choose eq, filter, saturation, amp, highGain, delay, tremolo or compressor. The amp uses pre-emphasis, saturation, cabinet EQ and high-frequency rolloff. Set bus to a named group. A group can set duckBy to a zero-based channel and depth to the amount of note-triggered gain reduction. Sends go to the common reverb, chorus and tempo delay. The fourth MusicMixer argument accepts either a room duration in seconds or a decoded impulse response. The master uses a high-pass, shelf and compression. Attach protectOutput last for linked stereo lookahead limiting. It estimates true peaks at four times the sample rate and delays by 72 frames. Its fallback is a soft ceiling. Verify delivery peaks independently.

`eq` is a peak unless `shape` says `lowShelf` or `highShelf`. `filter` is a low-pass unless `mode` says `highpass` or `bandpass`. `{"type":"delay","beats":0.75,"feedback":0.4,"mix":0.3}` is an echo for one part and follows the tempo. `beats` goes up to 8, `feedback` to 0.95, and `tone` darkens every repeat from 6000 Hz unless you set it.

`master` puts a chain on the whole mix, behind the send returns and before the limiter. It takes `inserts` and `automation`, with `volume` and the insert controls:

```json
"master": {
  "inserts": [
    { "type": "eq", "shape": "highShelf", "hz": 8000, "db": 1.5 },
    { "type": "compressor", "threshold": -18, "ratio": 2, "attack": 0.03, "release": 0.2 }
  ],
  "automation": { "volume": [[48, 1], [64, 0]] }
}
```

It works on decks, in the player and in the render tool. Decks on one mixer share the master, so its chain changes hands over the fade when the next deck comes in.

Channel automation maps an AudioParam name to ordered step and value pairs. Use volume, pan, reverb, chorus, delay or an insert index and parameter such as `0.hz`, `0.q`, `1.drive`, `1.tone`, `2.threshold` or `2.ratio`. Recorded layers have gain, pan, optional cutoff and insert controls.

A line between two points is straight in elapsed seconds. A third value on a point changes the way to the next one. `"hold"` stays and then jumps within 4 ms. A number from −1 to 1 bends the line. Above zero it starts slowly, below zero it starts fast. A bent line keeps its shape in steps through a change of tempo. `pitchCurve`, `gainCurve` and `intensity` take the same value. Intensity changes on the beat, so a point with a number passes the levels in between.

```json
"automation": { "0.hz": [[0, 400, 0.6], [64, 9000, "hold"], [80, 1200]] }
```

An editor with its own scheduler can write automation a little at a time with `deck.automate(at, fromStep, seconds)`. Call it again where the stretch ends, and edits, loops and jumps take effect from there.

## Choosing a recorded attack

By default, notes cycle through alternate takes. Use `take` in the effects of an individual sampled note to request an alternate without changing the velocity or its velocity layer. The number is one-based, from 1 through 65535. It counts zones in instrument-file order at the selected root and threshold and wraps if fewer takes exist. For example, on a two-take layer, 3 selects the first recording. A retrigger advances from that choice. Later automatic notes retain their usual positions in the cycle.

Use this for a particular hammer attack, a quieter bow change, or a sustained guitar contact. To keep a performance reproducible, preserve alternate order when updating the instrument map. Rendering, sample preloading and seeking all use the compiled take.

## Recorded layers and state

A clip gives file, step and frames at the source rate of 48 kHz. Optional offset is in seconds. Keep bar cuts on the same integer PCM frames as the originals. Clips may be reused at different positions. The phrase player bypasses the note mixer's tonal processing because these recordings already contain their room and master processing. A channel marked alongside will sound with the recordings. Pass its prepared SampleBank as the fifth Player argument if that channel needs samples. The comparison examples leave this flag off to avoid doubling.

When neighbouring clips come from different performances, set `join` to a few milliseconds and keep at least that much audio before the step with `offset`. The crossfade ends on the step, so the first attack of the new clip is never softened. A clip also accepts `gain`. List other performances of the same bars under `takes`, each with its own file, offset and gain. Every pass of a repeat plays the next take and then starts over. Without streaming, all takes count towards the PCM budget. Cut them to the same tempo and first attack, since `frames` and `join` apply to each of them.

To render phrases from your own folder, run `npm run render -- score.song.json mix.wav --phrases=folder --level=3`. Add `--passes=3` to hear the alternate takes of a repeat.

Use a single Player for a whole encounter. The ordinary range of intensity is 0 to 1. A layer keeps floor at zero intensity and can defer its rise until threshold. Quantize its change to beat, bar or phrase (two bars). fadeBeats controls entry. cutoff blends the filtered and open paths. A section spans entry inclusive to exit exclusive in bars. With repeat enabled in play, the first repeat section cycles after the intro. Allow material beyond the exit for a 24 ms overlap.

Set transition on each section. leadBeats opens filters before entry, capped at one bar. An optional accent names an existing stinger to play on the next beat. holdSeconds prevents a short fight from immediately dropping back. release maps each layer name to delayBeats and fadeBeats. Mark a layer halfTime for eight beats of alternate-beat attenuation on the return. Pulse's pad continues throughout. Its bass, pulse and percussion come from the same performance. The bass and drums were separated with Demucs, and complementary low and high bands of the residual supply the other two layers. Some bleed remains. Riff combat keeps a station recording running and adds the percussion and a difference signal for the rest of the band. At full gain these sum back to the combat performance. Soloing the difference signal also reveals the inverted station layer.

For an encounter with independently recorded parts on the same clock, set the calm layer's ceiling to 0 and floor to 1. Start the whole-score repeat at intensity 0. Call `await player.addLayer(layer)` with a silent layer (floor 0) to fetch the optional part in the background. Change intensity only after it returns true. Both recordings then use the same playhead, even when the new layer was added after a repeat. The default ceiling is 1.

For a change of zone, preload a second idle Player on the same context. Call `current.transitionTo(next, {quantize: 'beat', overlap: 6, repeat: true})`. The returned audio-clock time is the start of the overlap. Both fades follow an equal-power curve independent of ducking. Use at as an earliest time, from for a destination offset and intensity for its initial level. Supply offlineSeconds when scheduling an offline render. Dispose the outgoing player after the overlap to release its decoded cache.

Director applies the first matching snapshot rule. Reusing a player changes intensity. Switching players starts the incoming score at the next bar while the outgoing one fades. An unmatched state leads to silence. Call update on state changes. The player schedules sources on the context clock and checks upcoming repeats every 250 ms with two seconds of lead time. The note sequencer uses a 1.5 second window. Explicit suspension pauses musical time. A browser that freezes script longer than the scheduling window can still interrupt playback.

The default Player budget is 96 MiB of decoded PCM. Loading fails if the decoded assets exceed it. It excludes transient decoder memory, Web Audio node storage and the studio's separate reference buffer. The independent note renderer has no such cap. Release unused samples with bank.retain and call dispose on transports after use.

Stream scores with many layers or takes. `await player.load(score, { ahead: 8 })` decodes the first eight seconds, and playback decodes the rest as it comes up and releases what has finished. Give `from` as well when playback starts elsewhere. The compressed files stay in memory after their first use, so later passes need no network. Watch `player.missed` during tests. It counts phrases that started late or failed to load. Call load again before another play. `addLayer` needs a preloaded score. During an offline render, suspend the context at least once per `ahead` seconds and wait for `player.fill()`.

## A second performance

A recording that loops becomes familiar quickly. Its own separated phrases can play the first pass, and new takes of the same bars can play the next one. This works when the new takes are whole performances. Slices of one bar, single notes and very short loops stay easy to hear.

1. Separate the recording into stems and keep what is left over as its own layer. All layers together then equal the recording.
2. Record or generate a full band take over the same chords. Start from one exposed solo instrument in the style of the piece, then extend that with one named chord per bar. Let it run on past the part you need.
3. `python tools/takes.py bars drums.wav 99.63 0.76 16` prints where the bars of the recording really start. A played piece moves by tens of milliseconds. Copy the list into the plan.
4. `python tools/takes.py check take.wav 80 E,A,F#,G` lists the level, timing and root of every bar. Reject bars with the wrong root or silence.
5. `python tools/takes.py build plan.json folder` cuts the clips and writes the score.
6. `ride` levels the later passes against the first. `follow` goes further and gives the new takes the tone and level of a stem inside every bar. Use one or the other for each group of layers.
7. Render it with `--passes=2` and compare at equal loudness.

```json
{
  "name": "combat",
  "bpm": 80,
  "bars": 4,
  "start": 0.009,
  "bars_at": [0, 3.0, 6.0, 9.0],
  "anchor": "stems/guitar.wav",
  "layers": {
    "guitar": {
      "stem": "stems/guitar.wav",
      "max_db": 6,
      "threshold": 0.5,
      "rests": [[1, 11.6, 15.4]],
      "bars": [
        ["own", { "file": "take.wav", "bar": 0 }],
        ["own", { "file": "take.wav", "bar": 1 }],
        "own",
        "own"
      ]
    },
    "drums": { "stem": "stems/drums.wav", "bars": ["own", "own", "own", "own"] }
  }
}
```

A bar is `"own"`, `"silent"`, null or a bar of a take, counted from 0. A list gives one entry per pass. The tool measures the tone of each take only on the bars in use and compares it with the bars they replace. With an `anchor` it moves each new bar by up to 26 ms so that the attacks line up. `reference` names another stem for the tone, for example the rhythm guitar without the solo. `rests` lists bar, first and last sixteenth, and `fall` sets how many seconds the rest takes to fall silent. `dip` holds two frequencies and a gain in dB for one soft cut. `gain`, `join`, `threshold`, `quantize` and `fadeBeats` go into the score.

Keep the parts that carry the tune from the recording. In listening tests a new lead, a new piano answer or a new drum fill was recognised at once, and a new rhythm guitar and bass were the hardest to notice. Follow the stops of the recording exactly. A cymbal or pedal that continues through a rest gives the edit away.

## Music for a long stay

A recording of one minute that repeats for ten soon gives itself away. Many pieces also fade at the end, so the music stops and starts again each time. `tools/arrange.py` writes a score that lasts several minutes from the same material. Use it in one of two ways.

**Performances in sequence.** Play two or three pieces, or new takes of the same chords, one after the other. End each pass before its own fade. Its last chord rings on in a second layer under the next pass.

```json
{
  "name": "flight-long",
  "bpm": 80,
  "sources": {
    "main": { "file": "flight.wav", "gain": -2 },
    "take2": { "file": "take2.wav", "from": 1, "like": { "file": "flight.wav" }, "gain": -2 }
  },
  "passes": [
    { "source": "main", "bars": 18 },
    { "source": "take2", "from": 1, "bars": 18, "out": 0.5 },
    { "source": "main", "bars": 18 }
  ]
}
```

`from` and `bars` count bars of the source. `in` fades a pass in over the ringing chord. `out` limits the ringing chord in seconds, for a take that is still at full level where it is left. `like` gives a take the tone, width and level of the recording beside it. `gain` is in dB. The last pass must be one of the earlier ones again. The score plays up to the end of that earlier pass once, as `arrive`, and repeats everything after it. The join of the repeat is then the same as the join inside the score. If a piece opens with a bright note, let it return `from` its second bar.

**Single phrases with rests.** Dark or sparse music is often a set of gestures with silence between them. `arrange.py quiet file.wav` lists the silent places. Play the recording once as it is, then bring the same phrases back in other orders and with other rests.

```json
{
  "name": "dark-long",
  "bpm": 60,
  "bars": 58,
  "layers": [{ "name": "far" }, { "name": "near", "floor": 0, "quantize": "beat" }],
  "sources": {
    "far": { "file": "uneasy.wav" },
    "near": { "file": "close.wav", "minus": "uneasy.wav" }
  },
  "clips": [
    { "layer": "far", "source": "far", "from": 0, "to": 11.7, "at": 0 },
    { "layer": "near", "source": "near", "from": 0, "to": 11.7, "at": 0 },
    { "layer": "far", "source": "far", "from": 48, "to": 60, "at": 20, "in": 0.3, "out": 0.3 }
  ]
}
```

All times of a clip are seconds, `in` and `out` are its fades. `minus` keeps only what one version adds to another. Both layers together are then exactly the second version, and intensity moves smoothly between the two. This needs two versions of one performance with the same timing. `wrap` marks a source that loops without a join, such as a low room tone. `sections` and `stingers` are copied into the score. A stinger names its `source`, `from` and `to`.

A score has room for 65,536 steps. The tool uses 96 steps per beat, and fewer for a longer score. Clips keep their exact places. Set `stepsPerBeat` in the plan to choose it yourself.

A layer is silent at intensity zero unless its `floor` is 1. The tool sets that by default, because most games play calm music at intensity zero.

## Music for a conversation

A listener reads at their own speed, so every line gets its own part of the score, and the part waits. Write a phrase of about four bars for the line, then four calm bars that lead back into themselves. Put all parts into one score, each as a section with a `hold`.

```json
"sections": [
  { "name": "greet", "entry": 0, "exit": 8, "hold": 4 },
  { "name": "news", "entry": 8, "exit": 16, "hold": 12 },
  { "name": "farewell", "entry": 16, "exit": 21 }
]
```

`player.play({ section: 'greet', repeat: true })` plays bars 1 to 4 once and repeats bars 5 to 8. When the listener goes on, load a second player with `{ ahead: 6, section: 'news' }` and call `transitionTo`. Leave a part on the next beat while `player.holding` is true, and on the next bar while its phrase is still playing. An overlap of about a second suits both. A part without a hold ends by itself, which suits a farewell. Any part can follow any other, so keep them in one key and at one tempo, and let every hold end on a chord that opens.

## Per-note expression

On a sampled channel, add `pitchCurve` or `gainCurve` to a note's effects. Each curve is a nonempty list of pairs. The first number in each pair is an offset in steps from the attack, including fractional steps. The second is the target value. Offsets must increase strictly from zero or later and fit the sounding length of each retrigger after delay. Curves restart at each retrigger. A third value on a pair holds or bends the way to the next one, as in automation. They interpolate in step space through tempo changes, then hold the final value through pedal sustain and release.

- `pitchCurve` takes signed cents from −1200 through +1200 relative to the selected zone's corrected pitch. The initial value defaults to zero. Do not combine this control with bendCents or slideCents. Vibrato adds to the result.
- `pan` moves one note from the channel's position, −1 to 1. It works on synths too, follows pan automation and stays between hard left and hard right.
- `gainCurve` takes nonnegative linear multipliers. The initial value defaults to one. A value of 0.5 lowers that voice by about 6 dB. The attack, endVolume and release envelope still apply, independently of every other note on the channel.

Seeking evaluates both curves at the elapsed time. The source cursor accounts for zone tuning, pitch history and loop wrap. A brief fade protects the resumed attack. Vibrato depth resumes at the elapsed point. Its oscillator phase restarts, and the seek does not reconstruct modulation history or effect tails.

### Palm mutes and short strings

`damping`, from 0 to 1, lays a hand on the string. The pick passes untouched. Then the highs fall by up to 28 dB and the level dies away, in about a fifth of a second at 1. It works on the voice before the channel's inserts, so an amp sees a string that is really muted, and other strings on the channel ring on. `releaseMs`, from 5 to 10000, sets the fade after the written end of the note. It replaces the release of the zone, the pedal or bow and the instrument, also in sample loading and the length check. Both need a sampled channel and apply to every hit of a retrigger.

```json
[0, "E2", 2, 0.9, { "damping": 0.8, "releaseMs": 60 }]
```

### High-gain guitar

`{"type":"highGain","drive":24}` is an amp for clean DI takes. Use it in place of `amp` and keep the `cabinet` insert after it. The signal passes a bass cut, a first stage that saturates one side sooner, filters between the stages and a second, harder stage. All five controls can be automated.

- `drive`, 0 to 60 dB, is the gain into the second stage. Start with 12 for a crunch, 24 for rhythm and 36 for leads.
- `input`, −36 to 36 dB, matches the level of the take to the first stage.
- `bassCut`, 20 to 1000 Hz, defaults to 140. Raise it when fast low notes blur.
- `tone`, 1000 to 16000 Hz, defaults to 6000.
- `output`, −48 to 24 dB, comes last and does not change the sound. Move it against `drive` to keep a sweep at one level.

The stages run at two and four times the sample rate. This delays the channel by about 7 ms, compared with 3 ms for `amp`. The older `amp` is unchanged. Run `node tools/guitar-test.mjs folder` to write both amps at one loudness for a hard pick, muted notes, an open fifth and a lead.

Run `node tools/voice-test.mjs` after building to measure a short loop from the bundled sample bank in offline and real-time Chromium. The test reports signed cent shifts, a swept pitch, seek behaviour, gain changes, timing in frames and the change in a simultaneous held voice.

## Stereo width

A `width` insert changes the level of the left-minus-right signal. Use `{"type":"width","width":1}` for an unchanged image. Zero folds the signal down to its centre. Two doubles the side level, about 6 dB wider. Values range from 0 to 4. Mono sources stay centred. Listen for excessive peaks or cancellation on wide settings, especially before further effects. Leave headroom at the output.

The insert works on channels, shared buses and recorded layers. On channels and layers, automate the parameter by insert index, such as `0.width`. Use a shared bus when the whole group should narrow or widen together after panning. This control preserves the sum of the left and right channels at the insert output.

## Mastering

The default mixer rolls off low bass, softens the top end, compresses and applies makeup gain. For calibrated samples or a game with its own mastering chain, use `new MusicMixer(context, output.input, bank, undefined, 'flat')`. This routes the sum of the dry signal and effect returns directly to the destination. All decks on that mixer share the setting. Channel inserts, sends, fades, bus gains and score levels still apply. Leave headroom and use `protectOutput` on the destination to catch peaks.

Render with `--flat` to use the same path for notes and stems in Chromium. Output protection stays enabled. The option applies only to the note mixer.

## Playing live

`deck.noteOn` starts a note that sounds until its key comes up. It plays through the strip of its channel with the inserts, sends and level of the score, beside any written notes.

```js
await bank.prepareLive(context, ['grand'])
const voice = deck.noteOn(channel, 60, 0.8)
voice.bend(200)  // cents, smoothed
voice.level(0.5) // a multiplier, smoothed
voice.off()
```

`prepareLive` decodes every take of the instruments and keeps them until you call it with other names. `off` gives the note the release of a written one, with its release sample. A `ring` pad ignores it. Choke groups and the voice limit count live and written notes together. `noteOn` also takes effects and a time on the audio clock. Effects that need a written length, such as `retrigger` or `gainCurve`, throw an error. Vibrato, `damping`, `releaseMs`, `take` and `pan` work. On a channel that is itself panned and places no written note, a live `pan` is approximate.

## Rolling playback

After calling `player.play()`, connect a custom source to `player.layerInput(index)` to share its effects, gain, pan and intensity envelope. The layer can have an empty clips array. Keep the player and your source on the same context and start time. Stop and disconnect your sources when stopping the player. A new play creates new inputs.

An optional third constructor argument to `SampleBank` takes the original file key and returns a promise for a fresh ArrayBuffer of encoded audio. It replaces the URL fetch. A decoder can detach its input, so return a copy when retaining compressed data. Resolve the reader only once the bytes are available. Call `prepare` ahead of the audio clock and `retain` with the active and upcoming notes. `ready(file)` reports whether the bank still has the decoded sample. If an attack misses its deadline, keep the synchronized recording audible until the missing note and its release have ended. The application owns this switching policy.

## Performance recipes

Run these commands from the checkout using Node 24, Chromium, Python 3 with NumPy and SoundFile, and ffmpeg. Use a fresh directory for each run. The listening pass also reads the example FLACs as references. The note player receives no reference, phrase or stem.

```sh
npm ci
npm run check
npx playwright install chromium
node tools/voice-test.mjs
node tools/performance.mjs /tmp/soundplan-ab --parts
npm run validate -- --bank=/tmp/soundplan-ab/bank /tmp/soundplan-ab/*-after.song.json
python3 tools/compare-performance.py /tmp/soundplan-ab --parts --listen
```

The first tool writes a combined instrument map and sample directory in the output under `bank/`. Use `--prepare` to write maps and scores without launching Chromium. Pass this bank to the renderer with `--bank=/tmp/soundplan-ab/bank`. Copy only the files returned by `new SampleBank(map).files(compileSong(score))` for a project. Check target browsers for Ogg Opus decoding before deployment.

Each zone can override attack and release in seconds, including zero. A zone release overrides even a pedal or bowed release. Joins and seek fades still have their own attack. Keep the same root and minimum velocity on adjacent takes for round robin. On an instrument alias, instrument defaults come from the alias and zone settings come from the selected recording.

- The band recipe splits an existing part by register and gate length between `drivenLead` and `palmMute`. Crossfaded sustain loops on the first keep the driven sound between hits. The second has short releases. The solo and rhythm passes omit the piano introduction. They verify the last two seconds of the existing rest, then play the first six seconds of the entrance.
- The close guitar recipe selects `fingerNylon`. The individual takes retain contact noise and decay, with different release windows by session. They have no separate key-up generator. Listen to the first six seconds and again over nineteen. The eleven entries in `performance/nylon-expression.json` match existing notes by onset step and pitch. They come from the bundled 18 performance. A band within 3.3% of each fundamental gives a smoothed 10 ms RMS envelope. Comparing that envelope with the selected take at playback speed gives the gain points, approximately 40 ms apart. These values apply to this performance only.
- Set channel `articulation` to `bowed` and song `articulation` to `flowing`. The recipe uses existing violin and cello dynamics as alternate attacks, then overlaps connected notes. They are distinct recordings at different dynamics, with envelope joins rather than recorded interval transitions. Compare the passage with and without piano. The lower line below MIDI 60 uses cello takes. Bow releases last 350 ms. The piano has the same low-pass as the other parts with a 3 dB cut at 2.5 kHz.

The optional generated instrument recordings in `performance/` are project output from OpenAI Sound. See `sessions.json` for the requested recording regions, `ledger.json` for per-file edits and hashes, and `instruments.json` for the measured roots and tuning corrections. Requested pitches can differ from the results. No general reuse licence has been granted for these files. The separate `bank/` recordings retain their CC0 terms.

The comparison measures 100 ms non-overlapping mono windows at 48 kHz. Rise is the 95th percentile of signed changes in consecutive RMS levels. Presence and treble are 1.5–6.5 and 6.5–16 kHz energy relative to total energy, summed across Hann windows. The script removes the 72-frame limiter delay from note renders. It matches listening copies to a common integrated loudness per comparison, allowing 1 dB of true-peak headroom. The optional isolated passes stay at their mix gain. Add `--pair NAME REFERENCE RENDER` for other stereo files made with this limiter. Use `--pairs-only` to skip the three bundled scores. The comparison assumes matching start times and plays through the reference duration. These three statistics do not assess transcription accuracy or establish perceptual equivalence.

### Sample length and note-off contacts

Use `npm run validate -- --bank=bank --check-duration score.song.json` with ffmpeg installed to warn about a recording running out before the pedal lifts. This uses the selected take and its entry offset, tuning, pitch curves, bends and slides. It measures authored gates, excluding random humanisation, vibrato and the release fade. Use `"oneShot": true` on a percussion instrument or individual zone to opt out. Valid sustain loops are exempt. Default validation needs no decoder.

Add `"releaseSample": {"instrument": "fingerOff", "gain": 0.04}` to an attack zone. Define fingerOff as another instrument in the map. A lift plays once after any pedal hold, even if the recording has ended. Its pitch, velocity layer and take follow the original note. Gain multiplies played velocity. The contact plays from its own offset to EOF, independently of the ordinary release fade. Bow joins and adjacent legato entries skip the intervening lift. Disposing the deck cancels pending lifts. An explicit contact replaces the grand piano fallback.

### Prepare a silent streamed layer

```js
await player.load(score, { ahead: 8, deferLayers: [1] })
player.play({ intensity: 0, repeat: true })
await player.prepareLayer(1)
player.setIntensity(1)
```

Indices are zero-based. Only layers with zero floor can be deferred. Each stays off the network and out of decoded memory until requested, except files shared with active parts. Call prepareLayer while playing. It stages the current window, joins any sounding clip at its current offset and follows the same repeat takes. Await it before raising intensity above that layer's threshold. An early rise throws before changing gains. A failed fetch or budget check rejects the promise without changing playback. Retry while still playing. Stop or reload cancels an outstanding preparation. Without deferLayers, preparation stays eager.

### Alternate articulations and ensemble mix

A sampled row can set `{"sample":"palmMute"}` in its effects. It uses the chosen instrument for that attack and its retriggers, on the same channel, through the same inserts. The channel still supplies the default for the next row. Use sample instruments that share a playing style and routing.

After an amp try `{"type":"cabinet","resonance":110,"presence":-1.5,"cutoff":5300}`. The resonance is in Hz (60–200), the presence gain in dB (−12 to 12) and cutoff in Hz (1800–10000). A `room` insert adds four damped early reflections to the dry signal. Set `size` from 0.25 to 3 and `mix` from 0 to 1. Compressor inserts accept optional `attack` and `release` in seconds (0–1) and `knee` in dB (0–40).

Run `node tools/ensemble.mjs /tmp/my-ensemble` in a built checkout with a new output directory. This copies the existing multi-take, velocity-layered instruments and adds the generated finger lifts from performance/contacts, with a separate ledger and the same terms as the other generated performances. It prepares examples 03, 06 and 19, keeping the note events. Render with `npm run render -- /tmp/my-ensemble/19-riff-combat.song.json mix.wav --bank=/tmp/my-ensemble --level=3`.

### Compare two stereo bounces

With NumPy, SciPy, SoundFile and ffmpeg, run `python tools/calibrate.py original.wav tracker.wav fresh-folder`. Supply two aligned, equal-length stereo renders at 48 kHz. It writes level-matched 24-bit FLACs (original, before, tracker) and measurements. Only the tracker supplies audio to the calibrated version. Mid and side gains follow ten broad bands with a slow level ride and a bounded attack adjustment. For different arrangements use `--static` to match average tone only. The output is an offline listening mix. No score or instrument file is changed.

The report measures absolute level, width (side/mid), local peak-to-level and spectrum errors in dB, ignoring shared rests below −60 dB. Attack F1 matches spectral-flux peaks once each within 40 ms. Different arrangements and rests affect these values. Listen before choosing a version. Run `python tools/test_calibrate.py` for the identity, silence and envelope checks.

For a layered score, compute `change = gain_map(reference, tracker)` from two aligned, level-matched stereo arrays and call `apply_gain(phrase, change, start_frame)` for each instrument. Use 48 kHz floating-point arrays with left and right columns. The signed start frame includes any lead-in before the grid. Share one correction across the layers to preserve their balance. Write to fresh files, allow peak headroom and keep the old score available.

## Build a note bank from local stems

Use recordings you have permission to sample. Keep the output with the source recordings. Neither the input nor the exported takes acquire the code licence. The checkout supplies the key releases listed in bank/ledger.json and the guitar and bass contacts listed in performance/contacts/ledger.json.

Install Python 3.10 or newer with NumPy, SciPy and SoundFile with Opus support. Use equal-length, aligned stereo WAV files at 48 kHz in a directory of their own. Name the parts guitar.wav, drums.wav, bass.wav, strings.wav, piano.wav or synth.wav. Omit missing parts. Give the number of four-beat bars in the cut. The following example uses twenty bars. Each output directory must be new.

```sh
npm run build
python tools/note_bank.py stems session --bars 20
npm run validate -- --bank=session session/notes.song.json
python tools/note_pack.py session full
python tools/note_pack.py session web --compression .84
python tools/note_pack.py session small --compression .84 --compact
npm run render -- web/notes.song.json web.wav --packed --bank=web --level=3 --flat
```

The score uses pitched rows, per-row sample selection and fractional attack delays. It contains no recording layer. A harmonic mask splits a chord into candidate voices. A gate change without a new attack keeps the transition into the next pitch in the sampled sound. Natural movement stays in the sample. The two guitar channels are estimated separately from the sides of the stereo stem. The optional parallel amp and cabinet sit under the original pickups or already amplified tone. The kit uses three crossover bands to locate overlapping hits, with a second, wider virtual overhead path and shared hat choke groups. The piano mixes a quiet copy of the last cycles with a sampled key release. Long notes ending at the stem boundary have finite crossfaded tails. Audition them after slowing the score.

These are estimates. There can be bleed between pitches, chord overtones mistaken for extra notes, incorrectly labelled attacks and missed hits. A joined sample is specific to that performance. It does not supply a complete library of interval transitions. Sparse drum layers use filtered variations marked `variant` in the ledger. Five layers with at least four choices per detected kit piece do not imply twenty independent recordings. The piano tail approximates resonance without modelling interaction between keys.

Change `bpm` for tempo. Use `pitchCurve: [[0, 200]]` on each pitched row for a whole tone up while keeping its selected take. Leave percussion alone. For larger changes, revoice against the available roots and verify sample duration. Set intensity from zero through three to bring parts in and out. For a parallel effect, set a channel's `parallel` to a `mix` from 0 through 1 and an `inserts` array. The second chain receives the same input as the main chain. The two return at gains of 1 − mix and mix before channel volume, stereo positioning and sends. This uses one sample voice per note. Remove the parallel chain to hear the close signal alone. Insert automation controls the main chain.

### One download for the takes

A pack holds complete, independent streams in samples.bin with byte ranges in index.json. Identical input files share a range. An omitted compression setting preserves FLAC. Larger compression settings trade quality for size. The optional compact pass selects up to two duration representatives per pitched layer and up to four per drum layer, remapping explicit takes within that root and layer. Compare the results at equal loudness. Keep ledger.json for the source and output hashes. It is not needed by the player.

```js
import { SampleBank, compileSong, packedSamples } from 'soundplan'

const load = async name => {
  const response = await fetch('./web/' + name)
  if (!response.ok) throw Error('Missing bank asset ' + name)
  return response
}
const [bytes, index, map, score] = await Promise.all([
  load('samples.bin').then(r => r.arrayBuffer()),
  ...['index.json', 'instruments.json', 'notes.song.json'].map(name => load(name).then(r => r.json()))
])
const bank = new SampleBank(map, undefined, packedSamples(bytes, index))
const song = compileSong(score)
await bank.prepare(context, song)
console.log(bytes.byteLength, bank.decodedBytes)
```

Use this bank with MusicMixer and Sequencer. The reader holds the encoded bytes until released and returns a fresh slice for each decoder call. Decoded audio can use much more memory than the transfer. Check `bank.decodedBytes` on the intended device. For a single pass, `noteWindow(song, fromSeconds, aheadSeconds)` returns a selection for loading. Schedule the original song. The offline packed renderer uses four seconds of lookahead and reports the peak decoded bank size. On each suspended second it calls the following before scheduling more notes.

```js
const part = noteWindow(song, context.currentTime, 4)
bank.retain([part])
await bank.prepare(context, part)
```

Import `noteWindow` from Soundplan. In a running game, prepare ahead of the sequencer deadline, retain every overlapping deck, and preload the next pass before a loop wraps. Active sources keep their own buffers after eviction. The reported bank size excludes those buffers, the encoded pack, decoder overhead and the audio graph. Offline suspension is no guarantee of real-time performance.

Run `python -m unittest discover -s tools` for the offline tests.

## Plan a change of pace

Use `arrangeEncounter` to author a single change and return in a note score. It is a planning step before compilation. For an unplanned live intensity change on a playing deck, use the existing intensity controls. The planner does not reschedule Web Audio sources that have already started.

```sh
npm run build
node tools/encounter.mjs encounter.song.json
npm run render -- encounter.song.json encounter.wav
```

The example uses a bass and riff at rest. The kit comes in on the next bar, with a snare and tom fill on the first bar and extra offbeat hats throughout the encounter. It takes one bar to move from 80 to 92 BPM. The original pitched rows stay on the score and keep their sample tuning. After the clear request, the extra rows stop on the next bar line and the tempo takes one bar to return. Do not force a render level if you want to hear the intensity track.

```js
import { arrangeEncounter, compileSong } from 'soundplan'

const cue = arrangeEncounter(score, {
  engageAt: 10.75, clearAt: 40.2, combatBpm: 92,
  calmLevel: 1, combatLevel: 3,
  fill: [{ channel: { patch: 'wavetable', sample: 'snare', vol: 0.55 },
           notes: [[0, 'C3', 1, 0.75]] }],
  layers: [{ channel: { patch: 'wavetable', sample: 'kick', vol: 0.48 },
             notes: [[0, 'C3', 1, 0.8]] }]
})
const performance = compileSong(cue)
```

Both requests use elapsed seconds from the start of the performance. A request exactly on a bar line uses that line. The return uses the changed clock, with at least one full bar between entry and exit. Leave space for the return ramp and a calm ending. Use a constant starting tempo, a fixed meter and no phrase layers. The planner replaces the intensity track, keeping the input score intact. Levels are integers from 0 to 3. Choose a higher level for combat. Each added part supplies channel settings and one bar of relative tracker rows. The planner assigns its patterns and layer. Existing buses and samples must be available to the playback bank. Tails may ring across a boundary. When changing tempo, check that the source takes cover sustained notes at the slowest tempo.

### Preparing the attacks and the stereo field

When `strings.wav` is the remainder of a band split, try `--separate-residual` with `tools/note_bank.py`. This needs aligned bass and drum tracks too. It estimates sustained partials across adjacent frames, returns low and transient energy to bass and drums, and distributes competing partials among the other instruments. Both sides use the same masks. Check the individual tracks, especially low strings and overlapping cymbals. Leave this option off for a clean string stem.

The exporter keeps a short broadband attack on one pitch of a synth or guitar chord. It uses mono lift contacts so a stereo release cannot double a hard-panned mono guitar. At overlapping pitch changes, the original taper runs to its end. The extra finite sustain is reserved for long notes at the end of a stem. Slower playback can expose gaps at internal joins.

### Guitar tablature and kick strikes

Use `guitarStroke` to write one row per picked string. Tuning and frets run from low to high even on an upstroke. A null fret skips the string, and the final picked string stops at the same step as the first. Set `rake` to the number of steps between attacks. At 96 steps per beat and 100 BPM, one step takes 6.25 ms.

```js
const notes = guitarStroke({
  tuning: ['D2', 'A2', 'D3', 'G3', 'B3', 'E4'],
  frets: [2, 2, 2], step: 0, length: 48, velocity: 0.95,
  mute: 0.3, take: 2, cents: -3
});
```

Route all three strings to one channel with `sample: 'riff'` and `inserts: guitarRig('left')`. The strings interact in the amp. Give the other side its own take, tuning offset and `guitarRig('right')`. Use `guitarRig('lead')` for the upper line and write its bends with `pitchCurve`. The helpers output regular notes and inserts readable by 0.19. Keep the original fret choices if an exact fingering matters, as several positions can play the same pitch.

`kickStrike(sampleRate, strength, take, fundamentalHz)` returns a half-second mono Float32Array. It models one beater and a decaying drum head. Generate the takes when building the bank, put them on the same root and assign velocity thresholds with `min`. Strength colors the impact. The row velocity still sets the playing level. The default tuning is 58 Hz.

Build a two-bar example with the bundled direct guitar and snare. Choose a new output directory.

```sh
npm run build
node tools/metal.mjs /tmp/downstrokes
npm run validate -- --bank=/tmp/downstrokes /tmp/downstrokes/metal.song.json
npm run render -- /tmp/downstrokes/metal.song.json /tmp/downstrokes/mix.wav --bank=/tmp/downstrokes
```

### Hold a guitar note into feedback

`guitarString` prepares one mono, dry take at a MIDI root. Pick the mode that continues ringing and route the resulting sample through a guitar channel. The pitch curve moves the whole string, including the sustained harmonic. A player can bend into the note and let the octave emerge without triggering another attack.

```js
const take = guitarString({
  rate: 48000, root: 69, seconds: 3,
  pluck: 0.19, pickup: 0.13,
  harmonic: 2, rise: 0.48
});
```

Pluck and pickup are fractions of string length measured from the bridge (0.005 through 0.5). A centred pickup suppresses the even modes. The modal model adds loss and slight inharmonicity to the higher partials. Its controlled sustain approximates feedback by exciting a chosen mode, without modelling the physical path between the loudspeaker and guitar.

For a note that opens up as it rings, use a series of feedback levels. The following dry take starts on the octave. As the player holds the note the third and fourth modes become stronger, with no new pick.

```js
const held = guitarString({
  rate: 48000, root: 69, seconds: 3, velocity: 0.9, rattle: 0.35, rise: 0.1,
  feedback: [
    { seconds: 0, partials: [0, 1] },
    { seconds: 0.8, partials: [0, 1] },
    { seconds: 1.7, partials: [0, 0.4, 0.32, 0.65] }
  ]
});
```

The feedback envelope replaces `harmonic`. Give it 1–64 frames in increasing sample order, starting at zero. Each contains absolute time in seconds and 1–8 gains between 0 and 1, beginning with the fundamental. Trailing modes default to zero. Targets interpolate linearly, settle according to `rise` and hold at the final values. Leave headroom when driving multiple modes. The pickup still rejects modes that have a node there.

`rattle` ranges from 0 (off) to 1. It approximates brief fret contact by observing the plucked modes at the next fret. Crossings of the modelled clearance excite short, filtered bursts. A gentle pluck can stay below the threshold. This is a sound-design approximation. It does not solve two-way string and fret collision physics. Use tracker pitch curves for bends and slides. Prepare different dry takes for different touch strengths, since scaling playback volume alone cannot change the fret contact in an existing take.

Use `touch` for a finger lift or a second brush on a ringing note. The following take briefly damps the E, brings out the third partial and adds a little friction. For a falling release, put the pitch change in the score's `pitchCurve` and leave the note open until the touch has passed.

```js
const lift = guitarString({
  rate: 48000, root: 64, seconds: 1.2, velocity: 0.94,
  touch: {
    seconds: 0.146, duration: 0.070, damping: 0.59,
    partial: 3, drive: 0.88, scrape: 0.26, take: 1,
  },
});
```

Set the start in seconds from the beginning of the dry take. A touch lasts 2–200 ms and must fit inside the take. Sampler pitch and speed changes move the touch along with the string. To place it at a particular time in the score, account for the playback rate. For example, playing the take an octave higher halves the delay and duration.

`damping`, `drive` and `scrape` each range from zero (off) to one. Damping fades the underlying vibration down and back up. Drive excites one partial (1–12, default 3) with the phase and pickup sensitivity of that mode. A pickup at its node hears very little. Scrape adds a short filtered noise burst. Set `take` from 1 to 65535 to vary that burst reproducibly. A touch is an envelope on the dry string before the amplifier. It occupies a single sampler voice and introduces no new tracker event. `pickedString` accepts the same option.

Use the same rate for the returned Float32Array and the sample file. Allow for the release and for faster playback on higher keys. The two-bar example maps both sounds to one pitch. Change the bend row's velocity from 0.88 to 0.8 to hear the fundamental sustain instead of the octave. The score remains readable by 0.19.

### Play a picked bass under the guitars

`bassString` generates a single dry mono take for a sampler zone. For a low E with a stronger octave, keep the written pitch at E1 and adjust the relative partial amplitudes.

```js
const e = bassString({
  rate: 48000, root: 28, seconds: 1.5, take: 2,
  velocity: 0.95, mute: 0.08, partials: [0.4, 1, 0.52, 0.21, 0.11]
});
```

The first partial is the fundamental. The balance is normalized before the vibrating string decays. The higher modes lose energy faster, especially as `mute` approaches 1. The short pick noise and small changes of tone repeat for a given take. Set the sample rate on the exported WAV to match `rate`. Allow time for the note's release.

The two-bar example uses two velocity-independent takes at each root. It alternates the bass strokes independently of the guitars. Use ordinary note rows for runs and pitch curves for slides. Applying the same velocity in both the generator and the note will attenuate the sound twice.

### Give the pick two directions

Set up two dry banks with the same roots and multiple takes per root. Render the return with its own excitation. Keep both directions on the same channel so the strings interact inside one amplifier.

```js
const grip = {
  tuning: ['D2', 'A2', 'D3', 'G3', 'B3', 'E4'],
  frets: [2, 2, 2], length: 21, velocity: 0.95,
  samples: { down: 'downPick', up: 'upPick' }
};
const down = guitarStroke({ ...grip, step: 0, direction: 'down', rake: 1 });
const up = guitarStroke({ ...grip, step: 24, direction: 'up', rake: 2, depth: 2, falloff: 0.82 });
const dry = pickedString({ rate: 48000, root: 52, seconds: 1, direction: 'up', take: 2 });
```

The downstroke strikes E2, B2 and E3. The return catches E3 and B2. `depth` counts sounding strings from the side where the pick starts. The velocity multiplier `falloff` applies between successive strings. A one-string re-pick can change sample even when its pitch stays the same. Set `take` on the row to select a variation inside that bank. A player may accent either direction. Set strength, mute, distance and speed separately for the phrase.

`pickedString` combines string modes with a short contact transient. The default return has a shallower release, a different pluck position and reversed string displacement. These are adjustable performance choices. Set `pluck` for the player's hand position and `contact` from zero to one for pick scrape. The output is one mono take. No chord timing or recorded phrase is embedded. The two-bar example in tools/metal.mjs demonstrates both banks.

Related playing controls appear in the [AAS Strum GS-2 manual](https://www.applied-acoustics.com/strum-gs-2/manual/) and the [Evolution Engine user guide](https://www.orangetreesamples.com/download/manual/EvolutionEngine-UserGuide.pdf#page=37).
