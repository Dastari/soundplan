import { MusicMixer, type MusicDeck } from './music-synth.js';
import { SampleBank } from './sample-bank.js';
import { Sequencer, compileSong, type CompiledSong } from './sequencer.js';
import { decodeClip } from './decode.js';
import { inserts } from './inserts.js';
import { beatOf, conduct, Master, type Beat, type Stage } from './master.js';
import type { PhraseClip, PhraseLayer, SongSource } from './types.js';

type Layer = {
  def: PhraseLayer;
  input: GainNode;
  tap: GainNode;
  level: AudioParam;
  low?: AudioParam;
  high?: AudioParam;
  gate: AudioParam;
  params: Map<string, AudioParam>;
  beat: Beat;
};
/** A streamed clip waiting for its decoded audio. */
type Job = { file: string; at: number; end: number; start: (joining?: boolean) => void };
type Repeat = { entry: number; exit: number };
/** A section by its name, for example the part of a story that belongs to one line of a conversation. */
function named(score: SongSource, name: string) {
  const section = score.sections?.find((s) => s.name === name);
  if (!section) throw Error('Unknown section ' + name);
  return section;
}
const clamp = (v: number) => Math.max(0, Math.min(1, v));
export const PCM_BUDGET = 96 * 1024 * 1024;

/** Phrase heads are on the same analytical clock as note channels. */
export function boundary(song: CompiledSong, seconds: number, rule: PhraseLayer['quantize']) {
  const step = song.stepAt(seconds);
  const bar = Math.min(
    song.barSteps.length - 2,
    Math.max(
      0,
      song.barSteps.findLastIndex((v) => v <= step + 1e-7),
    ),
  );
  const start = song.barSteps[bar]!,
    beat = song.beatAt(start);
  const next =
    rule === 'beat'
      ? start + (Math.floor((step - start) / beat + 1e-7) + 1) * beat
      : song.barSteps[
          Math.min(song.source.loopBars, rule === 'bar' ? bar + 1 : (Math.floor(bar / 2) + 1) * 2)
        ]!;
  return song.secondsAt(Math.min(next, song.lengthSteps));
}

/** The performance of a clip heard on a given pass of the repeat. */
export function phraseTake(clip: PhraseClip, pass: number) {
  const n = pass % (1 + (clip.takes?.length ?? 0));
  const take = n ? clip.takes![n - 1]! : clip;
  return { file: take.file, offset: take.offset ?? 0, gain: take.gain ?? 1 };
}
function checkClip(song: CompiledSong, clip: PhraseClip) {
  if (!(clip.step >= 0 && clip.step < song.lengthSteps && clip.frames > 0 && (clip.join ?? 0) >= 0))
    throw Error('Invalid phrase ' + clip.file);
  for (let i = 0; i <= (clip.takes?.length ?? 0); i++) {
    const take = phraseTake(clip, i);
    if (!(take.offset >= 0 && take.gain >= 0)) throw Error('Invalid phrase ' + take.file);
    if (take.offset < (clip.join ?? 0) - 1e-9) throw Error('Missing lead-in for the join in ' + take.file);
  }
}
const clipFiles = (clip: PhraseClip) => [clip.file, ...(clip.takes ?? []).map((t) => t.file)];

