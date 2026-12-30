# Changelog

## 0.21.0

- Build a shared instrument bank with `npm run bank`. Games and Composer can use the same string, keyboard, guitar, bass and drum takes. The runtime package remains small.
- Play the editable Finale 29 score from JSON. The checks protect its 2,372 note selections and all of its custom instrument files.
- Consolidate 23 repeated drum recordings in the shared bank. The original core bank is still available to existing games. See #56.

## 0.20.0

- Write a fretted stroke as one note per string with `guitarStroke`. Choose pick direction, partial sweeps, separate attack banks and a common stop. Use `guitarRig` for left, right and lead amp chains (#45, #49).
- Generate dry takes with `guitarString` and `pickedString`. A single ringing note can move between harmonics, rattle against a fret or respond to a timed finger touch (#47, #50, #51).
- Create picked bass takes with adjustable partials and damping using `bassString`. Build velocity layers and alternate takes for a kick with `kickStrike` (#45, #48).
- Process mono or stereo audio with a caller-supplied Neural Amp Modeler capture via the optional `soundplan/nam` entry point. The release includes WebAssembly, an AudioWorklet, the offline WAV and MP3 tool and third-party notices (#52, #54).
- Existing scores and built-in amps keep their playback. No model or recording is bundled.

## 0.19.0

- Shape `eq` as a low or high shelf, switch `filter` to high-pass or band-pass, and give one part its own echo on the tempo with the `delay` insert (#33).
- Put inserts and automation on the whole mix with `master`. The chain runs on decks, in the player and in the render tool, and changes hands over a fade (#34).
- Move a part ahead of or behind the grid with `offsetMs` on its channel (#35).
- Hold or bend the line between two points of automation, `intensity`, `pitchCurve` or `gainCurve` with a third value (#37).
- Write key changes with `keys`. `song.keyAt(step)` and `player.keyAt(at)` give the key where a song is left (#38).
- Play notes without a written end with `deck.noteOn`. Bend them, change their level and let go (#39).
- Write automation in stretches with a third argument to `deck.automate`, for editors that change a running song.
- A ramp on a recorded layer that runs past the exit of its repeat now moves up to the exit. It used to stop at its last point.
- Render to MP3 by naming the output `mix.mp3`, with `--bitrate` (#40).
- Existing scores sound the same.

## 0.18.0

- Keep a drum kit in one instrument. Every zone can have its own `gain`, `pan` and `chokeGroup` (#31).
- Let cymbals and bells ring past the written note with `ring` on a zone or an instrument, or `"articulation": "ring"` on a channel. The render tool waits for the last one, and `bank.tail` gives the seconds (#32). `oneShot` keeps its meaning.
- Drive clean guitar takes with the `highGain` insert, two oversampled stages with input, drive, bass cut, tone and output (#41). `amp` is unchanged.
- Mute single strings with `damping` and set their fade with `releaseMs` in the effects of a sampled row (#42).
- Place a single note with `pan` in its effects, on samples and synths (#36).

## 0.17.0

- Plan a bar-aligned tempo and intensity change with `arrangeEncounter`, a one-bar fill, repeating parts and a return on the new clock. Run the example in `tools/encounter.mjs`.
- Preserve guitar and synth attacks, keep hard-panned lift contacts mono, reduce the extra room return and avoid restarting a fading take at an internal join.
- Optionally separate sustained strings from a residual band stem with `tools/note_bank.py --separate-residual`. Existing exported banks stay unchanged.

## 0.16.0

- Prepare a note score and a private instrument bank from aligned local stems with `tools/note_bank.py`. Separate guitar sides, sample key releases and choose drum variations by level.
- Bundle independent takes as FLAC or Opus with `tools/note_pack.py`. Read them in the browser with `packedSamples` or render offline with `--packed`. Existing maps and scores are unchanged.
- Blend a parallel insert chain on one channel without doubling the voice count. Prepare a moving selection with `noteWindow`. Packed offline renders now decode four seconds ahead.

## 0.15.0

- Change sampled articulations per row, shape an amp with a cabinet and add early reflections and compressor timing on buses. Existing scores are unchanged.
- Try the separate ensemble recipe with three generated lift contacts. Compare and calibrate aligned stereo renders offline using ten broad bands.

## 0.14.0

- Defer initially silent streamed layers with `load(score, {ahead: 8, deferLayers: [1]})` and bring them onto the running timeline with `await player.prepareLayer(1)` (#22). The default stays eager.

## 0.13.0

- Check selected sample duration against note-off with the optional `--check-duration` validator (#14).
- Add a sampled note-off contact to any zone with `releaseSample`, respecting holds, joins and transport stops (#15).

## 0.12.0

- Music for conversations. A section can have a `hold`. `play({ section: 'news', repeat: true })` plays that part once and then repeats from its hold until you go on to another part with `transitionTo`. A section without a hold ends at its exit. `player.holding` tells whether the part is waiting. `load` accepts `section` as well. See "Music for a conversation" in COMPOSER.md.
- Fix a click of one sample at the start of a fade. Rounding could start a phrase or a note one sample before its fade in began, and that sample sounded at full level.
- A second `load` of the same streamed score uses the phrases it has already fetched (#20).
- `tools/arrange.py` chooses fewer steps per beat for a score that is too long for the usual grid, accepts `stepsPerBeat`, and says how many steps a plan needs before it writes any audio (#24). Shorter scores are unchanged.

## 0.11.1

- `tools/arrange.py`: a pass can fade in over the ringing chord with `in`. The repeat may begin after any earlier pass, so a piece can return without its opening note.
- The player and existing scores are unchanged.

## 0.11.0

- Turn recordings of a minute into scores for a long stay with `tools/arrange.py`. It plays several performances in sequence while the last chord of each rings on, or brings single phrases back in other orders with rests between them.
- Two versions of one performance can become two layers that add up exactly, for example a distant and a close one.
- Describe both in COMPOSER.md. The player and existing scores are unchanged.

## 0.10.0

- Build a second performance of a recording with `tools/takes.py`. It finds the real bar starts, checks new takes for timing, level and root, cuts them to the bars of the recording and writes the score.
- Match level bar by bar with `ride`, or tone and level inside each bar with `follow`. Phrases cut from the recording are never changed.
- Describe the method in COMPOSER.md. The player and existing scores are unchanged.

## 0.9.0

- Stream recorded phrases. `player.load(score, { ahead: 8 })` decodes phrases eight seconds before they sound and releases them afterwards. The PCM budget then covers that window instead of every layer and take in the score.
- `Player.missed` counts streamed phrases that started late or could not be loaded. A late phrase joins at the right place in the bar and playback continues.
- Render phrase scores of any length, and several passes of a repeat with `--passes=n`.
- Without `ahead` nothing changes. Existing scores need no changes.

## 0.8.0

- Join clips from different performances with `join`. The crossfade ends on the step, so the attack on the downbeat stays whole.
- List alternate `takes` on a clip. Each pass of a repeat plays the next one. A clip or take can also set its own `gain`.
- Render phrase layers from any folder with `--phrases=folder`.
- Clips are now checked for a negative offset or a missing lead-in when a layer is added. Existing scores need no changes.

## 0.7.2

- Soundplan is released under the MIT licence. No code or score changes. The recorded instrument bank stays CC0.

## 0.7.1

- Restore the changing sustain under the opening plucks in example 18. The optional recipe matches eleven note envelopes to the original performance.
- Separate the low bowed line in example 03 and shorten bow releases under the piano. The original notes and recording remain unchanged.

## 0.7.0

- Choose the alternate take on a sampled note without changing its loudness or the round-robin order of subsequent notes. Existing scores keep automatic selection.

## 0.6.0

- Set attack and release times on individual sample zones. Mark a custom string channel as bowed for legato joins, pitch-dependent releases and sustained notes on seek.
- Render Opus instrument samples from a local bank. Compare three unchanged scores with optional nylon, driven lead, muted guitar and alternating bow recipes in the checkout.

## 0.5.0

- Feed live audio into a playing layer with `Player.layerInput(index)`. External sources follow the layer's effects, intensity changes, ducking and transitions.
- Supply a compressed sample reader as the third argument to `SampleBank` and check decoded availability with `ready(file)`. Existing readers and scores need no changes.

## 0.4.0

- Choose a flat master on MusicMixer or pass `--flat` to the note renderer to preserve the dynamics and tone of calibrated samples. Existing mixes keep their usual processing. No migration is needed.

## 0.3.0

- Adjust stereo width on channels, buses and recorded layers. Width automation on a channel or layer lets a part open out or narrow during playback. Mono sources and the centre signal stay intact. Existing scores need no changes.

## 0.2.0

- A sample zone's optional cents value now adjusts its playback pitch, including aliases, held notes, loop offsets, release samples and preloading. Positive values raise pitch. Existing maps that specified a correction will now hear it.
- A sampled note can follow a pitchCurve without another pick attack. A separate gainCurve controls just that note, so overlapping voices can swell independently. Both controls follow tempo changes and support seeking.
- Existing scores need no migration. The new fields require 0.2.0 or later. The release package includes the updated score schema and authoring guide.

## 0.1.2

Added crossfades on musical boundaries and optional layers that join a playing loop.
