import type { Automation, AutomationPoint, RowEffects, Shape, SongSource } from './types.js';

type Point = readonly [offset: number, value: number];
export type Curve = readonly Point[];
type Clock = { secondsAt(step: number): number };
type Transport = Clock & { stepAt(seconds: number): number };

/** A held value jumps to the next one within this time, which is too fast to hear and too slow to click. */
const JUMP = 0.004;
/** Straight pieces of a bent line. */
const PIECES = 32;

export function checkShape(shape: Shape | undefined) {
  if (shape !== undefined && shape !== 'hold' && !(typeof shape === 'number' && Math.abs(shape) <= 1))
    throw Error('Invalid curve shape ' + shape);
}
/** Progress along a bent line. Both the way in and the way out run from 0 to 1. */
export function bend(shape: number, along: number) {
  return shape ? Math.expm1(5 * shape * along) / Math.expm1(5 * shape) : along;
}
export function unbend(shape: number, progress: number) {
  return shape ? Math.log1p(progress * Math.expm1(5 * shape)) / (5 * shape) : progress;
}

/** One lane as straight ramps from `from` seconds on. The first pair is the value to start with. */
export function ramps(
  points: readonly AutomationPoint[],
  clock: Transport,
  from: number,
  initial: number,
): Curve {
  const next = points.findIndex(([step]) => clock.secondsAt(step) > from);
  const k = next < 0 ? points.length - 1 : next - 1;
  const prior = points[k],
    before = points[k - 1];
  const out: Point[] = [];
  const landed = prior ? clock.secondsAt(prior[0]) + JUMP : 0;
  if (!prior) out.push([from, initial]);
  else if (before?.[2] === 'hold' && from < landed) {
    // In the middle of a jump.
    const left = (landed - from) / JUMP;
    out.push([from, prior[1] + (before[1] - prior[1]) * left], [landed, prior[1]]);
  } else if (next < 0 || prior[2] === 'hold') out.push([from, prior[1]]);
  else {
    const [a, x, shape] = prior,
      [b, y] = points[next]!;
    // A straight line is even in time. A bent one keeps its shape in steps through a change of tempo.
    const along = shape
      ? bend(shape, (clock.stepAt(from) - a) / (b - a))
      : (from - clock.secondsAt(a)) / (clock.secondsAt(b) - clock.secondsAt(a));
    out.push([from, x + (y - x) * along]);
  }
  for (let i = next; i >= 0 && i < points.length; i++) {
    const last = points[i - 1],
      [step, value] = points[i]!;
    const at = clock.secondsAt(step);
    if (last?.[2] === 'hold') out.push([at, last[1]], [at + JUMP, value]);
    else {
      if (last?.[2])
        for (let k = 1; k < PIECES; k++) {
          const t = clock.secondsAt(last[0] + ((step - last[0]) * k) / PIECES);
          if (t > from) out.push([t, last[1] + (value - last[1]) * bend(last[2], k / PIECES)]);
        }
      out.push([at, value]);
    }
  }
  return out;
}

/** Ramp a parameter along a curve, with the first point at `at`. A line that goes on past `until` stops on its way. */
export function follow(param: AudioParam, curve: Curve, at: number, until: number) {
  const [from] = curve[0]!;
  for (let i = 1; i < curve.length; i++) {
    const [t, value] = curve[i]!;
    if (t <= until) param.linearRampToValueAtTime(value, at + t - from);
    else {
      const [a, x] = curve[i - 1]!;
      if (until > a)
        param.linearRampToValueAtTime(x + ((value - x) * (until - a)) / (t - a), at + until - from);
      return;
    }
  }
}

/**
 * Put every lane of a part on the audio clock, with `from` seconds of the song at `at`. `rest` has the
 * values of the score, from which each lane sets out to its first point. Default is where they are now.
 */
export function automate(
  params: ReadonlyMap<string, AudioParam>,
  lanes: Automation | undefined,
  clock: Transport,
  from: number,
  at: number,
  until = Infinity,
  part = '',
  rest?: ReadonlyMap<AudioParam, number>,
) {
  for (const [name, points] of Object.entries(lanes ?? {})) {
    const param = params.get(name);
    if (!param) throw Error('Unknown automation ' + name + part);
    let initial = param.value;
    if (rest && points.length) {
      const first = clock.secondsAt(points[0]![0]);
      initial = rest.get(param) ?? initial;
      if (first > 0) initial += ((points[0]![1] - initial) * Math.min(from, first)) / first;
    }
    const curve = ramps(points, clock, from, initial);
    param.setValueAtTime(curve[0]![1], at);
    follow(param, curve, at, until);
  }
}

export function checkAutomation(lanes: Automation | undefined) {
  for (const [name, points] of Object.entries(lanes ?? {}))
    for (const [, value, shape] of points) {
      checkShape(shape);
      if (/^\d+\.feedback$/.test(name) && !(value >= 0 && value <= 0.95))
        throw Error('Feedback must stay between 0 and 0.95');
    }
}

/** Translate a linear-in-steps curve to Web Audio ramps. Split at tempo changes
 * and approximate only the curved portions of a linear BPM sweep. */