/** One transport. Changes of state never replace its sources or reset the playhead. */
export class Player {
  private song?: CompiledSong;
  private buffers = new Map<string, AudioBuffer>();
  private layers: Layer[] = [];
  private sources = new Set<AudioScheduledSourceNode>();
  private gain: GainNode;
  private fader: GainNode;
  private master: Master;
  private stage?: Stage;
  private fadeInEnd = 0;
  private fadeTimer?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  private start = 0;
  private beginsAt = 0;
  private repeat?: Repeat;
  private end = 0;
  private pass = 0;
  private playing = false;
  private generation = 0;
  private intensity = 1;
  private holdUntil = 0;
  private duckUntil = 0;
  private overlay?: CompiledSong;
  private mixer?: MusicMixer;
  private deck?: MusicDeck;
  private sequences: { seq: Sequencer; until: number }[] = [];
  private pending = new Map<AudioParam, { from: number; to: number; t: number; end: number }[]>();
  bytes = 0;
  /** Streamed clips that started late or could not be loaded. */
  missed = 0;
  private ahead?: number;
  private jobs: Job[] = [];
  private deferred = new Set<number>();
  private waiting = new Map<Layer, Job[]>();
  private preparing = new Map<number, Promise<void>>();
  private raw = new Map<string, ArrayBuffer>();
  private decoding = new Map<string, Promise<void>>();
  private sounding = new Map<string, number>();
  constructor(
    private context: BaseAudioContext,
    output: AudioNode,
    private resolve: (file: string) => string,
    private budget = PCM_BUDGET,
    private bank = new SampleBank(),
  ) {
    this.gain = context.createGain();
    this.fader = context.createGain();
    this.master = new Master(context, this.gain, this.fader);
    this.fader.connect(output);
  }
  /**
   * With `ahead`, phrases are decoded that many seconds before they sound and released afterwards,
   * so the PCM budget covers a window of the score instead of all of it.
   * `from` is the playback position to prepare for, or `section` the name of a section.
   */
  async load(
    score: SongSource,
    options: { ahead?: number; from?: number; section?: string; deferLayers?: readonly number[] } = {},
  ) {
    const { ahead } = options;
    if (ahead !== undefined && !(ahead >= 1 && Number.isFinite(ahead)))
      throw Error('Expected at least one second ahead');
    this.stop();
    this.ahead = ahead;
    this.missed = 0;
    if (score !== this.song?.source) this.raw.clear();
    this.song = undefined;
    this.overlay = undefined;
    const gen = this.generation;
    const song = compileSong(score);
    const from =
      options.from ??
      (options.section === undefined
        ? 0
        : song.secondsAt(song.barSteps[named(score, options.section).entry]!));
    const files = new Set<string>();
    for (const s of score.sections ?? []) {
      if (
        !Number.isInteger(s.entry) ||
        !Number.isInteger(s.exit) ||
        s.exit <= s.entry ||
        s.entry < 0 ||
        s.exit > score.loopBars ||
        (s.hold !== undefined && !(Number.isInteger(s.hold) && s.hold >= s.entry && s.hold < s.exit))
      )
        throw Error('Invalid section ' + s.name);
      const tr = s.transition;
      if ((tr?.leadBeats ?? 0) < 0 || (tr?.holdSeconds ?? 0) < 0) throw Error('Invalid transition ' + s.name);
      if (tr?.accent && !score.stingers?.[tr.accent]) throw Error('Missing accent ' + tr.accent);
      for (const [name, d] of Object.entries(tr?.release ?? {}))
        if (!score.recording?.some((l) => l.name === name) || !(d.delayBeats >= 0 && d.fadeBeats > 0))
          throw Error('Invalid release ' + name);
    }
    if (!score.recording?.length) throw Error('Expected phrase layers');
    this.deferred = new Set(options.deferLayers);
    for (const index of this.deferred)
      if (ahead === undefined || !Number.isInteger(index) || score.recording[index]?.floor !== 0)
        throw Error('Only streamed layers with zero floor can be deferred');
    for (const [index, layer] of score.recording.entries()) {
      if (
        !(
          layer.floor >= 0 &&
          layer.floor <= 1 &&
          (layer.ceiling ?? 1) >= 0 &&
          (layer.ceiling ?? 1) <= 1 &&
          layer.fadeBeats > 0 &&
          (layer.threshold ?? 0) >= 0 &&
          (layer.threshold ?? 0) < 1
        )
      )
        throw Error('Invalid dynamics for ' + layer.name);
      for (const clip of layer.clips) {
        checkClip(song, clip);
        if (this.deferred.has(index)) continue;
        if (ahead === undefined) for (const file of clipFiles(clip)) files.add(file);
        else {
          const t = song.secondsAt(clip.step);
          if (t < from + ahead && t + clip.frames / 48000 > from) files.add(clip.file);
        }
      }
    }
    for (const clip of Object.values(score.stingers ?? {})) files.add(clip.file);
    const queue = [...files];
    this.buffers.clear();
    this.bytes = 0;
    const worker = async () => {
      while (gen === this.generation && queue.length) {
        const file = queue.shift()!;
        const buffer = await decodeClip(this.context, await this.phraseBytes(file));
        if (gen !== this.generation) return;
        const size = buffer.length * buffer.numberOfChannels * 4;
        if (this.bytes + size > this.budget) throw Error('Decoded phrase budget exceeded');
        this.buffers.set(file, buffer);
        this.bytes += size;
      }
    };
    try {
      await Promise.all([worker(), worker()]);
      if (gen !== this.generation) return;
      if (score.channels.some((ch) => ch.alongside)) {
        const overlay = compileSong({
          ...score,
          channels: score.channels.filter((ch) => ch.alongside),
          // The player puts the chain behind everything it plays.
          master: undefined,
        });
        await this.bank.prepare(this.context, overlay);
        if (gen !== this.generation) return;
        if (this.bytes + this.bank.decodedBytes > this.budget) throw Error('Combined PCM budget exceeded');
        this.overlay = overlay;
      }
    } catch (e) {
      if (gen === this.generation) {
        this.buffers.clear();
        this.bytes = 0;
        this.generation++;
      }
      throw e;
    }
    if (gen === this.generation) this.song = song;
  }
  /** Attach an optional silent performance to a running full-score loop.
   * A failed fetch leaves the existing transport and its gains alone.
   */
  async addLayer(def: PhraseLayer) {
    const song = this.song,
      r = this.repeat,
      gen = this.generation;
    if (
      !song ||
      !this.playing ||
      !r ||
      r.entry !== 0 ||
      r.exit !== song.lengthSeconds ||
      this.ahead !== undefined ||
      this.intensity !== 0 ||
      def.floor !== 0 ||
      !def.clips.length ||
      !(def.fadeBeats > 0)
    )
      throw Error('Expected a silent layer and a preloaded full loop at zero intensity');
    const added = new Map<string, AudioBuffer>();
    let size = 0;
    for (const clip of def.clips) checkClip(song, clip);
    for (const file of new Set(def.clips.flatMap(clipFiles))) {
      if (this.buffers.has(file)) continue;
      const buffer = await decodeClip(this.context, await this.fetchPhrase(file));
      if (gen !== this.generation) return false;
      size += buffer.length * buffer.numberOfChannels * 4;
      if (size + this.bytes + this.bank.decodedBytes > this.budget)
        throw Error('Decoded phrase budget exceeded');
      added.set(file, buffer);
    }
    if (!this.playing || this.intensity !== 0 || gen !== this.generation) return false;
    for (const [name, buffer] of added) this.buffers.set(name, buffer);
    this.bytes += size;
    const layer = this.wire(def);
    layer.level.value = 0;
    const now = Math.max(this.beginsAt, this.context.currentTime);
    const offset = this.local(now);
    this.layers.push(layer);
    const start = now - offset;
    this.schedule(start, offset, r.exit, layer);
    for (let t = start + r.exit; t <= this.start + this.pass * r.exit + 1e-6; t += r.exit)
      this.schedule(t, 0, r.exit, layer);
    return true;
  }
  /** Prepare a silent streamed layer without moving the transport. A failure can be retried. */
  async prepareLayer(index: number) {
    const layer = this.layers[index];
    if (!this.playing || !layer || this.ahead === undefined || !Number.isInteger(index))
      throw Error('Expected a playing streamed layer');
    if (!this.deferred.has(index)) return;
    const existing = this.preparing.get(index);
    if (existing) return existing;
    const job = this.prepareWindow(index, layer);
    this.preparing.set(index, job);
    try {
      await job;
    } finally {
      if (this.preparing.get(index) === job) this.preparing.delete(index);
    }
  }
  private async prepareWindow(index: number, layer: Layer) {
    const gen = this.generation;
    const added = new Map<string, AudioBuffer>();
    // Stage privately. A slow fetch may cross a repeat or the end of the current clip.
    for (;;) {
      if (gen !== this.generation || !this.playing) throw Error('Layer preparation cancelled');
      const now = this.context.currentTime;
      const jobs = this.waiting.get(layer) ?? [];
      const window = jobs.filter((j) => j.end > now && j.at <= now + this.ahead!);
      const files = new Set(window.map((j) => j.file));
      for (const file of added.keys()) if (!files.has(file) || this.buffers.has(file)) added.delete(file);
      let size = this.bytes + this.bank.decodedBytes;
      for (const b of added.values()) size += b.length * b.numberOfChannels * 4;
      if (size > this.budget) throw Error('Decoded phrase budget exceeded');
      const missing = [...files].find((f) => !this.buffers.has(f) && !added.has(f));
      if (missing) {
        const bytes = await this.phraseBytes(missing);
        if (gen !== this.generation) throw Error('Layer preparation cancelled');
        added.set(missing, await decodeClip(this.context, bytes));
        continue;
      }
      if (!this.repeat && now >= this.start + this.end) throw Error('Layer preparation too late');
      for (const [file, b] of added) {
        this.buffers.set(file, b);
        this.bytes += b.length * b.numberOfChannels * 4;
      }
      this.deferred.delete(index);
      this.waiting.delete(layer);
      for (const job of jobs) {
        if (job.end <= now) continue;
        if (job.at <= now + this.ahead!) job.start(true);
        else this.jobs.push(job);
      }
      return;
    }
  }
  private async fetchPhrase(file: string) {
    const gen = this.generation;
    const response = await fetch(this.resolve(file), { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw Error('Missing phrase ' + file);
    const bytes = await response.arrayBuffer();
    // Decoding detaches the bytes. A streamed phrase is decoded again on a later pass.
    if (this.ahead !== undefined && gen === this.generation) this.raw.set(file, bytes.slice(0));
    return bytes;
  }
  /** A streamed score keeps its compressed files, also for another load of the same score. */
  private async phraseBytes(file: string) {
    return this.raw.get(file)?.slice(0) ?? (await this.fetchPhrase(file));
  }
  private decode(file: string) {
    let job = this.decoding.get(file);
    if (job) return job;
    const gen = this.generation;
    job = (async () => {
      const buffer = await decodeClip(this.context, await this.phraseBytes(file));
      if (gen !== this.generation || this.buffers.has(file)) return;
      const size = buffer.length * buffer.numberOfChannels * 4;
      if (this.bytes + size + this.bank.decodedBytes > this.budget)
        throw Error('Decoded phrase budget exceeded');
      this.buffers.set(file, buffer);
      this.bytes += size;
    })()
      .catch(() => {
        // The transport keeps running. The phrase is tried again on the next pass that needs it.
        if (gen !== this.generation) return;
        const due = this.context.currentTime + this.ahead!;
        this.jobs = this.jobs.filter((j) => {
          if (j.file !== file || j.at > due) return true;
          this.missed++;
          return false;
        });
      })
      .finally(() => {
        if (this.decoding.get(file) === job) this.decoding.delete(file);
      });
    this.decoding.set(file, job);
    return job;
  }
  /**
   * Decode and schedule the streamed phrases of the next `ahead` seconds. Playback does this by itself.
   * An offline render has to suspend the context and wait for it at least once per `ahead` seconds.
   */
  async fill() {
    if (this.ahead === undefined || !this.playing) return;
    const gen = this.generation;
    const place = () => {
      const horizon = this.context.currentTime + this.ahead!;
      this.jobs = this.jobs.filter((job) => {
        if (job.at > horizon || !this.buffers.has(job.file)) return true;
        job.start();
        return false;
      });
      const keep = new Set(this.jobs.filter((j) => j.at <= horizon).map((j) => j.file));
      const stingers = new Set(Object.values(this.song?.source.stingers ?? {}).map((c) => c.file));
      for (const [file, buffer] of this.buffers)
        if (!keep.has(file) && !stingers.has(file) && !this.sounding.get(file)) {
          this.buffers.delete(file);
          this.bytes -= buffer.length * buffer.numberOfChannels * 4;
        }
    };
    place();
    const horizon = this.context.currentTime + this.ahead;
    const next = this.jobs.filter((j) => j.at <= horizon).sort((a, b) => a.at - b.at);
    const files = [...new Set(next.map((j) => j.file))];
    const worker = async () => {
      for (let file = files.shift(); file && gen === this.generation; file = files.shift()) {
        await this.decode(file);
        if (gen === this.generation) place();
      }
    };
    await Promise.all([worker(), worker()]);
  }
  private wire(def: PhraseLayer): Layer {
    const c = this.context,
      input = c.createGain(),
      gate = c.createGain(),
      tap = c.createGain(),
      level = c.createGain(),
      pan = c.createStereoPanner(),
      gain = c.createGain();
    gain.gain.value = def.gain ?? 1;
    pan.pan.value = def.pan ?? 0;
    const params = new Map([
      ['gain', gain.gain],
      ['pan', pan.pan],
    ]);
    const beat = beatOf(this.song!);
    inserts(c, input, def.inserts, params, this.sources, beat).connect(gain).connect(pan).connect(gate);
    level.connect(tap).connect(this.gain);
    let low, high;
    if (def.cutoff) {
      const filter = c.createBiquadFilter(),
        wet = c.createGain(),
        dry = c.createGain();
      filter.type = 'lowpass';
      filter.frequency.value = def.cutoff;
      filter.Q.value = -3;
      gate.connect(filter).connect(wet).connect(level);
      gate.connect(dry).connect(level);
      low = wet.gain;
      high = dry.gain;
      params.set('cutoff', filter.frequency);
    } else gate.connect(level);
    return {
      input,
      tap,
      level: level.gain,
      low,
      high,
      def,
      params,
      beat,
      gate: gate.gain,
    };
  }
  /** Connect an external source before a playing layer's inserts and intensity envelope. */
  layerInput(index: number) {
    return this.layers[index]!.input;
  }
  tap(index: number) {
    return this.layers[index]!.tap;
  }
  get position() {
    return this.local(this.context.currentTime);
  }
  /** The key where the song is left at `at`, to choose what can follow. Defaults to the next beat. */
  keyAt(at = this.nextBoundary('beat')) {
    return this.song?.keyAt(this.song.stepAt(this.local(at)));
  }
  /** True once a repeat goes round, for example while a story waits for the next line. */
  get holding() {
    return this.playing && !!this.repeat && this.context.currentTime - this.start >= this.repeat.entry;
  }
  private local(at: number) {
    const t = Math.max(0, at - this.start),
      r = this.repeat;
    return r && t >= r.exit ? r.entry + ((t - r.exit) % (r.exit - r.entry)) : Math.min(t, this.end);
  }
  private run(
    file: string,
    destination: AudioNode,
    at: number,
    offset: number,
    duration: number,
    fadeIn = 0,
    fadeOut = 0,
    volume = 1,
  ) {
    const c = this.context,
      src = c.createBufferSource(),
      gain = c.createGain();
    // Rounding can start the source a sample before the events below count. It must not sound at full level.
    gain.gain.value = fadeIn ? 0 : volume;
    src.buffer = this.buffers.get(file)!;
    gain.gain.setValueAtTime(fadeIn ? 0 : volume, at);
    if (fadeIn) gain.gain.linearRampToValueAtTime(volume, at + fadeIn);
    if (fadeOut) {
      gain.gain.setValueAtTime(volume, at + duration - fadeOut);
      gain.gain.linearRampToValueAtTime(0, at + duration);
    }
    src.connect(gain).connect(destination);
    this.sources.add(src);
    const gen = this.generation;
    this.sounding.set(file, (this.sounding.get(file) ?? 0) + 1);
    src.onended = () => {
      if (gen === this.generation) this.sounding.set(file, this.sounding.get(file)! - 1);
      this.sources.delete(src);
      src.disconnect();
      gain.disconnect();
    };
    src.start(at, offset, duration);
  }
  private schedule(origin: number, from: number, until: number, only?: Layer) {
    const song = this.song!,
      r = this.repeat;
    const pass = r ? Math.max(0, Math.round((origin - this.start) / (r.exit - r.entry))) : 0;
    if (!only && this.deck && this.overlay) {
      const deck = this.deck;
      const seq = new Sequencer(
        {
          currentTime: () => this.context.currentTime,
          playVoice: (v) => deck.playVoice(v),
          automate: (at, step) => deck.automate(at, step),
          setInterval: () => null,
          clearInterval: () => {},
        },
        0,
      );
      seq.start(this.overlay, {
        at: origin + from,
        fromStep: song.stepAt(from),
        loop: false,
        continues: pass > 0,
      });
      this.sequences.push({ seq, until: origin + until });
    }
    if (!only && this.stage)
      conduct(this.stage, song.source.master?.automation, song, from, origin + from, until, ' on the master');
    for (const layer of only ? [only] : this.layers) {
      for (const clip of layer.def.clips) {
        const t = Math.round(song.secondsAt(clip.step) * 48000) / 48000,
          end = t + clip.frames / 48000,
          take = phraseTake(clip, pass),
          join = clip.join ?? 0;
        const last = Math.min(end, until);
        if (last - Math.max(t, from) < 1 / 48000) continue;
        // The previous clip fades out while this one's lead-in fades in.
        const first = Math.max(t - join, from);
        const wraps = r && Math.abs(last - r.exit) < 1e-6;
        const cross = wraps ? 0.024 : 0;
        const inTime =
          r && r.exit < song.lengthSeconds && Math.abs(first - r.entry) < 1e-6 && from === r.entry
            ? 0.024
            : Math.max(0, t - first);
        const start = (joining = false) => {
          const spare = join ? this.buffers.get(take.file)!.duration - (take.offset + last - t) : end - last;
          const tail = Math.min(cross, Math.max(0, spare));
          const length = last - first + tail;
          // A streamed phrase that arrives late joins at the right place in the bar.
          const late =
            this.ahead === undefined ? 0 : Math.max(0, this.context.currentTime - (origin + first));
          const skip = late ? late + (joining ? 0 : 0.01) : 0;
          if (late && !joining) this.missed++;
          if (joining ? skip >= length : skip > length - 0.05) return;
          this.run(
            take.file,
            layer.input,
            origin + first + skip,
            take.offset + first - t + skip,
            length - skip,
            skip ? (joining ? 0 : 0.01) : inTime,
            // Without a repeat, or before another clip, a join closes the clip.
            tail || (wraps ? 0 : Math.min(end > until ? 0.024 : join, last - first)),
            take.gain,
          );
        };
        if (this.ahead === undefined) start();
        else
          (this.waiting.get(layer) ?? this.jobs).push({
            file: take.file,
            at: origin + first,
            end: origin + last,
            start,
          });
      }
      conduct(
        layer,
        layer.def.automation,
        song,
        from,
        origin + from,
        until,
        ' on phrase layer ' + layer.def.name,
      );
    }
  }
  play(
    options: {
      at?: number;
      from?: number;
      /** Start at this section. With repeat it waits in its `hold`, and without one it ends at its exit. */
      section?: string;
      repeat?: boolean;
      intensity?: number;
      offlineSeconds?: number;
      onEnded?: () => void;
    } = {},
  ) {
    if (!this.song) throw Error('Load a score first');
    if (this.deferred.size && clamp(options.intensity ?? 1) !== 0)
      throw Error('Start deferred layers at zero intensity');
    this.stop();
    const song = this.song,
      at = options.at ?? this.context.currentTime + 0.05,
      seconds = (bar: number) => song.secondsAt(song.barSteps[bar]!),
      part = options.section === undefined ? undefined : named(song.source, options.section),
      from = options.from ?? (part ? seconds(part.entry) : 0);
    if (!Number.isFinite(at) || at < 0 || !(from >= 0 && from < song.lengthSeconds))
      throw Error('Invalid playback position');
    const section = options.repeat ? (part ?? song.source.sections?.find((s) => s.repeat)) : undefined;
    const back = part ? (part.hold ?? (part.repeat ? part.entry : undefined)) : section?.entry;
    this.repeat =
      section && back !== undefined ? { entry: seconds(back), exit: seconds(section.exit) } : undefined;
    this.end = part ? seconds(part.exit) : song.lengthSeconds;
    if (from >= this.end) throw Error('Invalid playback position');
    if (
      this.repeat &&
      (!(this.repeat.entry >= 0 && this.repeat.exit > this.repeat.entry) || from >= this.repeat.exit)
    )
      throw Error('Invalid repeat window');
    this.fader.gain.cancelScheduledValues(this.context.currentTime);
    this.fader.gain.setValueAtTime(1, at);
    this.fadeInEnd = at;
    this.start = at - from;
    this.beginsAt = at;
    this.playing = true;
    this.pass = 0;
    this.intensity = clamp(options.intensity ?? 1);
    this.gain.gain.cancelScheduledValues(this.context.currentTime);
    this.gain.gain.setValueAtTime(1, at);
    this.stage = this.master.stage(song);
    this.master.lead(this.stage, this.context.currentTime, 0.02);
    this.layers = song.source.recording!.map((layer) => this.wire(layer));
    for (const index of this.deferred) this.waiting.set(this.layers[index]!, []);
    if (this.overlay) {
      this.mixer = new MusicMixer(this.context, this.gain, this.bank);
      this.deck = this.mixer.createDeck(this.overlay);
      this.deck.fadeTo(1, 0.01, at, 0);
    }
    this.change(this.intensity, at, true);
    this.schedule(this.start, from, this.repeat?.exit ?? this.end);

    if (options.offlineSeconds !== undefined) this.tick(at + options.offlineSeconds);
    else
      this.timer = setInterval(() => {
        if (!this.repeat && this.position >= this.end) {
          this.playing = false;
          clearInterval(this.timer);
          options.onEnded?.();
          return;
        }
        this.tick(this.context.currentTime + 2);
        void this.fill();
      }, 250);
    this.tick(at + 2);
    void this.fill();
  }
  private tick(until: number) {
    for (const [layer, jobs] of this.waiting)
      this.waiting.set(
        layer,
        jobs.filter((j) => j.end > this.context.currentTime),
      );
    const r = this.repeat;
    if (r)
      while (
        this.start + r.exit + this.pass * (r.exit - r.entry) <
        Math.max(until, until - 2 + (this.ahead ?? 0))
      ) {
        this.pass++;
        this.schedule(this.start + this.pass * (r.exit - r.entry), r.entry, r.exit);
      }
    for (let i = this.sequences.length - 1; i >= 0; i--) {
      const s = this.sequences[i]!;
      s.seq.tick(Math.min(until, s.until));
      if (s.until <= until) {
        s.seq.stop();
        this.sequences.splice(i, 1);
      }
    }
  }
  private ramp(param: AudioParam, target: number, at: number, duration: number) {
    // Keep a queued rise intact if a quick release is requested during its hold.
    // Track the envelope for engines without cancelAndHoldAtTime.
    const now = this.context.currentTime;
    let value = param.value;
    const kept = [];
    param.cancelScheduledValues(now);
    for (const event of this.pending.get(param) ?? []) {
      const sample = (t: number) =>
        event.end === event.t
          ? event.to
          : event.from + (event.to - event.from) * clamp((t - event.t) / (event.end - event.t));
      if (event.end <= now) {
        value = event.to;
        continue;
      }
      value = sample(now);
      if (event.t >= at) break;
      const end = Math.min(event.end, at);
      const t = Math.max(event.t, now);
      const to = sample(end);
      param.setValueAtTime(value, now > event.t ? now : event.t);
      param.linearRampToValueAtTime(to, end);
      kept.push({ from: value, to, t, end });
      value = to;
      if (end === at) break;
    }
    // Firefox resets an AudioParam to its native default if every event at
    // time zero is cancelled before offline rendering has started.
    param.setValueAtTime(kept[0]?.from ?? value, now);
    param.setValueAtTime(value, at);
    param.linearRampToValueAtTime(target, at + duration);
    kept.push({ from: value, to: target, t: at, end: at + duration });
    this.pending.set(param, kept);
  }
  private transition(when: number) {
    const song = this.song!,
      step = song.stepAt(this.local(when));
    return song.source.sections?.find((s) => step >= song.barSteps[s.entry]! && step < song.barSteps[s.exit]!)
      ?.transition;
  }
  private change(value: number, when: number, initial = false) {
    const song = this.song!,
      down = value < this.intensity;
    const local = this.local(when),
      tr = this.transition(when);
    const step = song.stepAt(local),
      beat = Math.max(0.01, song.secondsAt(step + song.beatAt(step)) - local);
    const bar = Math.max(
      0,
      song.barSteps.findLastIndex((v) => v <= step),
    );
    const barLength = (song.barSteps[bar + 1] ?? step) - song.barSteps[bar]!;
    const lead = down || initial ? 0 : beat * Math.min(tr?.leadBeats ?? 0, barLength / song.beatAt(step));
    this.deck?.setIntensity(
      value * 3,
      initial ? when : when + boundary(song, local, 'beat') - local,
      beat,
      true,
    );
    for (const { def, level, low, high, gate } of this.layers) {
      const release = down ? tr?.release?.[def.name] : undefined;
      const at = initial
        ? when
        : when + boundary(song, local, def.quantize) - local + (release?.delayBeats ?? 0) * beat;
      const duration = Math.max(0.02, beat * (release?.fadeBeats ?? def.fadeBeats * (down ? 2 : 1)));
      const v = clamp((value - (def.threshold ?? 0)) / (1 - (def.threshold ?? 0)));
      const set = (param: AudioParam, target: number, filter = false) => {
        if (initial) {
          param.value = target;
          param.setValueAtTime(target, at);
          this.pending.set(param, [{ from: target, to: target, t: at, end: at }]);
        } else if (filter && lead > 0) {
          const start = Math.max(when, at - lead);
          this.ramp(param, target, start, Math.max(0.02, at - start));
        } else this.ramp(param, target, at, duration);
      };
      set(level, def.floor + ((def.ceiling ?? 1) - def.floor) * v);
      if (low && high) {
        set(low, 1 - v, true);
        set(high, v, true);
      }
      if (def.halfTime && !initial) {
        gate.cancelScheduledValues(at);
        gate.setTargetAtTime(1, at, 0.022);
        if (down)
          for (let k = 1; k < 8; k += 2) {
            gate.setTargetAtTime(0.28, at + beat * k, 0.025);
            gate.setTargetAtTime(1, at + beat * (k + 1), 0.025);
          }
      }
    }
    this.intensity = value;
  }
  setIntensity(value: number, at = this.context.currentTime) {
    if (!this.playing || !Number.isFinite(value) || !Number.isFinite(at)) return;
    at = Math.max(at, this.beginsAt, this.context.currentTime);
    const next = clamp(value);
    if (next === this.intensity) return;
    for (const index of this.deferred) {
      const def = this.layers[index]!.def;
      if (next > (def.threshold ?? 0) && (def.ceiling ?? 1) > 0)
        throw Error('Call prepareLayer(' + index + ') before raising intensity');
    }
    const down = next < this.intensity;
    if (!down) this.holdUntil = at + (this.transition(at)?.holdSeconds ?? 2);
    this.change(next, down ? Math.max(at, this.holdUntil) : at);
  }
  setState(name: 'combat' | 'calm', at = this.context.currentTime) {
    if (!this.playing) return;
    at = Math.max(at, this.beginsAt, this.context.currentTime);
    const accent = this.transition(at)?.accent;
    if (name === 'combat' && this.intensity < 1 && accent) this.stinger(accent, at);
    this.setIntensity(name === 'combat' ? 1 : 0, at);
  }
  stinger(name: string, at = this.context.currentTime) {
    const clip = this.song?.source.stingers?.[name];
    if (!this.playing || !clip) return;
    const local = this.local(at);
    this.run(
      clip.file,
      this.gain,
      at + boundary(this.song!, local, 'beat') - local,
      0,
      this.buffers.get(clip.file)!.duration,
      0.004,
      0.04,
      clip.gain,
    );
  }
  nextBoundary(rule: PhraseLayer['quantize'], now = this.context.currentTime) {
    const local = this.local(now);
    return this.playing ? now + boundary(this.song!, local, rule) - local : now + 0.05;
  }
  /** Start a preloaded destination on the outgoing grid. No fetching on arrival. */
  transitionTo(
    next: Player,
    options: {
      at?: number;
      quantize?: PhraseLayer['quantize'];
      overlap?: number;
      repeat?: boolean;
      intensity?: number;
      offlineSeconds?: number;
      from?: number;
      section?: string;
    } = {},
  ) {
    if (!this.playing || next === this || this.context !== next.context || !next.song || next.playing)
      throw Error('Expected a preloaded, idle destination on the same context');
    const overlap = options.overlap ?? 6;
    const when = Math.max(this.fadeInEnd, this.context.currentTime, options.at ?? 0);
    if (!Number.isFinite(when) || !Number.isFinite(overlap) || overlap <= 0)
      throw Error('Invalid overlap or transition time');
    const at = this.nextBoundary(options.quantize ?? 'beat', when);
    next.play({
      at,
      from: options.from,
      section: options.section,
      repeat: options.repeat,
      intensity: options.intensity,
      offlineSeconds: options.offlineSeconds,
    });
    next.fadeInEnd = at + overlap;
    // Silent from now on, because rounding can start a source a sample before `at`.
    next.fader.gain.setValueAtTime(0, this.context.currentTime);
    next.fader.gain.setValueAtTime(0, at);
    this.fader.gain.setValueAtTime(1, at);
    // Piecewise equal-power fades can be interrupted without a curve conflict.
    for (let i = 1; i <= 64; i++) {
      const phase = (i * Math.PI) / 128,
        t = at + (overlap * i) / 64;
      next.fader.gain.linearRampToValueAtTime(Math.sin(phase), t);
      this.fader.gain.linearRampToValueAtTime(Math.cos(phase), t);
    }
    if (options.offlineSeconds === undefined) this.retire(at + overlap);
    return at;
  }
  fadeOut(at = this.context.currentTime, seconds = 0.18) {
    if (!this.playing) return;
    const p = this.fader.gain;
    p.cancelScheduledValues(at);
    p.setValueAtTime(p.value, at);
    p.linearRampToValueAtTime(0, at + seconds);
    this.retire(at + seconds);
  }
  private retire(deadline: number) {
    // A suspended context may take longer than wall time to finish the fade.
    const end = () => {
      const remaining = deadline - this.context.currentTime;
      if (remaining <= 0) this.stop();
      else this.fadeTimer = setTimeout(end, Math.max(50, remaining * 1000));
    };
    clearTimeout(this.fadeTimer);
    end();
  }
  duck(seconds = 1, amount = 0.68) {
    if (!this.playing || !(seconds > 0) || !Number.isFinite(amount)) return;
    const t = this.context.currentTime,
      p = this.gain.gain;
    this.duckUntil = Math.max(this.duckUntil, t + seconds);
    p.cancelScheduledValues(t);
    p.setTargetAtTime(clamp(amount), t, 0.02);
    p.setTargetAtTime(1, this.duckUntil, 0.19);
  }
  stop() {
    this.generation++;
    this.playing = false;
    clearInterval(this.timer);
    clearTimeout(this.fadeTimer);
    const now = this.context.currentTime;
    for (const layer of this.layers) {
      layer.tap.gain.cancelScheduledValues(now);
      layer.tap.gain.setTargetAtTime(0, now, 0.003);
    }
    for (const s of this.sources) s.stop(now + 0.024);
    for (const s of this.sequences) s.seq.stop();
    this.sequences = [];
    this.master.drop(this.stage);
    this.stage = undefined;
    this.deck?.dispose();
    this.mixer?.dispose();
    this.deck = undefined;
    this.mixer = undefined;
    this.sources.clear();
    this.jobs = [];
    this.waiting.clear();
    this.preparing.clear();
    this.decoding.clear();
    this.sounding.clear();
    this.layers = [];
    this.holdUntil = 0;
    this.duckUntil = 0;
    this.pending.clear();
  }
  dispose() {
    this.stop();
    this.song = undefined;
    this.overlay = undefined;
    const gain = this.gain;
    setTimeout(() => {
      gain.disconnect();
      this.fader.disconnect();
    }, 40);
    this.buffers.clear();
    this.raw.clear();
    this.bytes = 0;
  }
}
