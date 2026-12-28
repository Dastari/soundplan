import { automate, follow, type Curve } from './curves.js';
import { inserts } from './inserts.js';
import type { CompiledSong } from './sequencer.js';
import type { Automation } from './types.js';

/** The beat that echoes follow. `follow` collects a gain for each of them, in seconds per quarter note. */
export interface Beat {
  readonly seconds: number;
  readonly longest: number;
  readonly follow: AudioParam[];
  /** Where the last stretch ended, so that the next one goes on without smoothing. */
  end?: readonly [at: number, seconds: number];
}
export function beatOf(song: CompiledSong): Beat {
  const slowest = Math.min(song.source.bpm, ...(song.source.tempo ?? []).map(([, bpm]) => bpm));
  return { seconds: 60 / song.source.bpm, longest: 60 / slowest, follow: [] };
}

/** Seconds per quarter note from `from` on. A new tempo arrives within 30 ms, so an echo bends and does not click. */
export function beatCurve(song: CompiledSong, from: number): Curve {
  const at = (step: number) => 60 / song.bpmAt(step);
  const out: [number, number][] = [[from, at(song.stepAt(from) + 1e-9)]];
  let last = 0;
  for (const [step, bpm, curve] of song.source.tempo ?? []) {
    const t = song.secondsAt(step);
    if (t > from) {
      if (curve)
        for (let k = 1; k < 16; k++) {
          const between = last + ((step - last) * k) / 16;
          if (song.secondsAt(between) > from) out.push([song.secondsAt(between), at(between)]);
        }
      else out.push([t, out.at(-1)![1]]);
      out.push([curve ? t : t + 0.03, 60 / bpm]);
    }
    last = step;
  }
  return out;
}
/** Keep the echoes on the tempo, with `from` seconds of the song at `at`. */
export function followBeat(beat: Beat, song: CompiledSong, from: number, at: number, until: number) {
  if (!beat.follow.length) return;
  const curve = beatCurve(song, from);
  const [, now] = curve[0]!;
  const goesOn = beat.end && Math.abs(beat.end[0] - at) < 1e-4 && Math.abs(beat.end[1] - now) < 1e-6;
  for (const param of beat.follow) {
    if (goesOn) param.setValueAtTime(now, at);
    else {
      param.setTargetAtTime(now, at, 0.008);
      if (curve[1] && Math.min(curve[1][0], until) - from > 0.08) param.setValueAtTime(now, at + 0.06);
    }
    follow(param, curve, at, until);
  }
  if (until < Infinity) beat.end = [at + until - from, beatCurve(song, until)[0]![1]];
}

/** Lanes and echoes of one part, on the clock of its song. */
export function conduct(
  { params, beat }: { params: ReadonlyMap<string, AudioParam>; beat: Beat },
  lanes: Automation | undefined,
  song: CompiledSong,
  from: number,
  at: number,
  until: number,
  part: string,
  rest?: ReadonlyMap<AudioParam, number>,
) {
  automate(params, lanes, song, from, at, until, part, rest);
  followBeat(beat, song, from, at, until);
}

interface Fade {
  readonly param: AudioParam;
  from: number;
  to: number;
  start: number;
  end: number;
}
export interface Stage {
  readonly input: AudioNode;
  readonly output: AudioNode;
  readonly fade: Fade;
  readonly sources: Set<AudioScheduledSourceNode>;
  readonly params: ReadonlyMap<string, AudioParam>;
  readonly beat: Beat;
}
const levelAt = (fade: Fade, at: number) =>
  at >= fade.end
    ? fade.to
    : at <= fade.start
      ? fade.from
      : fade.from + ((fade.to - fade.from) * (at - fade.start)) / (fade.end - fade.start);

/**
 * The end of a mix. Every song can bring its own chain. Two chains hear the same mix and cross over in
 * step with the songs, so a change does not click.
 */
export class Master {
  private readonly plain: Fade;
  private readonly fades: Set<Fade>;
  private leading: Fade;
  private used = false;
  constructor(
    private readonly context: BaseAudioContext,
    private readonly input: AudioNode,
    private readonly output: AudioNode,
  ) {
    const plain = context.createGain();
    input.connect(plain);
    plain.connect(output);
    this.plain = { param: plain.gain, from: 1, to: 1, start: 0, end: 0 };
    this.leading = this.plain;
    this.fades = new Set([this.plain]);
  }
  /** Build the chain of a song, silent until it leads. */
  stage(song: CompiledSong): Stage | undefined {
    const def = song.source.master;
    if (!def?.inserts?.length && !def?.automation) return;
    const { context } = this;
    const input = context.createGain(),
      volume = context.createGain(),
      output = context.createGain();
    const params = new Map([['volume', volume.gain]]);
    const sources = new Set<AudioScheduledSourceNode>();
    const beat = beatOf(song);
    inserts(context, input, def.inserts, params, sources, beat).connect(volume).connect(output);
    output.gain.value = 0;
    this.input.connect(input);
    output.connect(this.output);
    const fade = { param: output.gain, from: 0, to: 0, start: 0, end: 0 };
    this.fades.add(fade);
    return { input, output, fade, sources, params, beat };
  }
  /** Hand the mix to a chain, or back to none. The first one takes over at once. */
  lead(stage: Stage | undefined, at: number, seconds: number) {
    const next = stage?.fade ?? this.plain;
    const end = this.used ? at + Math.max(0.005, seconds) : at;
    this.used = true;
    if (next === this.leading) return;
    this.leading = next;
    for (const fade of this.fades) {
      const value = levelAt(fade, at),
        to = fade === next ? 1 : 0;
      if (value === to && fade.to === to) continue;
      Object.assign(fade, { from: value, to, start: at, end });
      fade.param.cancelScheduledValues(at);
      fade.param.setValueAtTime(end > at ? value : to, at);
      if (end > at) fade.param.linearRampToValueAtTime(to, end);
    }
  }
  /** Remove the chain of a song that has ended. */
  drop(stage: Stage | undefined) {
    if (!stage) return;
    const now = this.context.currentTime;
    if (this.leading === stage.fade) this.lead(undefined, now, 0.02);
    for (const source of stage.sources) source.stop(now + 0.03);
    setTimeout(() => {
      this.fades.delete(stage.fade);
      this.input.disconnect(stage.input);
      stage.output.disconnect();
    }, 60);
  }
}
