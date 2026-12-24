import type { Insert } from './types.js';

/** Build a native strip, exposing its AudioParams for score automation. */
export function inserts(
  context: BaseAudioContext,
  source: AudioNode,
  chain: readonly Insert[] = [],
  params = new Map<string, AudioParam>(),
  sources: Set<AudioScheduledSourceNode>,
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
      const node = filter(
        fx.type === 'eq' ? 'peaking' : 'lowpass',
        fx.hz,
        fx.q,
        fx.type === 'eq' ? fx.db : 0,
      );
      bind('hz', node.frequency);
      bind('q', node.Q);
      if (fx.type === 'eq') bind('db', node.gain);
      else if (fx.depth) bind('rate', modulate(node.detune, fx.rate ?? 0.2, fx.depth));
    } else if (fx.type === 'compressor') {
      const comp = context.createDynamicsCompressor();
      comp.threshold.value = fx.threshold;
      comp.ratio.value = fx.ratio;
      bind('threshold', comp.threshold);
      bind('ratio', comp.ratio);
      output = output.connect(comp);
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
