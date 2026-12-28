import { automate } from './curves.js';
import { inserts } from './inserts.js';
import { beatOf, conduct, followBeat, Master, type Beat, type Stage } from './master.js';
import { liveNote, type CompiledChannel, type CompiledSong, type ScheduledVoice } from './sequencer.js';
import { SampleBank } from './sample-bank.js';
import type { Instrument, RowEffects } from './types.js';
import { seatVoice, SILENT, touch, type LiveVoice, type Place } from './voice.js';

/**
 * Web Audio rendering for tracker songs: a shared effects mixer (hall reverb,
 * stereo chorus, ping-pong echo, gentle glue compression) and per-song decks whose
 * channel strips host the note voices. Everything is deterministic — noise and
 * impulse responses come from seeded generators — and built from native nodes so
 * the per-note CPU cost stays small on phones and iPads.
 */

const MIDDLE_C_HZ = 261.63;
const DEFAULT_REVERB_RETURN = 0.9;
const DEFAULT_DELAY_BEATS = 0.75;
const DEFAULT_DELAY_FEEDBACK = 0.32;

function seededNoise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x80000000 - 1;
  };
}

/** Algorithmic stereo hall: early reflections, then decorrelated noise whose highs decay faster than lows. */
export function createReverbImpulse(context: BaseAudioContext, seconds = 2.8, seed = 0x0c3a11a): AudioBuffer {
  const rate = context.sampleRate;
  const length = Math.max(1, Math.floor(rate * seconds));
  const buffer = context.createBuffer(2, length, rate);
  const preDelay = Math.floor(rate * 0.018);
  const early = [
    [0.007, 0.5],
    [0.011, 0.42],
    [0.017, 0.36],
    [0.023, 0.3],
    [0.031, 0.24],
    [0.041, 0.18],
  ] as const;
  for (let channel = 0; channel < 2; channel += 1) {
    const samples = buffer.getChannelData(channel);
    const random = seededNoise(seed + channel * 0x9e3779b9);
    let smoothed = 0;
    for (let index = preDelay; index < length; index += 1) {
      const t = (index - preDelay) / rate;
      const progress = t / seconds;
      // One-pole low-pass whose smoothing grows with time: bright onset, dark tail.
      const damping = 0.15 + 0.8 * Math.min(1, progress * 1.4);
      smoothed += (1 - damping) * (random() - smoothed);
      const fadeIn = Math.min(1, t / 0.03);
      samples[index] = smoothed * Math.exp(-6.9 * progress) * fadeIn;
    }
    for (const [time, gain] of early) {
      const offset = Math.floor(rate * (time + (channel === 0 ? 0 : 0.0023)));
      if (offset < length) samples[offset] = (samples[offset] ?? 0) + gain * (channel === 0 ? 1 : -1);
    }
  }
  return buffer;
}

export function createNoiseBuffer(context: BaseAudioContext, seconds = 2, seed = 0x5eed): AudioBuffer {
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  const random = seededNoise(seed);
  for (let index = 0; index < length; index += 1) samples[index] = random();
  return buffer;
}

export interface MusicMixerInputs {
  readonly dry: AudioNode;
  readonly reverb: AudioNode;
  readonly chorus: AudioNode;
  readonly delay: AudioNode;
}

export class MusicMixer {
  readonly inputs: MusicMixerInputs;
  readonly noise: AudioBuffer;
  /** Where the chains of the songs take their turns. */
  readonly master: Master;
  private readonly reverbReturn: GainNode;
  private readonly delayLeft: DelayNode;
  private readonly delayRight: DelayNode;
  private readonly delayFeedback: GainNode;
  private readonly modulators: OscillatorNode[] = [];