export function compileCurve(
  kind: 'pitchCurve' | 'gainCurve',
  points: readonly AutomationPoint[],
  position: number,
  span: number,
  tempo: SongSource['tempo'],
  clock: Clock,
): Curve {
  const pitch = kind === 'pitchCurve';
  if (!Array.isArray(points) || !points.length) throw Error(kind + ' requires at least one point');
  const initial = clock.secondsAt(position);
  const out: Point[] = [];
  let prev = 0,
    value = pitch ? 0 : 1,
    shape: Shape | undefined;
  if (points[0]?.[0] !== 0) out.push([0, value]);
  function line(a: number, b: number, x: number, y: number, depth = 0) {
    const from = clock.secondsAt(position + a),
      to = clock.secondsAt(position + b);
    const mid = (a + b) / 2;
    const time = clock.secondsAt(position + mid);
    if (
      depth < 14 &&
      to > from &&
      Math.abs((time - from) / (to - from) - 0.5) * Math.abs(x - y) > (pitch ? 0.025 : 0.0001)
    ) {
      line(a, mid, x, (x + y) / 2, depth + 1);
      line(mid, b, (x + y) / 2, y, depth + 1);
    } else out.push([to - initial, y]);
  }
  /** A straight line in steps, cut where the tempo changes. */
  function straight(from: number, to: number, x: number, y: number) {
    let a = from,
      v = x;
    for (const [at] of tempo ?? []) {
      const cut = at - position;
      if (cut <= from) continue;
      if (cut >= to) break;
      const w = x + ((y - x) * (cut - from)) / (to - from);
      line(a, cut, v, w);
      a = cut;
      v = w;
    }
    line(a, to, v, y);
  }
  for (const [index, point] of points.entries()) {
    if (!Array.isArray(point) || point.length < 2 || point.length > 3)
      throw Error(kind + ' requires [offsetSteps, value] pairs');
    const [step, v, after] = point;
    checkShape(after);
    if (!Number.isFinite(step) || step < 0 || step > span || (index > 0 && step <= prev))
      throw Error(kind + ' offsets must increase strictly within each note attack');
    if (!Number.isFinite(v) || (pitch ? Math.abs(v) > 1200 : v < 0))
      throw Error(kind + (pitch ? ' needs signed cents within ±1200' : ' needs nonnegative multipliers'));
    if (shape === 'hold') {
      const at = clock.secondsAt(position + step) - initial;
      const next = points[index + 1];
      const room = next ? clock.secondsAt(position + next[0]) - initial - at : Infinity;
      out.push([at, value], [at + Math.min(JUMP, room / 2), v]);
    } else if (shape) {
      const y = (k: number) => value + (v - value) * bend(shape as number, k / PIECES);
      const x = (k: number) => prev + ((step - prev) * k) / PIECES;
      for (let k = 0; k < PIECES; k++) straight(x(k), x(k + 1), y(k), y(k + 1));
    } else straight(prev, step, value, v);
    prev = step;
    value = v;
    shape = after;
  }
  return out;
}

export function noteCurves(
  fx: RowEffects,
  position: number,
  span: number,
  tempo: SongSource['tempo'],
  clock: Clock,
) {
  if (fx.pitchCurve !== undefined && (fx.bendCents !== undefined || fx.slideCents !== undefined))
    throw Error('pitchCurve cannot be combined with bendCents or slideCents');
  return {
    pitch:
      fx.pitchCurve === undefined
        ? undefined
        : compileCurve('pitchCurve', fx.pitchCurve, position, span, tempo, clock),
    gain:
      fx.gainCurve === undefined
        ? undefined
        : compileCurve('gainCurve', fx.gainCurve, position, span, tempo, clock),
  };
}

export function valueAt(curve: Curve, elapsed: number) {
  const i = curve.findIndex(([t]) => t > elapsed);
  if (i < 0) return curve.at(-1)![1];
  if (i === 0) return curve[0]![1];
  const [a, x] = curve[i - 1]!,
    [b, y] = curve[i]!;
  return x + ((y - x) * (elapsed - a)) / (b - a);
}

/** Integrate 2^(cents/1200) for the source cursor at a checkpoint. */
export function sourceSeconds(curve: Curve, elapsed: number) {
  let seconds = 0;
  for (let i = 0; i < curve.length; i++) {
    const [a, x] = curve[i]!;
    if (a >= elapsed) break;
    const [b, y] = curve[i + 1] ?? [elapsed, x];
    const dt = Math.min(elapsed, b) - a;
    const exponent = (Math.LN2 * (y - x) * dt) / ((b - a) * 1200);
    seconds += dt * 2 ** (x / 1200) * (exponent === 0 ? 1 : Math.expm1(exponent) / exponent);
  }
  return seconds;
}

/** Seconds a voice takes to play `source` seconds of its recording. */
export function secondsUntil(curve: Curve, source: number) {
  const last = curve.at(-1)!;
  const through = sourceSeconds(curve, last[0]);
  if (source >= through) return last[0] + (source - through) / 2 ** (last[1] / 1200);
  // Invert the monotone source cursor, even for descending and multi-segment ramps.
  let low = 0,
    high = last[0];
  for (let i = 0; i < 36; i++) {
    const mid = (low + high) / 2;
    if (sourceSeconds(curve, mid) <= source) low = mid;
    else high = mid;
  }
  return low;
}

export function scheduleCurve(param: AudioParam, curve: Curve, start: number, elapsed: number) {
  param.setValueAtTime(valueAt(curve, elapsed), start);
  for (const [t, value] of curve)
    if (t > elapsed) param.linearRampToValueAtTime(value, start + (t - elapsed));
}
