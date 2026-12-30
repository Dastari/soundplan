// Optional soundplan/nam entry point. The application supplies the compiled
// Soundplan module and its own licensed model. No automatic audio downloads.
interface Abi extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  nam_reserve(size: number): number;
  nam_load(rate: number): number;
  nam_buffer(): number;
  nam_process(frames: number): number;
  nam_reset(): void;
}

/** Per-channel bounds shared with soundplan-dsp. */
export const NAM_MAX_BYTES = 1 << 20;
export const NAM_BLOCK_FRAMES = 512;

function check(code: number) {
  if (code === 0) return;
  const problems = [
    '',
    'invalid file size',
    'malformed model or invalid weights',
    'unsupported or excessive configuration',
    'model and stream sample rates must match',
    'invalid block length',
    'non-finite audio',
    'no loaded model',
  ];
  throw Error('NAM: ' + (problems[code] ?? 'unknown DSP error'));
}

function validate(bytes: Uint8Array, rate: number) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > NAM_MAX_BYTES) check(1);
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) check(4);
}

/** One mono stream. Compile the trusted WASM module once and share it.
 * A fresh instance owns all delay lines and recurrent state for this stream. */
export class NamProcessor {
  private readonly api: Abi;
  private readonly block: Float32Array;

  constructor(module: WebAssembly.Module, model: Uint8Array, sampleRate: number) {
    validate(model, sampleRate);
    const api = (this.api = new WebAssembly.Instance(module).exports as Abi);
    const address = api.nam_reserve(model.byteLength);
    if (!address) check(1);
    new Uint8Array(api.memory.buffer, address, model.byteLength).set(model);
    check(api.nam_load(sampleRate));
    // Take the view only after construction, which can grow WASM memory.
    this.block = new Float32Array(api.memory.buffer, api.nam_buffer(), NAM_BLOCK_FRAMES);
  }

  /** Process one to 512 mono frames. Omit output for in-place operation. */
  process(input: Float32Array, output = input): void {
    const n = input.length;
    if (n === 0 || n > NAM_BLOCK_FRAMES || output.length !== n) check(5);
    this.block.set(input);
    check(this.api.nam_process(n));
    for (let i = 0; i < n; i++) output[i] = this.block[i]!;
  }

  /** Return to the initial, prewarmed state between streams. */
  reset(): void {
    this.api.nam_reset();
  }
}

const installed = new WeakMap<BaseAudioContext, Promise<void>>();

/** Create before starting the audio clock. Initialization includes model prewarm.
 * Connect the returned node between a dry source and a protected destination. */
export async function createNamNode(
  context: BaseAudioContext,
  module: WebAssembly.Module,
  model: Uint8Array,
  options: { channels?: 1 | 2; workletUrl?: URL | string } = {},
) {
  validate(model, context.sampleRate);
  const channels = options.channels ?? 1;
  if (channels !== 1 && channels !== 2) throw Error('NAM expects mono or stereo');
  if (!context.audioWorklet) throw Error('NAM requires AudioWorklet');
  let ready = installed.get(context);
  if (!ready) {
    ready = context.audioWorklet.addModule(options.workletUrl ?? new URL('./nam-worklet.js', import.meta.url));
    installed.set(context, ready);
  }
  try {
    await ready;
  } catch (e) {
    installed.delete(context);
    throw e;
  }
  const node = new AudioWorkletNode(context, 'soundplan-nam', {
    channelCount: channels,
    channelCountMode: 'explicit',
    outputChannelCount: [channels],
    // Copy exactly this view, even if the caller provided a small slice of a large file.
    processorOptions: { module, bytes: new Uint8Array(model), channels },
  });
  function dispose() {
    node.disconnect();
    node.port.postMessage('stop');
    node.port.close();
  }
  try {
    await new Promise<void>((resolve, reject) => {
      node.onprocessorerror = () => reject(Error('NAM worklet failed to start'));
      node.port.onmessage = ({ data }) => (data === 'ready' ? resolve() : reject(Error(String(data))));
    });
  } catch (e) {
    dispose();
    throw e;
  } finally {
    node.port.onmessage = node.onprocessorerror = null;
  }
  return { node, dispose };
}