  constructor(
    readonly context: BaseAudioContext,
    destination: AudioNode,
    readonly samples = new SampleBank(),
    roomSeconds: number | AudioBuffer = 2.8,
    /** Use flat for calibrated samples or an external mastering chain. */
    master: 'standard' | 'flat' = 'standard',
  ) {
    const bus = context.createGain();
    const dry = context.createGain();
    dry.connect(bus);

    const reverbIn = context.createGain();
    const convolver = context.createConvolver();
    convolver.buffer =
      typeof roomSeconds === 'number' ? createReverbImpulse(context, roomSeconds) : roomSeconds;
    this.reverbReturn = context.createGain();
    this.reverbReturn.gain.value = DEFAULT_REVERB_RETURN;
    const warmth = context.createBiquadFilter();
    warmth.type = 'highpass';
    warmth.frequency.value = 165;
    reverbIn.connect(convolver).connect(warmth).connect(this.reverbReturn).connect(bus);

    // Two short modulated delays panned apart: classic ensemble chorus.
    const chorusIn = context.createGain();
    const chorusReturn = context.createGain();
    chorusReturn.gain.value = 0.7;
    for (const [base, rate, depth, pan] of [
      [0.012, 0.23, 0.0025, -1],
      [0.019, 0.31, 0.003, 1],
    ] as const) {
      const delay = context.createDelay(0.05);
      delay.delayTime.value = base;
      const lfo = context.createOscillator();
      lfo.frequency.value = rate;
      const lfoDepth = context.createGain();
      lfoDepth.gain.value = depth;
      lfo.connect(lfoDepth).connect(delay.delayTime);
      lfo.start();
      this.modulators.push(lfo);
      const panner = context.createStereoPanner();
      panner.pan.value = pan;
      chorusIn.connect(delay).connect(panner).connect(chorusReturn);
    }
    chorusReturn.connect(bus);

    // Ping-pong echo with a darkening feedback path; a little of it lands in the hall.
    const delayIn = context.createGain();
    const delayHighpass = context.createBiquadFilter();
    delayHighpass.type = 'highpass';
    delayHighpass.frequency.value = 280;
    this.delayLeft = context.createDelay(4);
    this.delayRight = context.createDelay(4);
    this.delayFeedback = context.createGain();
    this.delayFeedback.gain.value = DEFAULT_DELAY_FEEDBACK;
    const feedbackTone = context.createBiquadFilter();
    feedbackTone.type = 'lowpass';
    feedbackTone.frequency.value = 2600;
    const leftPan = context.createStereoPanner();
    leftPan.pan.value = -0.65;
    const rightPan = context.createStereoPanner();
    rightPan.pan.value = 0.65;
    const delayReturn = context.createGain();
    delayReturn.gain.value = 0.55;
    delayIn.connect(delayHighpass).connect(this.delayLeft);
    this.delayLeft.connect(leftPan).connect(delayReturn);
    this.delayLeft.connect(this.delayRight);
    this.delayRight.connect(rightPan).connect(delayReturn);
    this.delayRight.connect(this.delayFeedback).connect(feedbackTone).connect(this.delayLeft);
    delayReturn.connect(bus);
    const echoSpace = context.createGain();
    echoSpace.gain.value = 0.3;
    delayReturn.connect(echoSpace).connect(reverbIn);

    if (master === 'flat') {
      this.master = new Master(context, bus, destination);
    } else {
      // Tame saw fizz, then glue the mix with slow, gentle compression.
      const air = context.createBiquadFilter();
      air.type = 'highshelf';
      air.frequency.value = 7500;
      air.gain.value = -3;
      // Clear sub-rumble that only muddies small speakers.
      const rumble = context.createBiquadFilter();
      rumble.type = 'highpass';
      rumble.frequency.value = 45;
      rumble.Q.value = 0.6;
      const glue = context.createDynamicsCompressor();
      glue.threshold.value = -20;
      glue.knee.value = 14;
      glue.ratio.value = 2.5;
      glue.attack.value = 0.025;
      glue.release.value = 0.3;
      const makeup = context.createGain();
      makeup.gain.value = 1.2;
      bus.connect(rumble).connect(air).connect(glue).connect(makeup);
      this.master = new Master(context, makeup, destination);
    }

    this.inputs = { dry, reverb: reverbIn, chorus: chorusIn, delay: delayIn };
    this.noise = createNoiseBuffer(context);
    this.configure(null);
  }

