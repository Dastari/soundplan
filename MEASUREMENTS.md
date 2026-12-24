# Measurements

## First thirteen scores · v0.1.0

All 13 examples have an editable, estimated note transcription and a separate, recorded performance. The recorded mode at full intensity closely matches the source PCM. The note-only versions remain approximations. The largest losses are in the evolving textures of Vast and Eerie. No listening approval is implied.

## Per-song comparison

The three pulse estimates in each cell are for the original MP3, notes and phrases. Other paired columns give notes then phrases. Level error is the mean absolute difference in half-second stereo RMS levels in dB. The last column compares the recorded mode to the uncompressed source after compensating for 72 frames of limiter latency.

| Score | Pulse BPM | Onset F1 | Chroma | Level error (dB) | Side/mid change (dB) | PCM SNR (dB) |
|---|---|---|---|---|---|---|
| 01-theme-piano | 158 / 158 / 162 | 0.845 / 0.964 | 0.908 / 1.000 | 1.435 / 0.017 | -4.317 / -0.000 | 93.22 |
| 02-theme-piano | 87 / 86 / 57 | 0.482 / 0.824 | 0.856 / 1.000 | 1.804 / 0.015 | 1.630 / 0.000 | 93.36 |
| 03-theme-development | 167 / 162 / 167 | 0.540 / 0.962 | 0.810 / 1.000 | 1.282 / 0.014 | 4.896 / 0.001 | 93.44 |
| 04-deep-space | 176 / 182 / 176 | 0.491 / 0.858 | 0.826 / 1.000 | 1.817 / 0.016 | -5.143 / -0.000 | 93.16 |
| 05-space-combat | 72 / 146 / 72 | 0.842 / 0.986 | 0.846 / 1.000 | 1.128 / 0.011 | -6.863 / -0.001 | 93.41 |
| 06-theme-finale | 100 / 50 / 100 | 0.790 / 0.980 | 0.862 / 1.000 | 1.135 / 0.015 | -7.327 / -0.002 | 93.38 |
| 07-main-theme | 100 / 100 / 100 | 0.773 / 0.979 | 0.845 / 1.000 | 1.200 / 0.015 | -2.588 / -0.001 | 93.38 |
| 10-scifi-a-vast | 130 / 109 / 130 | 0.716 / 0.799 | 0.836 / 1.000 | 3.711 / 0.009 | -9.503 / 0.000 | 93.36 |
| 11-scifi-b-pulse | 72 / 72 / 72 | 0.754 / 0.992 | 0.761 / 1.000 | 1.609 / 0.012 | -6.725 / -0.001 | 79.3 |
| 12-scifi-c-eerie | 167 / 167 / 167 | 0.274 / 0.883 | 0.640 / 1.000 | 6.345 / 0.013 | -8.680 / -0.000 | 93.04 |
| 13-question-synth | 80 / 80 / 80 | 0.812 / 0.965 | 0.794 / 1.000 | 1.465 / 0.007 | -8.289 / 0.000 | 93.27 |
| 14-return-synth | 95 / 97 / 95 | 0.626 / 0.994 | 0.901 / 1.000 | 0.957 / 0.012 | 2.563 / 0.000 | 93.24 |
| 15-relay-synth | 64 / 128 / 64 | 0.929 / 1.000 | 0.820 / 1.000 | 1.038 / 0.011 | -1.585 / -0.003 | 93.43 |

[Full measurements](comparison.csv) include level-curve correlations, pulse strength, original and rendered stereo width and changes in five spectral bands (20–120, 120–500, 500–2000, 2000–8000 and 8000–16000 Hz). Positive spectral changes indicate more energy. In note mode, 01–04 have brighter upper bands, 05–06 are narrower and 07 loses some low end. The 10 and 12 versions miss much of the high-frequency texture. The 11 and 13 versions exaggerate treble and lose width. The 14 version is a little wider and misses attacks. The 15 version loses midrange and the estimated pulse doubles. Ten rows across 03, 05 and 07 shift their nearest instrument root by more than four semitones.

### Method

Offline Chromium rendered 48 kHz stereo, 24-bit PCM. The note estimates come from Basic Pitch and transient detection, with Demucs separation for denser passages. The volume envelopes were fitted to the originals. These are in-sample measurements. Individual voices, exact fingering, voicing and pedal are uncertain. Grids are duration-compatible estimates, especially in rubato sections.

Run `python tools/compare.py references notes recorded > comparison.csv` with NumPy, SciPy and SoundFile. The inputs are the versioned 320 kb/s MP3s plus two directories of same-named WAVs without the version suffix, rendered with and without `--phrases`. The analysis omits the extra tracker release tail. It measures onset peaks in spectral flux at 10 ms intervals with 50 ms matching tolerance and uses the strongest autocorrelation lag as a pulse estimate. It can pick a harmonic or a different weak peak. In particular, 01 and 02 disagree even in recorded mode. Chroma is a cosine comparison of 12 pitch classes over 250 ms windows from 45 to 1800 Hz. It cannot establish note identity. The pitch and level errors exclude source windows below −55 dB. Stereo width is the side-to-mid energy ratio. Spectrum uses the mid signal. MP3 coding and the limiter delay affect onset detection.

