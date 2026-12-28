import { scheduleCurve, secondsUntil, sourceSeconds } from './curves.js';
import { decodeClip } from './decode.js';
import type { CompiledNote, CompiledSong, ScheduledVoice } from './sequencer.js';
import {
  damp,
  entrySeconds,
  gatePitch,
  releaseSeconds,
  seatVoice,
  SILENT,
  touch,
  voicePan,
  type LiveVoice,
  type Place,
} from './voice.js';

export interface Zone {
  /** Skip gate-length diagnostics for intentional decays. */
  oneShot?: boolean;
  /** Play the recording to its end, past the written length of the note. */
  ring?: boolean;
  /** Level of this recording (default 1). */
  gain?: number;
  /** Stereo position added to the channel's, -1 (left) to 1 (right). */
  pan?: number;
  /** Cuts only voices of the same group on the same channel. Takes over from the channel's group. */
  chokeGroup?: number;
  releaseSample?: { instrument: string; gain: number };
  file: string;
  root: number;
  min: number;
  offset?: number;
  /** Per-take envelope times in seconds. The zone overrides instrument defaults. */
  attack?: number;
  release?: number;
  loop?: [number, number];
  /** Signed tuning correction. Positive values raise playback pitch. */
  cents?: number;
}
export type InstrumentMap = Record<
  string,
  { oneShot?: boolean; ring?: boolean; alias?: string; zones?: Zone[]; attack: number; release: number }
>;

export function sampleZone(map: InstrumentMap, name: string, midi: number, velocity: number, take = 1) {
  const def = map[name];
  const zones = def?.alias ? map[def.alias]?.zones : def?.zones;
  if (!def || !zones?.length) throw Error('Unknown sample instrument ' + name);
  const root = zones.reduce(
    (best, z) => (Math.abs(z.root - midi) < Math.abs(best - midi) ? z.root : best),
    zones[0]!.root,
  );
  const roots = zones.filter((z) => z.root === root);
  const layer = roots.reduce(
    (best, z) => (z.min <= velocity ? Math.max(best, z.min) : best),
    Math.min(...roots.map((z) => z.min)),
  );
  const takes = roots.filter((z) => z.min === layer);
  const zone = takes[(take - 1) % takes.length]!;
  for (const time of [zone.attack, zone.release])
    if (time !== undefined && (!Number.isFinite(time) || time < 0)) throw Error('Invalid zone envelope');
  if (zone.gain !== undefined && !(Number.isFinite(zone.gain) && zone.gain >= 0))
    throw Error('Invalid zone gain');
  if (zone.pan !== undefined && !(Math.abs(zone.pan) <= 1)) throw Error('Invalid zone pan');
  if (zone.chokeGroup !== undefined && !(Number.isSafeInteger(zone.chokeGroup) && zone.chokeGroup > 0))
    throw Error('Invalid zone choke group');
  return {
    ...zone,
    offset: zone.offset ?? 0,
    ring: zone.ring ?? def.ring ?? map[def.alias ?? name]!.ring ?? false,
    instrument: {
      attack: zone.attack ?? def.attack,
      release: zone.release ?? def.release,
      loop: zone.loop,
    },
  };
}

export function zoneRate(zone: Pick<Zone, 'root' | 'cents'>, midi: number) {
  const cents = zone.cents ?? 0;
  if (!Number.isFinite(cents)) throw Error('Invalid zone cents');
  return 2 ** ((midi - zone.root + cents / 100) / 12);
}