  /** Apply a song's tempo-synced echo and reverb level. */
  configure(song: CompiledSong | null): void {
    const fx = song?.source.fx;
    const beatSeconds = song ? 60 / song.source.bpm : 0.75;
    const delaySeconds = Math.min(3.9, beatSeconds * (fx?.delayBeats ?? DEFAULT_DELAY_BEATS));
    const now = this.context.currentTime;
    this.delayLeft.delayTime.setTargetAtTime(delaySeconds, now, 0.05);
    this.delayRight.delayTime.setTargetAtTime(delaySeconds, now, 0.05);
    this.delayFeedback.gain.setTargetAtTime(
      Math.max(0, Math.min(0.7, fx?.delayFeedback ?? DEFAULT_DELAY_FEEDBACK)),
      now,
      0.05,
    );
    this.reverbReturn.gain.setTargetAtTime(
      Math.max(0, Math.min(1.5, fx?.reverb ?? DEFAULT_REVERB_RETURN)),
      now,
      0.05,
    );
  }

  createDeck(song: CompiledSong): MusicDeck {
    this.configure(song);
    return new MusicDeck(this, song);
  }

  dispose(): void {
    for (const modulator of this.modulators) {
      try {
        modulator.stop();
      } catch {
        /* Already stopped. */
      }
    }
  }
}

interface ChannelStrip {
  readonly monitor: GainNode;
  readonly params: Map<string, AudioParam>;
  /** Level of the channel, before its inserts. */
  readonly level: AudioParam;
  readonly input: AudioNode;
  readonly place: Place;
  readonly lfo: OscillatorNode | null;
}

/** One playing song: channel strips plus four identical fade gains (dry and each send). */
export class MusicDeck {
  private readonly fades: readonly GainNode[];
  private readonly strips: readonly ChannelStrip[];
  private readonly sources = new Set<AudioScheduledSourceNode>();
  private disposed = false;
  /** Live notes go round the takes of their channel, as written ones do. */
  private readonly takes = new Map<number, number>();
  private readonly beat: Beat;
  private readonly stage: Stage | undefined;
  /** Every parameter that can be automated, at the value of the score. */
  private readonly rest: ReadonlyMap<AudioParam, number>;
  /** The time up to which automation is written. */
  private written = -1;
  private readonly ducks: { gain: AudioParam; trigger: number; depth: number }[] = [];

  constructor(
    private readonly mixer: MusicMixer,
    readonly song: CompiledSong,
  ) {
    const context = mixer.context;
    const { dry, reverb, chorus, delay } = mixer.inputs;
    const beat = (this.beat = beatOf(song));
    this.stage = mixer.master.stage(song);
    const fades = [dry, reverb, chorus, delay].map((destination) => {
      const fade = context.createGain();
      fade.gain.value = 0;
      fade.connect(destination);
      return fade;
    });
    this.fades = fades;
    const [dryFade, reverbFade, chorusFade, delayFade] = fades as [GainNode, GainNode, GainNode, GainNode];
    const buses = new Map<string, GainNode>();
    for (const [name, def] of Object.entries(song.source.buses ?? {})) {
      const input = context.createGain(),
        gate = context.createGain();
      input.gain.value = def.gain;
      inserts(context, input, def.inserts, undefined, this.sources, beat).connect(gate).connect(dryFade);
      if (def.duckBy !== undefined)
        this.ducks.push({ gain: gate.gain, trigger: def.duckBy, depth: def.depth ?? 0.4 });
      buses.set(name, input);
    }
    const spread = mixer.samples.spread(song);
    this.strips = song.channels.map((channel, index) => {
      const input = context.createGain();
      input.gain.value = song.source.channels[index]?.layer ? 0 : channel.level;
      const def = song.source.channels[index]!;
      const seats = spread.has(index)
        ? seatVoices(context, input, channel.pan, !!def.automation?.pan, spread.get(index)!, this.sources)
        : undefined;
      const place = seats?.place ?? seatVoice(context, input);
      let panner: AudioNode, position: AudioParam;
      if (seats) [panner, position] = [seats.output, seats.pan];
      else {
        const node = context.createStereoPanner();
        node.pan.value = channel.pan;
        [panner, position] = [node, node.pan];
      }
      const monitor = context.createGain(),
        volume = context.createGain();
      const params = new Map([
        ['volume', volume.gain],
        ['pan', position],
      ]);
      const main = inserts(context, input, def.inserts, params, this.sources, beat);
      if (def.parallel) {
        const { mix, inserts: chain } = def.parallel;
        if (!(Number.isFinite(mix) && mix >= 0 && mix <= 1)) throw Error('Invalid parallel mix');
        const dry = context.createGain(),
          wet = context.createGain();
        dry.gain.value = 1 - mix;
        wet.gain.value = mix;
        main.connect(dry).connect(volume);
        inserts(context, input, chain, undefined, this.sources, beat).connect(wet).connect(volume);
      } else main.connect(volume);
      volume
        .connect(monitor)
        .connect(panner)
        .connect(buses.get(def.bus ?? '') ?? dryFade);
      for (const [amount, fade] of [
        [channel.sends.reverb, reverbFade],
        [channel.sends.chorus, chorusFade],
        [channel.sends.delay, delayFade],
      ] as const) {
        const key = fade === reverbFade ? 'reverb' : fade === chorusFade ? 'chorus' : 'delay';
        if (amount <= 0 && !def.automation?.[key]) continue;
        const send = context.createGain();
        const dry = channel.sample && ['drum', 'timpani', 'shortBasses', 'spiccato'].includes(channel.sample);
        send.gain.value = fade === reverbFade && dry ? amount * 0.35 : amount;
        params.set(key, send.gain);
        panner.connect(send).connect(fade);
      }
      let lfo: OscillatorNode | null = null;
      if (!channel.sample && channel.instrument.vibrato) {
        lfo = context.createOscillator();
        lfo.frequency.value = channel.instrument.vibrato.rateHz;
        lfo.start();
      }
      return { input: seats?.home ?? input, level: input.gain, place, lfo, monitor, params };
    });
    const lanes = [...this.strips, ...(this.stage ? [this.stage] : [])];
    this.rest = new Map(
      lanes.flatMap(({ params }) => [...params.values()].map((p) => [p, p.value] as const)),
    );
  }