For the independent PCM check, subtract the original stereo waveform from the phrase render shifted earlier by 72 frames, excluding the unmatched tail. The largest absolute difference in the overlapping samples was below 0.000048 on a ±1 scale. Pulse has four PCM16 layers and accumulates more rounding error. This result applies to 48 kHz, full intensity, one pass and the oversampled output. The original WAVs and comparison MP3s stay outside the checkout.

## Pulse transitions

The ten 14-second real-score renders in `npm run review` trigger at 0.19, 0.48, 0.96, 1.52, 1.64, 1.68, 2.25, 2.96, 3.29 and 3.40 seconds, then return five seconds later. They test the first section. A separate drum feed measures actual entry and release. All entries were within one sample of the target bar and the last drum samples were within five frames of their intended end. Maximum wait was 3.32 s at 144 BPM, under two bars. At the state changes the position matched the context clock within one frame. No tempo map is replaced.

The quietest stereo 20 ms window after startup was −35.82 dBFS (floor −60). The largest adjacent sample step within 2 ms of a grid change was 0.0355 (limit 0.36). The largest stereo level change in adjacent 200 ms windows was 8.42 dB (limit 10). The mono fold-down reached 13.24 dB at a natural attack, 1.42 dB above the same calm passage. The largest extra mono change over the calm control was 6.17 dB (limit 10). These checks flag gross gaps and jumps. They cannot prove that every join sounds natural.

A separate 90 second run with `--demo` requests combat at 17.62 s and calm at 61.23 s. It repeats bars 4 through 27 using a 24 ms crossfade. The adjacent 200 ms stereo level changes at the two joins were 0.38 and 3.52 dB. The render had zero clipped samples and a −4.53 dBFS sample peak. Rendering took 2.53 s excluding load and WAV export on this shared Linux host. Offline render time does not measure live CPU utilization.

Peak retained decoded data at 48 kHz was 73.4 MiB for recorded playback and 116.3 MiB for the independent note renderer. The note runs reported up to 28 simultaneous sampled voices and zero voice drops. Transient allocations, the optional reference player and audio graph overhead are extra. Budget for device sample rates and overlapping decks separately.

## Browser follow-up in v0.1.1

The ten transition tests passed in Chromium and Firefox. Firefox lacks offline suspend and received the state changes as scheduled events before rendering. The isolated drum feed caught an initial gain reset in that path. The fix explicitly restores the first automation value. Only Chromium measured playhead drift at suspension points. The real-time Chromium studio review passed. On this Linux host Firefox stayed suspended without an audio output and WebKit lacked required system libraries. No Safari result is claimed.

In a second 90-second demo run the largest difference from the earlier PCM output was one 24-bit quantization step. The full Chromium rendering command, including launch, load and file output, took 1.19 user CPU seconds and 0.34 system CPU seconds in 3.93 wall seconds. This measures the command and its accounted children, not game frame rate or an isolated audio thread.


## Nine more scores and zone changes · v0.1.2

All 22 examples now have both playback modes. The columns use the same definitions as above. The half-second windows omit the last 0.3 seconds of the long opening. The quiet station and drive edits use an MP3 of their own phrase render as the listening reference. They have no independent PCM comparison.

| Score | Pulse BPM | Onset F1 | Chroma | Level error (dB) | Side/mid change (dB) | PCM SNR (dB) |
|---|---|---|---|---|---|---|
| 06-theme-finale-v02b | 100 / 50 / 100 | 0.780 / 0.986 | 0.882 / 1.000 | 2.326 / 0.012 | -4.223 / -0.002 | 93.37 |
| 16-violin-synth | 146 / 87 / 146 | 0.560 / 0.937 | 0.873 / 1.000 | 2.795 / 0.012 | -4.801 / 0.000 | 93.27 |
| 17-string-harmonics | 162 / 57 / 162 | 0.481 / 0.897 | 0.775 / 1.000 | 12.730 / 0.013 | 4.988 / -0.001 | 93.17 |
| 18-classical-guitar | 65 / 68 / 65 | 0.656 / 0.881 | 0.850 / 1.000 | 4.852 / 0.019 | -11.658 / -0.000 | 93.23 |
| 19-riff-combat | 80 / 107 / 80 | 0.859 / 0.982 | 0.763 / 1.000 | 3.006 / 0.015 | -4.219 / -0.002 | 90.05 |
| 21-station | 80 / 162 / 80 | 0.745 / 0.906 | 0.656 / 1.000 | 4.970 / 0.011 | -14.517 / 0.000 | 93.34 |
| 21-station-quiet-v02 | 80 / 167 / 80 | 0.497 / 0.998 | 0.849 / 1.000 | 4.176 / 0.001 | -18.012 / -0.000 | — |
| 22-quantum | 50 / 50 / 50 | 0.797 / 0.969 | 0.834 / 1.000 | 2.288 / 0.008 | -5.863 / -0.001 | 93.36 |
| 22-quantum-v02 | 50 / 50 / 50 | 0.840 / 1.000 | 0.817 / 1.000 | 2.023 / 0.001 | 4.405 / -0.002 | — |