export class SampleBank {
  private readonly loading = new Map<string, Promise<void>>();
  private readonly decoded = new Map<string, AudioBuffer>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;
  private readonly lengths = new Map<string, number>();
  private live = new Set<string>();
  private voices: {
    group: number | string | undefined;
    owner: Set<AudioScheduledSourceNode>;
    end: number;
    stop: number;
    peak: number;
    trim: GainNode;
    /** Ends a voice that has no written length. */
    halt?: (at: number) => void;
  }[] = [];
  peakVoices = 0;
  steals = 0;
  dropped = 0;
  constructor(
    readonly map: InstrumentMap = {},
    readonly resolve: (file: string) => string = (file) => file,
    private readonly read?: (file: string) => Promise<ArrayBuffer>,
  ) {}
  zone(name: string, midi: number, velocity: number, take = 1) {
    return sampleZone(this.map, name, midi, velocity, take);
  }
  ready(file: string) {
    return this.decoded.has(file);
  }
  get decodedBytes() {
    let total = 0;
    for (const b of this.decoded.values()) total += b.length * b.numberOfChannels * 4;
    return total;
  }
  private contact(zone: Zone, note: CompiledNote) {
    const spec = zone.releaseSample;
    if (!spec || note.joinedToNext) return;
    if (!Number.isFinite(spec.gain) || spec.gain < 0) throw Error('Invalid release sample gain');
    return { zone: this.zone(spec.instrument, note.midi, note.velocity, note.take), gain: spec.gain };
  }
  files(song: CompiledSong) {
    const needed = new Set<string>();
    for (const n of song.notes) {
      const sample = n.effects?.sample ?? song.channels[n.channel]!.sample;
      if (!sample) continue;
      const zone = this.zone(sample, n.midi, n.velocity, n.take);
      needed.add(zone.file);
      const contact = this.contact(zone, n);
      if (contact) needed.add(contact.zone.file);
      else if (!zone.releaseSample && sample === 'grand' && this.map.keyOff)
        needed.add(this.zone('keyOff', n.midi, 1).file);
    }
    return needed;
  }
  /** Seconds that ringing recordings sound past the end of the song. Loads them if needed. */
  async tail(context: BaseAudioContext, song: CompiledSong) {
    const zoneOf = (note: CompiledNote) => {
      const channel = song.channels[note.channel]!;
      const name = note.effects?.sample ?? channel.sample;
      const zone = name ? this.zone(name, note.midi, note.velocity, note.take) : undefined;
      return channel.ring || zone?.ring ? zone : undefined;
    };
    const notes = song.notes.filter(zoneOf);
    if (notes.length) await this.prepare(context, { ...song, notes });
    let end = song.lengthSeconds;
    for (const note of notes) {
      const zone = zoneOf(note)!;
      end = Math.max(end, note.startSeconds + this.ringSeconds(zone, note, this.decoded.get(zone.file)!));
    }
    return end - song.lengthSeconds;
  }
  /** Seconds from the attack to the end of the recording. */
  private ringSeconds(zone: ReturnType<typeof sampleZone>, note: CompiledNote, buffer: AudioBuffer) {
    const left = Math.max(0, buffer.duration - entrySeconds(zone, note));
    const gate = Number.isFinite(note.durationSeconds) ? note.durationSeconds : 1;
    return secondsUntil(
      gatePitch(note, gate, gate + (note.holdSeconds ?? 0)),
      left / zoneRate(zone, note.midi),
    );
  }
  retain(songs: CompiledSong[]) {
    const keep = new Set([...this.live, ...songs.flatMap((song) => [...this.files(song)])]);
    for (const file of this.decoded.keys()) if (!keep.has(file)) this.decoded.delete(file);
  }
  async prepare(context: BaseAudioContext, song: CompiledSong) {
    for (const note of song.notes) {
      const name = note.effects?.sample ?? song.channels[note.channel]!.sample;
      if (!name) continue;
      const z = this.zone(name, note.midi, note.velocity, note.take);
      // A release can share a file with a short attack. Keep its entire tail.
      const contact = this.contact(z, note);
      if (contact && this.lengths.get(contact.zone.file) !== Infinity) {
        this.lengths.set(contact.zone.file, Infinity);
        this.decoded.delete(contact.zone.file);
      }
      const fx = note.effects;
      const maxCents =
        note.curves?.pitch?.reduce((max, [, v]) => Math.max(max, v), 0) ??
        Math.max(0, fx?.slideCents ?? 0, fx?.bendCents ?? 0);
      const speed = zoneRate(z, note.midi) * 2 ** ((maxCents + (fx?.vibratoCents ?? 0)) / 1200);
      const duration = (note.durationSeconds + (note.holdSeconds ?? 0) + releaseSeconds(z, note)) * speed;
      const need =
        z.ring || song.channels[note.channel]!.ring
          ? Infinity
          : z.loop
            ? z.loop[1] + 0.02
            : duration + entrySeconds(z, note) + 0.05;
      if (need > (this.lengths.get(z.file) ?? 0)) {
        this.lengths.set(z.file, need);
        const cached = this.decoded.get(z.file);
        if (cached && cached.duration < need) this.decoded.delete(z.file);
      }
    }
    await this.loadAll(context, this.files(song));
  }
  /**
   * Decode every take of these instruments whole, for notes that are played live. They stay decoded
   * until the next call. Pass an empty list to let them go.
   */
  async prepareLive(context: BaseAudioContext, names: readonly string[]) {
    const files = new Set<string>();
    const add = (name: string) => {
      const def = this.map[name];
      const zones = def?.alias ? this.map[def.alias]?.zones : def?.zones;
      if (!zones?.length) throw Error('Unknown sample instrument ' + name);
      for (const zone of zones) {
        if (files.has(zone.file)) continue;
        files.add(zone.file);
        if (zone.releaseSample) add(zone.releaseSample.instrument);
      }
      if (name === 'grand' && this.map.keyOff) add('keyOff');
    };
    for (const name of names) add(name);
    for (const file of files)
      if (this.lengths.get(file) !== Infinity) {
        this.lengths.set(file, Infinity);
        this.decoded.delete(file);
      }
    this.live = files;
    await this.loadAll(context, files);
  }
  private async loadAll(context: BaseAudioContext, files: Set<string>) {
    await Promise.all(
      [...files].map((file) => {
        if (this.decoded.has(file)) return;
        let job = this.loading.get(file);
        if (!job) {
          job = this.load(context, file).finally(() => this.loading.delete(file));
          this.loading.set(file, job);
        }
        return job;
      }),
    );
  }
  private async fetchFile(file: string) {
    const response = await fetch(this.resolve(file), { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw Error('Missing sample ' + file);
    return response.arrayBuffer();
  }
  private async load(context: BaseAudioContext, file: string) {
    if (this.running >= 2) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      const raw = await decodeClip(context, this.read ? await this.read(file) : await this.fetchFile(file));
      const frames = Math.ceil((this.lengths.get(file) ?? Infinity) * raw.sampleRate);
      if (frames < raw.length) {
        const trimmed = context.createBuffer(raw.numberOfChannels, frames, raw.sampleRate);
        for (let i = 0; i < raw.numberOfChannels; i++)
          trimmed.copyToChannel(raw.getChannelData(i).subarray(0, frames), i);
        this.decoded.set(file, trimmed);
      } else this.decoded.set(file, raw);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
  release(owner: Set<AudioScheduledSourceNode>) {
    this.voices = this.voices.filter((v) => v.owner !== owner);
  }
  /** Channels with a note or a take that has a stereo position of its own, and whether they play stereo takes. */
  spread(song: CompiledSong) {
    const spread = new Map<number, boolean>();
    const mono = new Set<number>();
    for (const note of song.notes) {
      const name = note.effects?.sample ?? song.channels[note.channel]!.sample;
      const zone = name && this.map[name] ? this.zone(name, note.midi, note.velocity, note.take) : undefined;
      if (voicePan(zone, note)) spread.set(note.channel, true);
      if (this.decoded.get(zone?.file ?? '')?.numberOfChannels !== 2) mono.add(note.channel);
    }
    for (const channel of spread.keys()) spread.set(channel, !mono.has(channel));
    return spread;
  }
  play(
    context: BaseAudioContext,
    voice: ScheduledVoice,
    output: AudioNode,
    sources: Set<AudioScheduledSourceNode>,
    place: Place = seatVoice(context, output),
  ): number {
    return this.start(context, voice, output, sources, place).stop;
  }
  /** Start a voice with an endless duration. It sounds until `off`, or to the end of its recording. */
  hold(
    context: BaseAudioContext,
    voice: ScheduledVoice,
    output: AudioNode,
    sources: Set<AudioScheduledSourceNode>,
    place: Place = seatVoice(context, output),
  ): LiveVoice {
    return this.start(context, voice, output, sources, place).live ?? SILENT;
  }
  private start(
    context: BaseAudioContext,
    voice: ScheduledVoice,
    output: AudioNode,
    sources: Set<AudioScheduledSourceNode>,
    place: Place,
  ): { stop: number; live?: LiveVoice } {
    const { note, start, duration } = voice;
    const sample = note.effects?.sample ?? voice.channel.sample!;
    const selected = this.zone(sample, note.midi, note.velocity, note.take);
    const { instrument, file } = selected;
    const velocity = voice.velocity * (selected.gain ?? 1);
    const buffer = this.decoded.get(file);
    if (!buffer) {
      this.dropped++;
      return { stop: start };
    }
    // Use audio time, not onended, since the offline renderer schedules ahead.
    this.voices = this.voices.filter((v) => v.stop > start);
    const group =
      selected.chokeGroup === undefined ? voice.channel.chokeGroup : note.channel + ':' + selected.chokeGroup;
    if (group) {
      for (const v of this.voices)
        if (v.owner === sources && v.group === group) {
          v.trim.gain.setValueAtTime(1, start);
          v.trim.gain.linearRampToValueAtTime(0, start + 0.055);
          v.stop = Math.min(v.stop, start + 0.055);
          v.halt?.(start + 0.055);
          v.group = undefined;
        }
    }
    if (this.voices.length >= 40) {
      const estimate = (v: (typeof this.voices)[number]) =>
        v.peak * ((v.stop - start) / (v.stop - v.end)) ** 2;
      const victim = this.voices.filter((v) => v.end <= start).sort((a, b) => estimate(a) - estimate(b))[0];
      if (!victim) {
        this.dropped++;
        return { stop: start };
      }
      victim.trim.gain.setValueAtTime(1, start);
      victim.trim.gain.linearRampToValueAtTime(0, start + 0.08);
      this.voices.splice(this.voices.indexOf(victim), 1);
      this.steals++;
    }
    const trim = context.createGain();
    const seated = sample === 'grand' && voice.channel.pan === 0;
    const seat = seated ? Math.min(0.065, Math.max(-0.065, (note.midi - 60) * 0.002)) : 0;
    const pan = voicePan(selected, note);
    const own = pan ? place(Math.min(1, Math.max(-1, seat + pan))) : undefined;
    if (own) trim.connect(own.input);
    else if (seated) trim.connect(seatVoice(context, output)(seat).input);
    else trim.connect(output);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = zoneRate(selected, note.midi);
    const elapsed = voice.elapsed ?? 0;
    const live = duration === Infinity;
    const over = start + this.ringSeconds(selected, note, buffer) - elapsed;
    const ring = selected.ring || voice.channel.ring;
    // Lifting the key does not stop a cymbal, so a ringing take has a known end even when played live.
    const open = live && !ring;
    const end =
      live && ring ? over - 0.005 : start + duration + (voice.resumed ? 0 : (note.holdSeconds ?? 0));
    const release = releaseSeconds(selected, note);
    const rings = ring && over > end;
    const stop = rings ? over : open && !instrument.loop ? over : end + release;
    if (instrument.loop && !rings) {
      source.loop = true;
      [source.loopStart, source.loopEnd] = instrument.loop;
    }
    const record: (typeof this.voices)[number] = {
      ...{ group, owner: sources, end, stop, trim },
      peak: velocity * voice.channel.level,
    };
    this.voices.push(record);
    this.peakVoices = Math.max(this.peakVoices, this.voices.length);
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, start);
    const attack = note.bowJoin ? 0.085 : instrument.attack;
    if (voice.resumed && note.curves) {
      // Fade the seek in briefly at the level the existing envelope has reached.
      const full = duration + elapsed;
      const rise = Math.min(note.durationSeconds / 2, attack);
      const fade = Math.min(0.008, duration / 2);
      const age = elapsed + fade;
      const level =
        age < rise ? age / rise : 1 + (((note.effects?.endVolume ?? 1) - 1) * (age - rise)) / (full - rise);
      gain.gain.linearRampToValueAtTime(velocity * level, start + fade);
      if (age < rise) gain.gain.linearRampToValueAtTime(velocity, start + rise - elapsed);
    } else
      gain.gain.linearRampToValueAtTime(
        velocity,
        start + Math.min(duration / 2, voice.resumed ? 0.22 : attack),
      );
    const last = velocity * (note.effects?.endVolume ?? 1);
    if (!open) gain.gain.linearRampToValueAtTime(last, end);
    if (rings) {
      // The level stays where the note left it. A short fade covers a take that was cut early.
      const fade = Math.max(end, stop - 0.005);
      gain.gain.setValueAtTime(last, fade);
      gain.gain.linearRampToValueAtTime(0, stop);
    }
    // Approximate a curved release without stepping on the next automation point.
    const fall = (from: number, level: number) => {
      for (let i = 1; i <= 8; i++)
        gain.gain.linearRampToValueAtTime(level * (1 - i / 8) ** 2, from + (release * i) / 8);
    };
    if (!open && !rings) fall(end, last);
    let sounding = 1;
    const ended = (part: AudioScheduledSourceNode) => {
      sources.delete(part);
      if (--sounding === 0) own?.leave();
    };
    const contact = this.contact(selected, note);
    const piano =
      !selected.releaseSample &&
      sample === 'grand' &&
      this.map.keyOff &&
      release > 0.6 &&
      (open || end - start < buffer.duration / source.playbackRate.value);
    const zone = contact?.zone ?? (piano ? this.zone('keyOff', note.midi, 1) : undefined);
    const lift = (at: number) => {
      const noise = zone && this.decoded.get(zone.file);
      if (!noise) return;
      const off = context.createBufferSource();
      off.buffer = noise;
      off.playbackRate.value = zoneRate(zone, note.midi);
      const felt = context.createGain();
      felt.gain.value = voice.velocity * (contact ? contact.gain * (zone.gain ?? 1) : 0.042);
      off.connect(felt).connect(trim);
      off.start(at, contact ? zone.offset : 0);
      sources.add(off);
      sounding++;
      off.onended = () => ended(off);
    };
    if (!open) lift(end);
    if (note.curves?.pitch) scheduleCurve(source.detune, note.curves.pitch, start, elapsed);
    else {
      source.detune.setValueAtTime(note.effects?.bendCents ?? 0, start);
      if (note.effects?.bendCents)
        source.detune.linearRampToValueAtTime(0, start + Math.min(0.33, duration * 0.43));
      if (!open) source.detune.linearRampToValueAtTime(note.effects?.slideCents ?? 0, end);
    }
    const parts: AudioScheduledSourceNode[] = [source];
    if (note.effects?.vibratoCents) {
      const lfo = context.createOscillator();
      const depth = context.createGain();
      lfo.frequency.value = 5;
      const delay = Math.min(note.durationSeconds, note.effects.vibratoDelay ?? 0);
      const onset = start + Math.max(0, delay - elapsed);
      const rise = Math.min(0.34, note.durationSeconds * 0.32);
      const progress = Math.min(1, Math.max(0, (elapsed - delay) / rise));
      depth.gain.setValueAtTime(note.effects.vibratoCents * progress, onset);
      depth.gain.linearRampToValueAtTime(note.effects.vibratoCents, onset + rise * (1 - progress));
      lfo.connect(depth).connect(source.detune);
      lfo.start(start);
      parts.push(lfo);
      sources.add(lfo);
      lfo.onended = () => sources.delete(lfo);
    }
    source.connect(gain);
    let sound: AudioNode = gain;
    if (note.curves?.gain) {
      const expression = context.createGain();
      scheduleCurve(expression.gain, note.curves.gain, start, elapsed);
      sound = sound.connect(expression);
    }
    if (note.effects?.damping)
      sound = damp(context, sound, note.effects.damping, note.frequency, start, attack, elapsed);
    const hand = live ? touch(context, start, sources) : undefined;
    if (hand) {
      hand.cents.connect(source.detune);
      sound = sound.connect(hand.output);
      parts.push(hand.cents);
    }
    sound.connect(trim);
    sources.add(source);
    source.onended = () => ended(source);
    let seek =
      entrySeconds(selected, note) +
      (note.curves?.pitch ? sourceSeconds(note.curves.pitch, elapsed) : elapsed) * source.playbackRate.value;
    if (source.loop && seek >= source.loopEnd)
      seek = source.loopStart + ((seek - source.loopStart) % (source.loopEnd - source.loopStart));
    source.start(start, Math.min(seek, buffer.duration));
    const halt = (at: number) => {
      for (const part of parts) part.stop(at);
    };
    if (stop < Infinity) halt(stop);
    if (!hand) return { stop };
    let down = open;
    // The lift can come after the recording has ended, so the seat stays until then.
    if (open) {
      sounding++;
      record.halt = halt;
    }
    return {
      stop,
      live: {
        bend: hand.bend,
        level: hand.level,
        off(at = context.currentTime) {
          if (!down) return;
          down = false;
          const t = Math.max(start, at);
          const level = t < start + attack ? (velocity * (t - start)) / attack : velocity;
          // A key that comes up early leaves the attack where it is.
          if (t < start + attack) gain.gain.cancelScheduledValues(t);
          gain.gain.linearRampToValueAtTime(level, t);
          fall(t, level);
          lift(t);
          record.end = Math.min(record.end, t);
          record.stop = Math.min(record.stop, t + release);
          halt(record.stop);
          if (--sounding === 0) own?.leave();
        },
      },
    };
  }
}

/** Serve individually encoded takes from one download. Web Audio detaches the
 * bytes it decodes, so every read (including a reload) must own its copy. */
export function packedSamples(
  bytes: ArrayBuffer,
  index: Readonly<Record<string, readonly [offset: number, length: number]>>,
) {
  const ranges = new Map<string, [number, number]>();
  for (const [file, [offset, length]] of Object.entries(index)) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      offset + length > bytes.byteLength
    )
      throw Error('Invalid packed sample range for ' + file);
    ranges.set(file, [offset, offset + length]);
  }
  return async (file: string) => {
    const range = ranges.get(file);
    if (!range) throw Error('Missing packed sample ' + file);
    return bytes.slice(...range);
  };
}

/** Select notes for a single linear pass, including sustained notes at a seek.
 * Use the result for prepare/retain only. Schedule the original compiled song. */
export function noteWindow(song: CompiledSong, fromSeconds: number, ahead: number): CompiledSong {
  if (!Number.isFinite(fromSeconds) || fromSeconds < 0 || !Number.isFinite(ahead) || ahead <= 0)
    throw Error('Invalid note window');
  const until = fromSeconds + ahead;
  return {
    ...song,
    notes: song.notes.filter((n) => {
      const start = n.startSeconds + Math.min(0, song.channels[n.channel]!.offsetSeconds);
      const end = n.startSeconds + Math.max(0, song.channels[n.channel]!.offsetSeconds) + n.durationSeconds;
      return start < until && end + (n.holdSeconds ?? 0) > fromSeconds;
    }),
  };
}
