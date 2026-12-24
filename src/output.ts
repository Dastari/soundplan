const modules = new WeakMap<BaseAudioContext, Promise<void>>();
/** Attach once after a mixer. Pass a served worklet URL in bundled clients. */
export async function protectOutput(
  context: BaseAudioContext,
  destination: AudioNode,
  url = new URL('./peak.js', import.meta.url),
) {
  if (context.audioWorklet) {
    try {
      let module = modules.get(context);
      if (!module) {
        module = context.audioWorklet.addModule(url);
        modules.set(context, module);
      }
      await module;
      const input = new AudioWorkletNode(context, 'soundplan-peak', { outputChannelCount: [2] });
      input.connect(destination);
      return {
        input,
        mode: 'oversampled' as const,
        dispose() {
          input.disconnect();
          input.port.postMessage('stop');
          input.port.close();
        },
      };
    } catch {
      modules.delete(context);
    }
  }
  const input = context.createWaveShaper();
  input.oversample = '2x';
  input.curve = Float32Array.from({ length: 4097 }, (_, i) => {
    const x = i / 2048 - 1;
    return Math.abs(x) < 0.7 ? x : Math.sign(x) * (0.7 + 0.14 * Math.tanh((Math.abs(x) - 0.7) / 0.14));
  });
  input.connect(destination);
  return {
    input,
    mode: 'soft ceiling' as const,
    dispose() {
      input.disconnect();
    },
  };
}
