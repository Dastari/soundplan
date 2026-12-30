// Executed only in AudioWorkletGlobalScope.
import { NamProcessor } from './nam.js';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof NamWorklet): void;

class NamWorklet extends AudioWorkletProcessor {
  private readonly amps: NamProcessor[] = [];
  private active = false;

  constructor({
    processorOptions,
  }: {
    processorOptions: { module: WebAssembly.Module; bytes: Uint8Array; channels: number };
  }) {
    super();
    const { module, bytes, channels } = processorOptions;
    try {
      if (channels !== 1 && channels !== 2) throw Error('NAM expects mono or stereo');
      for (let i = 0; i < channels; i++) this.amps.push(new NamProcessor(module, bytes, sampleRate));
      this.active = true;
      this.port.onmessage = ({ data }) => {
        if (data === 'stop') this.active = false;
      };
      this.port.postMessage('ready');
    } catch (e) {
      this.port.postMessage(String(e));
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (!this.active) return false;
    for (let i = 0; i < this.amps.length; i++) {
      const out = outputs[0]![i]!;
      // Advance the existing history with silence even when the input disconnects.
      this.amps[i]!.process(inputs[0]![i] ?? out, out);
    }
    return true;
  }
}

registerProcessor('soundplan-nam', NamWorklet);