The note render of the long opening loses width. Violin and synth lose treble. Bowed harmonics have the largest level error and eight notes outside a four-semitone shift. The guitar patch uses a clean electric sample and misses the nylon sound. The combat and station transcriptions exaggerate the treble. Both drive versions lose some bass. The recorded layers preserve these timbres substantially better.

The 60-second station transition uses 65.9 MiB of decoded data. The quieter ship version uses 87.9 MiB, sharing the station recording. Both introduce percussion at 11.25 seconds and the guitar at 12 seconds, releasing at 40.5 seconds. Stereo level changes across 200 ms windows at the measured boundaries stayed below 9 dB.

The 90-second route loads three players with a combined 70.3 MiB of stereo PCM. Charge starts at 12 seconds, travel at 28.8 seconds and the arrival at 67.2 seconds. The new zone reaches full gain at 73.2 seconds. At the repeat and arrival boundary the adjacent-sample change peaked at 0.0225 and the 200 ms level change was 3.19 dB.

## 0.6.0 performance recipes

The [reproduction commands](COMPOSER.md#performance-recipes) use three existing public example transcriptions. The stock and recipe runs have identical pitch, velocity, attack time and duration lists. Both use the flat master and output protection. Each row compares a single measurement in dB with the corresponding performance. These values include sample choice, channel processing and the original transcription errors.

| Passage | Measurement | Reference | Stock | Recipe | Absolute gap |
| --- | --- | ---: | ---: | ---: | ---: |
| 06 B, 52.8–58.8 s | Rise | 2.88 | 4.67 | 4.07 | 1.19 |
| 06 B, 52.8–105.6 s | Rise | 3.32 | 4.29 | 2.87 | 0.45 |
| 18, first 6 s | Presence | −16.14 | −4.69 | −15.24 | 0.90 |
| 18, first 19 s | Presence | −20.34 | −6.46 | −21.87 | 1.53 |
| 03, 18–24 s | Treble | −48.36 | −43.36 | −48.71 | 0.35 |
| 06 B, complete | Rise | 4.35 | 5.46 | 4.91 | 0.56 |
| 06 B, complete | Presence | −11.55 | −12.38 | −12.36 | 0.81 |
| 06 B, complete | Treble | −25.95 | −26.95 | −26.57 | 0.62 |

The solo lead and band-only passes each had 96,000 silent stereo frames before entry. The full arrangement has a piano introduction there. In order of 06 B, 18 and 03, Chromium used 31, 9 and 20 peak simultaneous voices and 74,679,972, 25,940,032 and 95,628,860 decoded bytes. No steals, drops or clipped samples occurred. The three scores have 24, 10 and 3 notes shifted more than four semitones.

The guitar still sounds more detached than the reference. In the first six seconds of 18 the rise is 8.17 dB against 2.78 dB, despite the closer presence. In 03 the bowed texture differs and the presence gap is 3.36 dB. A full listening match would require further work on the transcriptions and isolated takes. The public examples cannot establish how a separate project's private scores sound.

## 0.7.1 opening and chamber passages

The same comparison now gives the following results. Each number is a level or level change in dB. The listening archive includes the isolated bows at mix gain.

| Passage | Measurement | Reference | 0.6.0 | 0.7.1 | Absolute gap |
| --- | --- | ---: | ---: | ---: | ---: |
| 18, first 6 s | Rise | 2.78 | 8.17 | 3.46 | 0.68 |
| 18, first 6 s | Presence | −16.14 | −15.24 | −13.92 | 2.22 |
| 18, first 19 s | Rise | 9.14 | 9.06 | 8.60 | 0.54 |
| 18, first 19 s | Presence | −20.34 | −21.87 | −20.55 | 0.21 |
| 03, 18–24 s | Rise | 4.27 | 3.39 | 5.32 | 1.05 |
| 03, 18–24 s | Presence | −18.69 | −15.33 | −17.69 | 1.00 |
| 03, 18–24 s | Treble | −48.36 | −48.71 | −50.99 | 2.63 |

The low guitar note carries across the gap after the fourth contact. The plucks still sound brighter than the original. In the chamber passage the low bows have more body and a shorter tail. The change of bow remains audible in isolation. Chromium used 9 and 19 voices at peak respectively, with 26,611,384 and 94,221,500 bytes of decoded audio. Neither render dropped, stole or clipped a voice.
