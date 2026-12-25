import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Player, phraseTake } from './player.js';
import type { SongSource } from './types.js';

type Ramp = [type: string, value: number, time: number];
/** Just enough of Web Audio to record when each clip starts and how its gain moves. */
function bench() {
  const played: { file: string; at: number; offset: number; length: number; ramps: Ramp[] }[] = [];
  const param = () => {
    const ramps: Ramp[] = [];
    const add = (type: string) => (value: number, time: number) => void ramps.push([type, value, time]);
    return {
      value: 1,
      ramps,
      setValueAtTime: add('set'),
      linearRampToValueAtTime: add('ramp'),
      setTargetAtTime() {},
      cancelScheduledValues() {},
    };
  };
  const node = (extra = {}) => ({
    to: undefined as unknown,
    connect<T>(target: T) {
      this.to = target;
      return target;
    },
    disconnect() {},
    ...extra,
  });
  const context = {
    currentTime: 0,
    sampleRate: 48000,
    decodeAudioData: async (bytes: ArrayBuffer) => ({
      file: new TextDecoder().decode(bytes),
      duration: 3,
      length: 144000,
      numberOfChannels: 2,
      sampleRate: 48000,
    }),
    createGain: () => node({ gain: param() }),
    createStereoPanner: () => node({ pan: param() }),
    createBufferSource: () =>
      node({
        buffer: undefined as unknown as { file: string },
        start(this: { to: { gain: { ramps: Ramp[] } }; buffer: { file: string } }, ...a: number[]) {
          played.push({
            file: this.buffer.file,
            at: a[0]!,
            offset: a[1]!,
            length: a[2]!,
            ramps: this.to.gain.ramps,
          });
        },
        stop() {},
      }),
  };
  return { context: context as unknown as BaseAudioContext, played };
}
const score = {
  name: 'phrases',
  bpm: 120,
  swing: 0,
  stepsPerBeat: 4,
  beatsPerBar: 4,
  loopBars: 2,
  masterGainDb: 0,
  channels: [],
  patterns: {},
  sections: [{ name: 'loop', entry: 0, exit: 2, repeat: true }],
} as unknown as SongSource;
beforeEach(() => void vi.stubGlobal('fetch', async (file: string) => new Response(file)));
afterEach(() => void vi.unstubAllGlobals());

async function play(clips: object[], seconds: number, repeat = true) {
  const { context, played } = bench();
  const player = new Player(context, {} as AudioNode, (f) => f);
  const layer = { name: 'guitar', floor: 1, quantize: 'bar', fadeBeats: 1 };
  const song = { ...score, recording: [{ ...layer, clips }] } as unknown as SongSource;
  await player.load(song);
  player.play({ at: 1, repeat, offlineSeconds: seconds });
  player.dispose();
  return played;
}

it('crossfades joined clips before the bar line and leaves the first attack whole', async () => {
  const played = await play(
    [
      { step: 0, file: 'a', frames: 96000, offset: 0.1, join: 0.02 },
      { step: 16, file: 'b', frames: 96000, offset: 0.1, join: 0.02, gain: 0.5 },
    ],
    4,
    false,
  );
  const [a, b] = played;
  expect(a!.at).toBe(1);
  expect(a!.offset).toBeCloseTo(0.1);
  expect(a!.ramps.at(-1)).toEqual(['ramp', 0, 3]);
  expect(a!.ramps.at(-2)![2]).toBeCloseTo(2.98);
  expect(b!.at).toBeCloseTo(2.98);
  expect(b!.offset).toBeCloseTo(0.08);
  expect(b!.ramps[0]![1]).toBe(0);
  expect(b!.ramps[1]![1]).toBe(0.5);
  expect(b!.ramps[1]![2]).toBeCloseTo(3);
});

it('plays the next take on each pass and starts over after the last one', async () => {
  const clip = {
    step: 0,
    file: 'a',
    frames: 96000,
    takes: [
      { file: 'b', offset: 0.5 },
      { file: 'c', gain: 0 },
    ],
  };
  const played = await play([clip], 17);
  expect(played.slice(0, 4).map((p) => p.file)).toEqual(['a', 'b', 'c', 'a']);
  expect(played.slice(0, 4).map((p) => p.at)).toEqual([1, 5, 9, 13]);
  expect(played[1]!.offset).toBe(0.5);
  expect(phraseTake({ ...clip, takes: undefined }, 7).file).toBe('a');
});

it('rejects a join without enough recording before the step', async () => {
  const clip = { step: 16, file: 'a', frames: 96000, offset: 0.01, join: 0.02 };
  await expect(play([clip], 4)).rejects.toThrow(/lead-in/);
});
