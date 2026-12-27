import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Player, phraseTake } from './player.js';
import type { SongSource } from './types.js';

type Ramp = [type: string, value: number, time: number];
/** Just enough of Web Audio to record when each clip starts and how its gain moves. */
function bench() {
  const played: { file: string; at: number; offset: number; length: number; first: number; ramps: Ramp[] }[] =
    [];
  const ending: { time: number; done: () => void }[] = [];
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
        start(
          this: { to: { gain: { value: number; ramps: Ramp[] } }; buffer: { file: string } },
          ...a: number[]
        ) {
          ending.push({ time: a[0]! + a[2]!, done: () => (this as { onended?: () => void }).onended?.() });
          played.push({
            file: this.buffer.file,
            at: a[0]!,
            offset: a[1]!,
            length: a[2]!,
            first: this.to.gain.value,
            ramps: this.to.gain.ramps,
          });
        },
        stop() {},
      }),
  };
  const end = (now: number) => {
    for (const e of ending.splice(0))
      if (e.time <= now) e.done();
      else ending.push(e);
  };
  return { context: context as unknown as BaseAudioContext, played, end };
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
  expect([a!.first, b!.first]).toEqual([1, 0]);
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

it('waits in the hold of a named section and ends one without a hold', async () => {
  const clips = [
    { step: 0, file: 'greet', frames: 96000 },
    { step: 16, file: 'hold', frames: 96000 },
    { step: 32, file: 'bye', frames: 192000 },
  ];
  const sections = [
    { name: 'greet', entry: 0, exit: 2, hold: 1 },
    { name: 'bye', entry: 2, exit: 3 },
  ];
  const layer = { name: 'piano', floor: 1, quantize: 'bar', fadeBeats: 1, clips };
  const story = { ...score, loopBars: 4, sections, recording: [layer] } as unknown as SongSource;
  const { context, played } = bench();
  const player = new Player(context, {} as AudioNode, (f) => f);
  await player.load(story);
  player.play({ at: 0, section: 'greet', repeat: true, offlineSeconds: 7 });
  expect(played.map((p) => [p.file, p.at])).toEqual([
    ['greet', 0],
    ['hold', 2],
    ['hold', 4],
    ['hold', 6],
  ]);
  expect(player.holding).toBe(false);
  (context as { currentTime: number }).currentTime = 5;
  expect(player.holding).toBe(true);
  expect(player.position).toBe(3);
  played.length = 0;
  player.play({ at: 5, section: 'bye', repeat: true, offlineSeconds: 7 });
  // The clip runs on past the section, so it is faded where the section ends.
  expect(played).toMatchObject([{ file: 'bye', at: 5, length: 2 }]);
  expect(played[0]!.ramps.at(-1)).toEqual(['ramp', 0, 7]);
  expect(() => player.play({ section: 'other' })).toThrow('Unknown section other');
  player.dispose();
});

describe('streaming', () => {
  it('loads the same score again without the network, and another one with it', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (file: string) => (asked.push(file), new Response(file)));
    const player = new Player(bench().context, {} as AudioNode, (f) => f);
    const layer = { name: 'guitar', floor: 1, quantize: 'bar', fadeBeats: 1, clips };
    const song = { ...score, recording: [layer] } as unknown as SongSource;
    await player.load(song, { ahead: 1 });
    await player.load(song, { ahead: 1, from: 1.5 });
    expect(asked).toEqual(['a', 'b']);
    await player.load({ ...song }, { ahead: 1 });
    expect(asked).toEqual(['a', 'b', 'a']);
    player.dispose();
  });
  const clips = [0, 16].map((step, i) => ({
    step,
    file: 'ab'[i]!,
    frames: 96000,
    takes: [{ file: 'cd'[i]! }],
  }));
  async function stream(missing?: string) {
    vi.stubGlobal(
      'fetch',
      async (file: string) => new Response(file, { status: file === missing ? 404 : 200 }),
    );
    const { context, played, end } = bench();
    const player = new Player(context, {} as AudioNode, (f) => f, 2 * 144000 * 2 * 4);
    const layer = { name: 'guitar', floor: 1, quantize: 'bar', fadeBeats: 1, clips };
    await player.load({ ...score, recording: [layer] } as unknown as SongSource, { ahead: 1.5 });
    return { player, played, end, context: context as { currentTime: number } };
  }
  it('decodes only what is about to sound and stays inside a small budget', async () => {
    const { player, played, end, context } = await stream();
    expect(player.bytes).toBe(144000 * 8);
    player.play({ at: 0, repeat: true, offlineSeconds: 16 });
    for (let t = 0; t <= 14; t += 0.5) {
      context.currentTime = t;
      end(t);
      await player.fill();
      expect(player.bytes).toBeLessThanOrEqual(2 * 144000 * 8);
    }
    expect(played.map((p) => p.file).join('')).toBe('abcdabcd');
    expect(played.map((p) => p.at)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(player.missed).toBe(0);
    player.dispose();
  });
  it('joins a late phrase in the right place and keeps going after a failed one', async () => {
    const { player, played, end, context } = await stream('b');
    player.play({ at: 0, repeat: true, offlineSeconds: 16 });
    context.currentTime = 1;
    await player.fill();
    expect(player.missed).toBe(1);
    context.currentTime = 4.5;
    end(4.5);
    await player.fill();
    expect(played.map((p) => p.file).join('')).toBe('acd');
    expect(played[1]!.at).toBeCloseTo(4.51);
    expect(played[1]!.offset).toBeCloseTo(0.51);
    expect(player.missed).toBe(2);
    player.dispose();
  });
});

