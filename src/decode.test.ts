import { expect, it } from 'vitest';
import { decodeClip, gaplessRange } from './decode.js';

it('aligns WebKit and gapless decoders for a padded sample', async () => {
  for (const [file, frames] of [['sample', 460174]] as const) {
    const bytes = new ArrayBuffer(256);
    const view = new DataView(bytes);
    view.setUint16(0, 0xfffb);
    view.setUint32(36, 0x58696e67);
    view.setUint32(40, 15);
    const count = Math.ceil((frames + 1200) / 1152);
    view.setUint32(44, count);
    view.setUint32(176, (576 << 12) + (count * 1152 - frames - 576));
    const range = gaplessRange(bytes)!;
    expect(range).toMatchObject({ frames, offset: 1105, rate: 44100 });
    for (const rate of [44100, 48000]) {
      const raw = {
        length: Math.round((range.padded * rate) / 44100),
        sampleRate: rate,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array([0]),
      };
      const ctx = {
        decodeAudioData: async () => raw,
        createBuffer: (_: number, length: number) => ({ length, copyToChannel() {} }),
      };
      const trimmed = await decodeClip(ctx as unknown as BaseAudioContext, bytes);
      expect(trimmed.length).toEqual(Math.round((frames * rate) / 44100));
      raw.length = trimmed.length;
      expect(await decodeClip(ctx as unknown as BaseAudioContext, bytes)).toBe(raw);
    }
  }
});
