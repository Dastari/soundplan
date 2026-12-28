import type { Beat } from './master.js';
import type { Insert } from './types.js';

/** The ranges a high-gain amp accepts. */
const HIGH_GAIN = {
  drive: [0, 60],
  input: [-36, 36],
  output: [-48, 24],
  bassCut: [20, 1000],
  tone: [1000, 16000],
} as const;

/** A curve for signals up to four times full scale. Silence in is silence out. */
const shape = (f: (x: number) => number) =>
  Float32Array.from({ length: 8193 }, (_, i) => f(i / 1024 - 4) - f(0));

/** Build a native strip, exposing its AudioParams for score automation. */
export function inserts(
  context: BaseAudioContext,
  source: AudioNode,
  chain: readonly Insert[] = [],
  params = new Map<string, AudioParam>(),
  sources: Set<AudioScheduledSourceNode>,
  beat: Beat = { seconds: 0.5, longest: 0.5, follow: [] },
) {
  let output = source;
  function filter(type: BiquadFilterType, hz: number, q = 0.7, db = 0) {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = hz;
    node.Q.value = q;
    node.gain.value = db;
    output = output.connect(node);
    return node;
  }
  function modulate(target: AudioParam, rate: number, depth: number) {
    const wave = context.createOscillator(),
      amount = context.createGain();
    wave.frequency.value = rate;
    amount.gain.value = depth;
    wave.connect(amount).connect(target);
    wave.start();
    sources.add(wave);
    return wave.frequency;
  }
  /** A gain in decibels, so that a ramp is even to the ear. A shelf from 0 Hz up is a plain gain. */
  const decibels = (db: number) => filter('highshelf', 0, 0, db).gain;
  function saturate(curve: Float32Array<ArrayBuffer>, oversample: OverSampleType) {
    const node = context.createWaveShaper(),
      scale = context.createGain();
    node.oversample = oversample;
    node.curve = curve;
    scale.gain.value = 0.25;
    output = output.connect(scale).connect(node);
  }
  for (const [i, fx] of chain.entries()) {
    const bind = (name: string, param: AudioParam) => params.set(i + '.' + name, param);
    if (fx.type === 'width') {
      if (!Number.isFinite(fx.width) || fx.width < 0 || fx.width > 4)
        throw Error('Stereo width must be between 0 and 4');
      // M=(L+R)/2. Scale only the difference from the centre. Explicit
      // stereo ensures mono inputs stay centred even at maximum width.
      const stereo = context.createGain();
      stereo.channelCount = 2;
      stereo.channelCountMode = 'explicit';
      const mid = context.createGain();
      mid.channelCount = 1;
      mid.channelCountMode = 'explicit';
      const negative = context.createGain();
      negative.gain.value = -1;
      const side = context.createGain();
      side.gain.value = fx.width;
      const sum = context.createGain();
      output.connect(stereo);
      stereo.connect(mid).connect(sum);
      mid.connect(negative).connect(side);
      stereo.connect(side).connect(sum);
      bind('width', side.gain);
      output = sum;
    } else if (fx.type === 'eq' || fx.type === 'filter') {
      const type =
        fx.type === 'eq'
          ? ({ peak: 'peaking', lowShelf: 'lowshelf', highShelf: 'highshelf' } as const)[fx.shape ?? 'peak']
          : (fx.mode ?? 'lowpass');
      if (!type || (fx.type === 'filter' && !['lowpass', 'highpass', 'bandpass'].includes(type)))
        throw Error('Invalid ' + fx.type + ' type');
      const node = filter(type, fx.hz, fx.q, fx.type === 'eq' ? fx.db : 0);
      bind('hz', node.frequency);
      bind('q', node.Q);
      if (fx.type === 'eq') bind('db', node.gain);
      else if (fx.depth) bind('rate', modulate(node.detune, fx.rate ?? 0.2, fx.depth));
    } else if (fx.type === 'cabinet') {
      // A closed cabinet after the amp. Broad low resonance and a steep top roll-off.
      const resonance = fx.resonance ?? 110,
        presence = fx.presence ?? 1,
        cutoff = fx.cutoff ?? 4900;
      if (
        !(
          resonance >= 60 &&
          resonance <= 200 &&
          presence >= -12 &&
          presence <= 12 &&
          cutoff >= 1800 &&
          cutoff <= 10000
        )
      )
        throw Error('Invalid cabinet settings');
      bind('resonance', filter('peaking', resonance, 1.2, 2.4).frequency);
      filter('peaking', 370, 0.8, -1.8);
      bind('presence', filter('peaking', 2200, 0.9, presence).gain);
      filter('peaking', 3900, 1.8, -2.5);
      bind('cutoff', filter('lowpass', cutoff, -3).frequency);
      filter('lowpass', Math.min(12000, cutoff * 1.25), -3);
    } else if (fx.type === 'room') {
      if (!(fx.size >= 0.25 && fx.size <= 3 && fx.mix >= 0 && fx.mix <= 1))
        throw Error('Invalid room settings');
      // Feed-forward taps only. Keep the direct sound and avoid feedback tails between states.
      const dry = output,
        sum = context.createGain(),
        wet = context.createGain();
      dry.connect(sum);
      const damp = filter('lowpass', 5200, -3);
      for (const [seconds, pan, level] of [
        [0.009, -0.6, 0.33],
        [0.014, 0.5, 0.28],
        [0.021, 0.2, 0.21],
        [0.032, -0.3, 0.16],
      ] as const) {
        const delay = context.createDelay(0.11),
          seat = context.createStereoPanner(),
          gain = context.createGain();
        delay.delayTime.value = seconds * fx.size;
        seat.pan.value = pan;
        gain.gain.value = level;
        damp.connect(delay).connect(seat).connect(gain).connect(wet);
      }
      wet.gain.value = fx.mix;
      bind('mix', wet.gain);
      wet.connect(sum);
      output = sum;
    } else if (fx.type === 'compressor') {
      const comp = context.createDynamicsCompressor();
      comp.threshold.value = fx.threshold;
      comp.ratio.value = fx.ratio;
      for (const name of ['attack', 'release', 'knee'] as const) {
        const value = fx[name];
        if (value === undefined) continue;
        if (!(value >= 0 && value <= (name === 'knee' ? 40 : 1))) throw Error('Invalid compressor ' + name);
        comp[name].value = value;
        bind(name, comp[name]);
      }
      bind('threshold', comp.threshold);
      bind('ratio', comp.ratio);
      output = output.connect(comp);
    } else if (fx.type === 'delay') {
      const { beats, feedback, mix, tone = 6000 } = fx;
      if (!(beats > 0 && beats <= 8 && feedback >= 0 && feedback <= 0.95 && mix >= 0 && mix <= 1))
        throw Error('Invalid delay settings');
      if (!(tone >= 200 && tone <= 20000)) throw Error('Invalid delay tone');
      // The time is beats times the seconds of a beat, so either one can move while it plays.
      const count = context.createConstantSource(),
        length = context.createGain(),
        line = context.createDelay(Math.min(179, 8 * beat.longest + 0.1));
      count.offset.value = beats;
      length.gain.value = beat.seconds;
      beat.follow.push(length.gain);
      line.delayTime.value = 0;
      count.connect(length).connect(line.delayTime);
      count.start();
      sources.add(count);
      const sum = context.createGain(),
        again = context.createGain(),
        wet = context.createGain();
      again.gain.value = feedback;
      wet.gain.value = mix;
      output.connect(sum);
      output = output.connect(line);
      bind('tone', filter('lowpass', tone, -3).frequency);
      output.connect(again).connect(line);
      output.connect(wet).connect(sum);
      bind('beats', count.offset);
      bind('feedback', again.gain);
      bind('mix', wet.gain);
      output = sum;
    } else if (fx.type === 'highGain') {
      const { drive, input = 0, output: level = 0, bassCut = 140, tone = 6000 } = fx;
      for (const [name, value] of Object.entries({ drive, input, output: level, bassCut, tone })) {
        const [low, high] = HIGH_GAIN[name as keyof typeof HIGH_GAIN];
        if (!(value >= low && value <= high)) throw Error('Invalid high-gain ' + name);
      }
      // Less bass into the first stage keeps low chords apart. The mids carry the pick.
      bind('input', decibels(input));
      bind('bassCut', filter('highpass', bassCut, -3).frequency);
      filter('peaking', 850, 0.6, 5);
      // One side saturates earlier, like a first valve. Its offset is gone before the second stage.
      saturate(
        shape((x) => Math.tanh(6 * x + 0.25)),
        '2x',
      );
      filter('highpass', 85, -3);
      filter('lowpass', 6500, -3);
      bind('drive', decibels(drive));
      saturate(shape(Math.tanh), '4x');
      filter('highpass', 60, -3);
      filter('peaking', 120, 0.9, 2.5);
      filter('peaking', 420, 0.9, -3.5);
      bind('tone', filter('lowpass', tone, -3).frequency);
      filter('lowpass', 9000, -3);
      const trim = context.createGain();
      trim.gain.value = 0.35;
      output = output.connect(trim);
      bind('output', decibels(level));
    } else if (fx.type === 'tremolo') {
      const gain = context.createGain();
      gain.gain.value = 1 - fx.depth / 2;
      bind('rate', modulate(gain.gain, fx.rate, fx.depth / 2));
      output = output.connect(gain);
    } else {
      const amp = fx.type === 'amp';
      if (amp) {
        filter('highpass', 90);
        filter('peaking', 890, 0.75, 4);
      }
      const drive = context.createGain(),
        shape = context.createWaveShaper(),
        trim = context.createGain();
      drive.gain.value = fx.drive;
      bind('drive', drive.gain);
      shape.oversample = '2x';
      shape.curve = Float32Array.from({ length: 2049 }, (_, j) => Math.tanh(j / 512 - 2));
      trim.gain.value = 1 / Math.sqrt(Math.max(1, fx.drive));
      output = output.connect(drive).connect(shape).connect(trim);
      if (amp) {
        filter('peaking', 125, 1.1, 3);
        filter('peaking', 390, 1.2, -4);
        filter('peaking', 2500, 1.6, 2);
      }
      bind('tone', filter('lowpass', fx.tone ?? (amp ? 4600 : 11000)).frequency);
      if (amp) filter('lowpass', 6500);
    }
  }
  return output;
}