describe('deferred layers', () => {
  const base = {
    name: 'base',
    floor: 1,
    ceiling: 0,
    quantize: 'beat',
    fadeBeats: 1,
    clips: [{ step: 0, file: 'base', frames: 192000 }],
  };
  const extra = {
    ...base,
    name: 'extra',
    floor: 0,
    ceiling: 1,
    clips: [
      { step: 0, file: 'first', frames: 192000, offset: 0.2, takes: [{ file: 'second', offset: 0.3 }] },
    ],
  };
  const music = { ...score, recording: [base, extra] } as unknown as SongSource;
  it('joins the current take, keeps alternate passes and does not download a silent layer', async () => {
    const { context, played } = bench();
    const asked: string[] = [];
    const player = new Player(context, {} as AudioNode, (f) => (asked.push(f), f));
    await player.load(music, { ahead: 8, deferLayers: [1] });
    expect(player.bytes).toBe(144000 * 8);
    player.play({ at: 0, intensity: 0, repeat: true, offlineSeconds: 16 });
    await player.fill();
    expect(asked).toEqual(['base']);
    (context as { currentTime: number }).currentTime = 4.5;
    await Promise.all([player.prepareLayer(1), player.prepareLayer(1)]);
    player.setIntensity(1);
    expect(played.filter((p) => p.file !== 'base').map((p) => [p.file, p.at, p.offset])).toEqual([
      ['second', 4.5, 0.8],
      ['first', 8, 0.2],
      ['second', 12, 0.3],
    ]);
    expect(asked).toEqual(['base', 'second', 'first']);
    expect(player.missed).toBe(0);
    player.dispose();
  });
  it('keeps the base intact on failure and allows a retry', async () => {
    const { context, played } = bench();
    const player = new Player(context, {} as AudioNode, (f) => f);
    await expect(player.load(music, { ahead: 8, deferLayers: [0] })).rejects.toThrow(/zero floor/);
    await player.load(music, { ahead: 8, deferLayers: [1] });
    player.play({ at: 0, intensity: 0, repeat: true, offlineSeconds: 8 });
    vi.stubGlobal(
      'fetch',
      async (file: string) => new Response(file, { status: file === 'second' ? 404 : 200 }),
    );
    await expect(player.prepareLayer(1)).rejects.toThrow(/Missing phrase/);
    expect(() => player.setIntensity(1)).toThrow(/prepareLayer/);
    expect(player.bytes).toBe(144000 * 8);
    expect(played.every((p) => p.file === 'base')).toBe(true);
    vi.stubGlobal('fetch', async (file: string) => new Response(file));
    await player.prepareLayer(1);
    expect(played.some((p) => p.file === 'second')).toBe(true);
    player.dispose();
  });
});

it('discards a deferred fetch that outlives its transport', async () => {
  const { context, played } = bench();
  const player = new Player(context, {} as AudioNode, (f) => f);
  const layer = {
    name: 'base',
    floor: 1,
    quantize: 'beat',
    fadeBeats: 1,
    clips: [{ step: 0, file: 'base', frames: 96000 }],
  };
  const song = {
    ...score,
    recording: [layer, { ...layer, floor: 0, clips: [{ step: 0, file: 'extra', frames: 96000 }] }],
  } as unknown as SongSource;
  await player.load(song, { ahead: 8, deferLayers: [1] });
  player.play({ at: 0, intensity: 0, offlineSeconds: 4 });
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', () => pending.promise);
  const preparation = player.prepareLayer(1);
  player.stop();
  pending.resolve(new Response('extra'));
  await expect(preparation).rejects.toThrow(/cancelled/);
  expect(played.map((p) => p.file)).toEqual(['base']);
  player.dispose();
});
