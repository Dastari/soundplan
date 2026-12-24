// This file runs in AudioWorkletGlobalScope, separate from the control thread.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
const phases = [0.25, 0.5, 0.75].map((frac) => {
  const taps = Float32Array.from({ length: 16 }, (_, k) => {
    const x = k - 7 - frac;
    return (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 8));
  });
  const dc = taps.reduce((a, b) => a + b, 0);
  return taps.map((x) => x / dc);
});
/** Linked stereo lookahead limiter. A windowed sinc estimates inter-sample peaks. */
class Peak extends AudioWorkletProcessor {
  private live = true;
  constructor() {
    super();
    this.port.onmessage = (e) => {
      if (e.data === 'stop') this.live = false;
    };
  }
  private history = [new Float32Array(256), new Float32Array(256)];
  private cursor = 0;
  private gain = 1;
  private hold = 0;
  private recovery = 1 - Math.exp(-1 / (0.09 * sampleRate));
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (!this.live) return false;
    const input = inputs[0]!,
      out = outputs[0]!;
    for (let i = 0; i < out[0]!.length; i++) {
      let peak = 0;
      for (let ch = 0; ch < 2; ch++) {
        const h = this.history[ch]!;
        h[this.cursor] = input[ch]?.[i] ?? input[0]?.[i] ?? 0;
        peak = Math.max(peak, Math.abs(h[(this.cursor - 8) & 255]!));
        for (const phase of phases) {
          let v = 0;
          for (let k = 0; k < 16; k++) v += h[(this.cursor - 15 + k) & 255]! * phase[k]!;
          peak = Math.max(peak, Math.abs(v));
        }
      }
      const target = Math.min(1, 0.84 / Math.max(peak, 0.000001));
      if (target < this.gain) {
        this.gain = target;
        this.hold = 96;
      } else if (this.hold > 0) this.hold--;
      else this.gain += (target - this.gain) * this.recovery;
      for (let ch = 0; ch < 2; ch++) out[ch]![i] = this.gain * this.history[ch]![(this.cursor - 72) & 255]!;
      this.cursor = (this.cursor + 1) & 255;
    }
    return true;
  }
}
registerProcessor('soundplan-peak', Peak);
export {};