  /** Post-insert pre-pan tap for a meter. */
  tap(index: number) {
    return this.strips[index]!.monitor;
  }
  audible(index: number, enabled: boolean) {
    this.tap(index).gain.setTargetAtTime(enabled ? 1 : 0, this.mixer.context.currentTime, 0.006);
  }
  /**
   * Write the automation of the song from a step on. Give `seconds` to write only the next stretch, for a
   * scheduler that calls this again where the stretch ends and so can take in edits and loops of its own.
   */
  automate(at: number, fromStep = 0, seconds = Infinity) {
    const { song, beat, stage } = this;
    const from = song.secondsAt(fromStep),
      until = from + seconds;
    const rest = seconds < Infinity ? this.rest : undefined;
    // Start exactly where the last stretch ended. A hair earlier, its final ramps would lose their start.
    if (Math.abs(at - this.written) < 1e-4) at = this.written;
    this.written = at + until - from;
    this.strips.forEach(({ params }, i) =>
      automate(params, song.source.channels[i]!.automation, song, from, at, until, ' on channel ' + i, rest),
    );
    followBeat(beat, song, from, at, until);
    if (stage) conduct(stage, song.source.master?.automation, song, from, at, until, ' on the master', rest);
  }

  /** Ramp the whole deck (dry and effect sends) to `value` over `seconds` starting at `at`. */
  fadeTo(value: number, seconds: number, at = this.mixer.context.currentTime, from?: number): void {
    if (value > 0) this.mixer.master.lead(this.stage, at, seconds);
    for (const fade of this.fades) {
      fade.gain.cancelScheduledValues(at);
      fade.gain.setValueAtTime(from ?? fade.gain.value, at);
      fade.gain.linearRampToValueAtTime(value, at + Math.max(0.001, seconds));
    }
  }

  /** One beat of smoothing on the same transport, before all sends. */
  setIntensity(level: number, at: number, beatSeconds: number, replace = false): void {
    this.strips.forEach(({ level: gain }, index) => {
      const threshold = this.song.source.channels[index]!.layer;
      if (!threshold) return;
      if (replace) gain.cancelScheduledValues(at);
      gain.setTargetAtTime(level >= threshold ? this.song.channels[index]!.level : 0, at, beatSeconds / 5);
    });
  }

  /**
   * Play a note that sounds until `off`, through the strip of a channel. Call `bank.prepareLive` with
   * the instrument first. Effects that need a written length are not accepted.
   */
  noteOn(
    channel: number,
    midi: number,
    velocity = 0.8,
    effects?: RowEffects,
    at = this.mixer.context.currentTime,
  ): LiveVoice {
    const take = (this.takes.get(channel) ?? 0) + 1;
    const note = liveNote(this.song, channel, midi, velocity, effects, take);
    this.takes.set(channel, take);
    const voice = {
      ...{ note, channel: this.song.channels[channel]!, velocity },
      ...{ start: at, duration: Infinity, resumed: false },
    };
    const live = this.playVoice(voice) ?? SILENT;
    return {
      bend: (...args) => this.disposed || live.bend(...args),
      level: (...args) => this.disposed || live.level(...args),
      off: (...args) => this.disposed || live.off(...args),
    };
  }

