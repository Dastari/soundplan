import type { RowEffects, SongSource } from './types.js';

type Point = readonly [offset: number, value: number];
export type Curve = readonly Point[];
type Clock = { secondsAt(step: number): number };

/** Translate a linear-in-steps curve to Web Audio ramps. Split at tempo changes
 * and approximate only the curved portions of a linear BPM sweep. */
export function compileCurve(
  kind: 'pitchCurve' | 'gainCurve',
  points: Curve,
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
    value = pitch ? 0 : 1;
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
  for (const [index, point] of points.entries()) {
    if (!Array.isArray(point) || point.length !== 2)
      throw Error(kind + ' requires [offsetSteps, value] pairs');
    const [step, v] = point;
    if (!Number.isFinite(step) || step < 0 || step > span || (index > 0 && step <= prev))
      throw Error(kind + ' offsets must increase strictly within each note attack');
    if (!Number.isFinite(v) || (pitch ? Math.abs(v) > 1200 : v < 0))
      throw Error(kind + (pitch ? ' needs signed cents within ±1200' : ' needs nonnegative multipliers'));
    let a = prev,
      x = value;
    for (const [at] of tempo ?? []) {
      const cut = at - position;
      if (cut <= prev) continue;
      if (cut >= step) break;
      const y = value + ((v - value) * (cut - prev)) / (step - prev);
      line(a, cut, x, y);
      a = cut;
      x = y;
    }
    line(a, step, x, v);
    prev = step;
    value = v;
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