  /** Schedule a voice. One with an endless duration returns its controls. */
  playVoice(voice: ScheduledVoice): LiveVoice | void {
    if (this.disposed) return;
    const index = this.song.channels.indexOf(voice.channel);
    const strip = this.strips[index];
    if (!strip) return;
    for (const d of this.ducks)
      if (d.trigger === index) {
        d.gain.setTargetAtTime(Math.max(0, 1 - d.depth * voice.velocity), voice.start, 0.005);
        d.gain.setTargetAtTime(1, voice.start + 0.055, 0.09);
      }
    if (voice.channel.sample) {
      const { samples, context } = this.mixer;
      if (voice.duration === Infinity)
        return samples.hold(context, voice, strip.input, this.sources, strip.place);
      samples.play(context, voice, strip.input, this.sources, strip.place);
      return;
    }
    return playInstrumentVoice(
      this.mixer.context,
      this.mixer.noise,
      voice.channel,
      voice,
      strip,
      this.sources,
    );
  }

  /** Stop every voice and release the deck's nodes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        /* Already ended. */
      }
    }
    this.mixer.master.drop(this.stage);
    this.mixer.samples.release(this.sources);
    this.sources.clear();
    for (const strip of this.strips) {
      if (strip.lfo) {
        try {
          strip.lfo.stop();
        } catch {
          /* Already stopped. */
        }
      }
      strip.input.disconnect();
    }
    for (const fade of this.fades) fade.disconnect();
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/**
 * Seats for the voices of one channel, for when a note or a take has a stereo position of its own.
 * Every voice then takes its place before the inserts, which keep their working level. Voices without
 * a position share one seat at the channel's, so they need no node and sound as on any other channel.
 */
function seatVoices(
  context: BaseAudioContext,
  strip: AudioNode,
  pan: number,
  moves: boolean,
  stereo: boolean,
  sources: Set<AudioScheduledSourceNode>,
) {
  // A mono voice loses 3 dB in a panner. Give that back for the inserts and take it away behind them.
  const work = context.createGain(),
    output = context.createGain();
  work.gain.value = stereo ? 1 : Math.SQRT2;
  output.gain.value = stereo ? 1 : Math.SQRT1_2;
  work.connect(strip);
  const home = context.createStereoPanner();
  home.pan.value = pan;
  home.connect(work);
  if (!moves) {
    const place = seatVoice(context, work);
    return {
      home,
      output,
      pan: home.pan,
      place: (own: number) => place(Math.max(-1, Math.min(1, pan + own))),
    };
  }
  // Automation moves the channel, and every voice with it.
  const centre = context.createConstantSource();
  centre.offset.value = pan;
  centre.start();
  sources.add(centre);
  home.pan.value = 0;
  centre.connect(home.pan);
  return { home, output, pan: centre.offset, place: seatVoice(context, work, centre) };
}

/** Build and schedule one note voice. Exported for offline rendering and tests. */
export function playInstrumentVoice(
  context: BaseAudioContext,
  noise: AudioBuffer,
  channel: CompiledChannel,
  voice: ScheduledVoice,
  strip: { readonly input: AudioNode; readonly place?: Place; readonly lfo: OscillatorNode | null },
  sources: Set<AudioScheduledSourceNode>,
): LiveVoice | void {
  const live = voice.duration === Infinity;
  const instrument: Instrument = channel.instrument;
  const { amp, filter: filterSpec } = instrument;
  const start = voice.start;
  const frequency = voice.note.frequency;
  const velocity = clamp(voice.velocity, 0, 1);
  const peak = instrument.gain * (1 - instrument.velocity * (1 - velocity));
  const attack = voice.resumed ? Math.max(amp.attack, 0.3) : amp.attack;
  const heldUntil = start + (instrument.oneShot ? attack + amp.decay : Math.max(0.02, voice.duration));
  const attackEnd = Math.min(start + attack, heldUntil);
  const attackPeak = attack > 0 ? peak * Math.min(1, (attackEnd - start) / attack) : peak;
  const stopAt = heldUntil + amp.release * 1.6 + 0.05;

  const output = context.createGain();
  output.gain.value = 0;
  output.gain.setValueAtTime(0, start);
  output.gain.linearRampToValueAtTime(attackPeak, attackEnd);
  if (heldUntil > attackEnd)
    output.gain.setTargetAtTime(peak * amp.sustain, attackEnd, Math.max(0.001, amp.decay / 4));
  const fall = (at: number) => output.gain.setTargetAtTime(0, at, Math.max(0.001, amp.release / 4));
  if (heldUntil < Infinity) fall(heldUntil);
  const hand = live ? touch(context, start, sources) : undefined;
  if (hand) output.connect(hand.output);
  const sound = hand?.output ?? output;
  const fx = voice.note.effects;
  const seat = fx?.pan ? (strip.place ?? seatVoice(context, strip.input))(fx.pan) : undefined;
  const destination = seat?.input ?? strip.input;
  if (fx?.endVolume !== undefined) {
    const expression = context.createGain();
    expression.gain.setValueAtTime(1, start);
    expression.gain.linearRampToValueAtTime(fx.endVolume, heldUntil);
    sound.connect(expression).connect(destination);
  } else sound.connect(destination);

  const filter = context.createBiquadFilter();
  filter.type = filterSpec.type;
  filter.Q.value = filterSpec.q;
  const nyquistSafe = context.sampleRate * 0.45;
  const restingCutoff = clamp(
    filterSpec.cutoffHz *
      2 ** (filterSpec.keyTrack * Math.log2(frequency / MIDDLE_C_HZ)) *
      2 ** (-filterSpec.velocityOctaves * (1 - velocity)),
    40,
    nyquistSafe,
  );
  filter.frequency.setValueAtTime(clamp(restingCutoff * 2 ** filterSpec.envOctaves, 40, nyquistSafe), start);
  if (filterSpec.envOctaves !== 0)
    filter.frequency.setTargetAtTime(restingCutoff, start, Math.max(0.001, filterSpec.envDecay / 3));
  filter.connect(output);

  let vibrato: GainNode | null = null;
  if (instrument.vibrato && strip.lfo && !voice.resumed) {
    vibrato = context.createGain();
    const onset = start + instrument.vibrato.delay;
    vibrato.gain.setValueAtTime(0, start);
    vibrato.gain.setValueAtTime(0, onset);
    vibrato.gain.linearRampToValueAtTime(instrument.vibrato.depthCents, onset + 0.5);
    strip.lfo.connect(vibrato);
  }

  const layers = instrument.oscillators;
  const totalGain = layers.reduce((sum, layer) => sum + (layer.gain ?? 1), 0) || 1;
  const voiceSources: AudioScheduledSourceNode[] = hand ? [hand.cents] : [];
  if (filterSpec.lfo) {
    const lfo = context.createOscillator(),
      amount = context.createGain();
    lfo.type = filterSpec.lfo.wave ?? 'sine';
    lfo.frequency.value = filterSpec.lfo.rateHz;
    amount.gain.value = filterSpec.lfo.cents;
    lfo.connect(amount).connect(filter.detune);
    lfo.start(start);
    voiceSources.push(lfo);
  }
  for (const layer of layers) {
    const frames = layer.table ?? [null];
    for (const [frame, harmonics] of frames.entries()) {
      const oscillator = context.createOscillator();
      if (harmonics) {
        const imag = Float32Array.of(0, ...harmonics);
        oscillator.setPeriodicWave(context.createPeriodicWave(new Float32Array(imag.length), imag));
      } else oscillator.type = layer.wave;
      const layerFrequency = clamp(frequency * (layer.ratio ?? 1), 1, nyquistSafe);
      if (instrument.pitchDrop && !voice.resumed) {
        oscillator.frequency.setValueAtTime(
          clamp(layerFrequency * 2 ** (instrument.pitchDrop.cents / 1200), 1, nyquistSafe),
          start,
        );
        oscillator.frequency.exponentialRampToValueAtTime(
          layerFrequency,
          start + Math.max(0.001, instrument.pitchDrop.seconds),
        );
      } else {
        oscillator.frequency.setValueAtTime(layerFrequency, start);
      }
      const tuning = layer.detuneCents ?? 0;
      oscillator.detune.setValueAtTime(tuning + (fx?.bendCents ?? 0), start);
      if (fx?.bendCents)
        oscillator.detune.linearRampToValueAtTime(tuning, start + Math.min(0.33, voice.duration * 0.43));
      if (fx?.slideCents) oscillator.detune.linearRampToValueAtTime(tuning + fx.slideCents, heldUntil);
      if (vibrato) vibrato.connect(oscillator.detune);
      hand?.cents.connect(oscillator.detune);
      const gain = context.createGain();
      const level = (layer.gain ?? 1) / totalGain;
      gain.gain.setValueAtTime(level, start);
      if (layer.decay !== undefined) gain.gain.setTargetAtTime(0, start, Math.max(0.001, layer.decay / 4));
      if (layer.fm) {
        const mod = context.createOscillator(),
          index = context.createGain();
        const modHz = Math.min(nyquistSafe, layerFrequency * layer.fm.ratio);
        mod.frequency.value = modHz;
        index.gain.setValueAtTime(layer.fm.index * modHz * velocity, start);
        index.gain.setTargetAtTime(0, start, layer.fm.decay / 3);
        mod.connect(index).connect(oscillator.frequency);
        hand?.cents.connect(mod.detune);
        mod.start(start);
        voiceSources.push(mod);
      }
      if (frames.length > 1) {
        const scan = context.createGain();
        const n = frames.length,
          rate = clamp(layer.scanHz ?? 0.25, 0.01, 10);
        const step = 1 / (rate * n);
        scan.gain.setValueAtTime(frame === 0 ? 1 : 0, start);
        // A key held for longer than a minute stays on its last frame.
        for (let k = 1; k <= Math.ceil(Math.min(60, stopAt - start) / step); k++)
          scan.gain.linearRampToValueAtTime(k % n === frame ? 1 : 0, start + k * step);
        oscillator.connect(scan).connect(gain);
      } else oscillator.connect(gain);
      if (layer.pan !== undefined && layer.pan !== 0) {
        const panner = context.createStereoPanner();
        panner.pan.value = clamp(layer.pan, -1, 1);
        gain.connect(panner).connect(filter);
      } else {
        gain.connect(filter);
      }
      oscillator.start(start);
      voiceSources.push(oscillator);
    }
  }

  if (instrument.noise && instrument.noise.gain > 0) {
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    const band = context.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = clamp(instrument.noise.filterHz, 40, nyquistSafe);
    band.Q.value = instrument.noise.q;
    const noiseGain = context.createGain();
    noiseGain.gain.setValueAtTime(instrument.noise.gain, start);
    if (instrument.noise.decay > 0) noiseGain.gain.setTargetAtTime(0, start, instrument.noise.decay / 4);
    source.connect(band).connect(noiseGain).connect(filter);
    // Deterministic read offset so repeated notes do not share an identical noise grain.
    const offset =
      ((voice.note.step * 0.137 + voice.note.midi * 0.071) % 1) * Math.max(0, noise.duration - 0.5);
    source.start(start, offset);
    voiceSources.push(source);
  }

  for (const source of voiceSources) {
    if (stopAt < Infinity) source.stop(stopAt);
    sources.add(source);
  }
  const last = voiceSources.at(-1);
  if (!last) return;
  last.addEventListener(
    'ended',
    () => {
      for (const source of voiceSources) sources.delete(source);
      if (vibrato && strip.lfo) {
        try {
          strip.lfo.disconnect(vibrato);
        } catch {
          /* Already disconnected. */
        }
      }
      output.disconnect();
      hand?.output.disconnect();
      seat?.leave();
    },
    { once: true },
  );
  if (!hand) return;
  let down = heldUntil === Infinity;
  return {
    bend: hand.bend,
    level: hand.level,
    off(at = context.currentTime) {
      if (!down) return;
      down = false;
      const t = Math.max(start + 0.001, at);
      if (t < attackEnd) {
        output.gain.cancelScheduledValues(t);
        output.gain.linearRampToValueAtTime((peak * (t - start)) / attack, t);
      }
      fall(t);
      for (const source of voiceSources) source.stop(t + amp.release * 1.6 + 0.05);
    },
  };
}
