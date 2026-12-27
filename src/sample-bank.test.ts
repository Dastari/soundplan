import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { SampleBank, noteWindow, packedSamples, sampleZone, type InstrumentMap } from './sample-bank.js';
import { compileSong, Sequencer } from './sequencer.js';
import type { SongSource } from './types.js';

const source: SongSource = {
  name: 'study',
  bpm: 60,
  stepsPerBeat: 4,
  beatsPerBar: 4,
  swing: 0,
  loopBars: 1,
  masterGainDb: 0,
  tempo: [[8, 120]],
  intensity: [
    [0, 0],
    [8, 2],
  ],
  channels: [{ patch: 'pluck', sample: 'upright', patterns: ['a', 'a'], vol: 1 }],
  patterns: { a: { steps: 8, notes: [[0, 'C4', 4, 0.6, { delay: 0.5, retrigger: 2, slideCents: 40 }]] } },
};

it('keeps delayed attacks, repeated orders and checkpoints on one tempo map', () => {
  const song = compileSong(source);
  expect(song.lengthSeconds).toBe(3);
  expect(song.notes.map((note) => note.startSeconds)).toEqual([0.125, 0.5625, 2.0625, 2.28125]);
  const setIntensity = vi.fn();
  const sequencer = new Sequencer({
    currentTime: () => 0,
    playVoice: vi.fn(),
    setIntensity,
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
  });
  sequencer.start(song, { at: 0, loop: true, fromStep: 9.5 });
  expect(sequencer.positionSteps(0)).toBe(9.5);
  expect(sequencer.positionSteps(0.8125)).toBeCloseTo(0);
  expect(setIntensity.mock.calls).toEqual([
    [2, 0, 0.03],
    [0, 0.8125, 1],
  ]);
});

it('rejects unsafe automation and invalid effects before starting a deck', () => {
  expect(() => compileSong({ ...source, intensity: [[3, 1]] })).toThrow();
  expect(() =>
    compileSong({
      ...source,
      tempo: [
        [4, 75],
        [3, 80],
      ],
    }),
  ).toThrow();
  expect(() =>
    compileSong({ ...source, patterns: { a: { steps: 8, notes: [[0, 'A3', 2, 1, { retrigger: 999 }]] } } }),
  ).toThrow();
});

it('integrates in-bar ramps and mixed meters, with beat-synchronous layer entries after a checkpoint', () => {
  const song = compileSong({
    ...source,
    loopBars: 3,
    meter: [
      [1, 3, 4],
      [2, 5, 8],
    ],
    tempo: [
      [2, 60],
      [10, 120, 'linear'],
      [24, 48, 'linear'],
    ],
    intensity: [
      [4, 1],
      [30, 3],
    ],
  });
  expect(song.barSteps).toEqual([0, 16, 28, 38]);
  expect(song.beatAt(30)).toBe(2);
  expect(song.secondsAt(10)).toBeCloseTo(0.5 + 2 * Math.log(2), 10);
  for (let step = 0; step <= 38; step += 0.125)
    expect(song.stepAt(song.secondsAt(step))).toBeCloseTo(step, 9);
  const setIntensity = vi.fn();
  const seq = new Sequencer({
    currentTime: () => 0,
    playVoice: vi.fn(),
    setIntensity,
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
  });
  seq.start(song, { at: 0, fromStep: 3.5, loop: false });
  seq.tick(song.lengthSeconds);
  expect(setIntensity).toHaveBeenCalledWith(
    1,
    song.secondsAt(4) - song.secondsAt(3.5),
    song.secondsAt(8) - song.secondsAt(4),
  );
  expect(setIntensity).toHaveBeenCalledWith(3, song.secondsAt(30) - song.secondsAt(3.5), 0.625);
  expect(() => compileSong({ ...source, meter: [[0, 3, 5]] })).toThrow();
  expect(() => compileSong({ ...source, tempo: [[0, 80, 'linear']] })).toThrow();
});

it('repedals on the same clock as a changing tempo, and joins successive bows', () => {
  const grand: SongSource = {
    ...source,
    tempo: [],
    intensity: [],
    channels: [{ patch: 'pluck', sample: 'grand', patterns: ['a'], vol: 1 }],
    patterns: {
      a: {
        steps: 16,
        notes: [
          [0, 'C3', 2],
          [4, 'G4', 2],
          [8, 'E4', 2],
        ],
      },
    },
  };
  const cue = compileSong({
    ...grand,
    pedal: [
      [0, 'down'],
      [4, 'half'],
      [8, 'up'],
    ],
  });
  expect(cue.notes.map((n) => n.holdSeconds)).toEqual([0.5, 0.25, 0]);
  expect(cue.notes[0]!.releaseSeconds!).toBeGreaterThan(cue.notes[2]!.releaseSeconds!);
  expect(compileSong(grand).notes[1]!.holdSeconds).toBeGreaterThan(0);
  expect(() =>
    compileSong({
      ...grand,
      pedal: [
        [2, 'up'],
        [1, 'down'],
      ],
    }),
  ).toThrow();
  const bows = compileSong({
    ...grand,
    channels: [{ patch: 'strings', sample: 'cellos', patterns: ['a'], vol: 1 }],
    patterns: {
      a: {
        steps: 16,
        notes: [
          [0, 'D3', 4],
          [4, 'F3', 4],
        ],
      },
    },
  });
  expect(bows.notes[1]!.bowJoin).toBe(true);
  expect(bows.notes[0]!.releaseSeconds!).toBeGreaterThan(1);

  const custom = compileSong({
    ...bows.source,
    channels: [{ ...bows.source.channels[0]!, sample: 'custom', articulation: 'bowed' }],
  });
  expect(custom.notes[1]!.bowJoin).toBe(true);
  expect(custom.notes[0]!.releaseSeconds!).toBeGreaterThan(custom.notes[1]!.releaseSeconds!);
  const playVoice = vi.fn();
  new Sequencer({
    currentTime: () => 0,
    playVoice,
    setIntensity: vi.fn(),
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
  }).start(custom, { at: 0, fromStep: 2, loop: false });
  expect(playVoice.mock.calls[0]![0]).toMatchObject({ resumed: true, elapsed: 0.5 });
});

it('preserves the old eighth as the new quarter in triple meter on the live clock', () => {
  const song = compileSong({
    ...source,
    bpm: 90,
    loopBars: 3,
    tempo: [[16, 180]],
    meter: [[1, 3, 4]],
    intensity: [
      [16, 2],
      [28, 3],
    ],
  });
  expect(song.secondsAt(16) - song.secondsAt(14)).toBeCloseTo(song.secondsAt(20) - song.secondsAt(16));
  expect(song.secondsAt(28) - song.secondsAt(16)).toBeCloseTo(1);
  const setIntensity = vi.fn();
  const live = new Sequencer({
    currentTime: () => 0,
    playVoice: vi.fn(),
    setIntensity,
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
  });
  live.start(song, { at: 0, loop: false });
  live.tick(song.lengthSeconds);
  expect(setIntensity.mock.calls.map((c) => c[1])).toEqual([song.secondsAt(16), song.secondsAt(28)]);
});

it('tunes the selected alias, including the rate used to resume inside a loop', async () => {
  const { zoneRate } = await import('./sample-bank.js');
  const bank = new SampleBank({
    pickedGuitar: { alias: 'riff', attack: 0.01, release: 0.5 },
    riff: {
      attack: 0.1,
      release: 1,
      zones: [{ file: 'one', root: 71, min: 0, cents: -15, loop: [0.2, 0.6] }],
    },
  });
  const zone = bank.zone('pickedGuitar', 71, 0.6);
  expect(zoneRate(zone, 71)).toBeCloseTo(2 ** (-15 / 1200), 12);
  expect(zoneRate({ ...zone, cents: 15 }, 71)).toBeCloseTo(2 ** (15 / 1200), 12);
  expect(zoneRate({ ...zone, cents: undefined }, 71)).toBe(1);
  const song = compileSong({
    ...source,
    channels: [{ ...source.channels[0]!, sample: 'pickedGuitar' }],
    patterns: { a: { steps: 8, notes: [[0, 'B4', 8, 0.6]] } },
  });
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
  const src = {
    playbackRate: param(),
    detune: param(),
    start: vi.fn(),
    stop: vi.fn(),
    connect: vi.fn((node) => node),
  };
  const ctx = {
    createBufferSource: () => src,
    createGain: () => ({ gain: param(), connect: vi.fn((node) => node) }),
  };
  bank['decoded'].set('one', { duration: 1 } as AudioBuffer);
  bank.play(
    ctx as unknown as BaseAudioContext,
    {
      note: song.notes[0]!,
      channel: song.channels[0]!,
      start: 2,
      duration: 1,
      elapsed: 1,
      resumed: true,
      velocity: 0.6,
    },
    {} as AudioNode,
    new Set(),
  );
  expect(src.playbackRate.value).toBe(zoneRate(zone, 71));
  expect(src.start.mock.calls[0]![1]).toBeCloseTo(zoneRate(zone, 71) - 0.4, 6);
});

it('reads compressed bytes on demand and reports readiness after eviction', async () => {
  const song = compileSong(source);
  const bytes = new ArrayBuffer(100);
  const read = vi.fn(async () => bytes.slice(0));
  const ctx = { decodeAudioData: vi.fn(async () => ({ length: 8, numberOfChannels: 2, sampleRate: 48000 })) };
  const bank = new SampleBank(
    { upright: { attack: 0, release: 0.1, zones: [{ file: 'take', min: 0, root: 60 }] } },
    undefined,
    read,
  );
  expect(bank.ready('take')).toBe(false);
  await bank.prepare(ctx as unknown as BaseAudioContext, song);
  expect(read).toHaveBeenCalledExactlyOnceWith('take');
  expect(bank.ready('take')).toBe(true);
  bank.retain([]);
  expect(bank.ready('take')).toBe(false);
  expect(bank.decodedBytes).toBe(0);
});

it('keeps the selected take envelope and loop through aliases, including a zero attack', () => {
  const map: InstrumentMap = {
    solo: { alias: 'section', attack: 0.1, release: 1 },
    section: {
      attack: 0.2,
      release: 2,
      zones: [
        { file: 'a', root: 60, min: 0 },
        { file: 'b', root: 60, min: 0, attack: 0, release: 0.3, loop: [0.2, 0.4] },
      ],
    },
  };
  const take = (i: number) => sampleZone(map, 'solo', 60, 1, i).instrument;
  expect(take(1)).toMatchObject({ attack: 0.1, release: 1 });
  expect(take(2)).toEqual({ attack: 0, release: 0.3, loop: [0.2, 0.4] });
  map.section!.zones![1]!.release = -1;
  expect(() => take(2)).toThrow(/envelope/);
});

it('ships a measured stereo take and a ledger entry for every performance zone', () => {
  const map: InstrumentMap = JSON.parse(readFileSync('performance/instruments.json', 'utf8'));
  const ledger: { file: string; sha256: string; frames: number }[] = JSON.parse(
    readFileSync('performance/ledger.json', 'utf8'),
  );
  const zones = Object.values(map).flatMap((v) => v.zones!);
  expect(zones.length).toBeGreaterThan(0);
  expect(zones.map((z) => z.file).sort()).toEqual(ledger.map((z) => z.file).sort());
  for (const z of zones) {
    const bytes = readFileSync('performance/' + z.file);
    const header = bytes.indexOf('OpusHead');
    expect(header).toBeGreaterThan(0);
    expect(bytes[header + 9]).toBe(2);
    expect(bytes.readUInt32LE(header + 12)).toBe(48000);
    const row = ledger.find((x) => x.file === z.file)!;
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(row.sha256);
    if (z.loop) {
      expect(z.loop[0]).toBeLessThan(z.loop[1]);
      expect(z.loop[1] * 48000).toBeLessThan(row.frames);
    }
  }
});

it('pins an alternate independently of velocity and preserves subsequent round robin', () => {
  const original = source.patterns.a!.notes[0]!;
  const make = (take: number, sample?: string) =>
    compileSong({
      ...source,
      patterns: {
        ...source.patterns,
        fixed: {
          steps: 8,
          notes: [[original[0], original[1], original[2], original[3], { retrigger: 2, take }]],
        },
      },
      channels: [{ ...source.channels[0]!, sample, patterns: ['fixed', 'a'] }],
    });
  const song = make(3, 'upright');
  expect(song.notes.map((n) => n.take)).toEqual([3, 4, 3, 4]);
  expect(song.notes.map((n) => n.velocity)).toEqual(compileSong(source).notes.map((n) => n.velocity));
  const bank = new SampleBank({
    upright: {
      attack: 0,
      release: 0.2,
      zones: ['a', 'b', 'c'].map((file) => ({ file, root: 60, min: 0 })),
    },
  });
  expect(bank.files(song)).toEqual(new Set(['c', 'a']));
  for (const value of [0, -1, 0.5, 65536, NaN]) expect(() => make(value, 'upright')).toThrow(/take/);
  expect(() => make(1)).toThrow(/requires a sample/);
});

it('omits only the intervening lift of a connected pair', () => {
  const song = compileSong({
    ...source,
    channels: [{ ...source.channels[0]!, patterns: ['a'], articulation: 'bowed' }],
    patterns: {
      a: {
        steps: 16,
        notes: [
          [0, 'C4', 4, 1],
          [4, 'D4', 4, 1],
        ],
      },
    },
  });
  expect(song.notes.map((n) => !!n.joinedToNext)).toEqual([true, false]);
});

it('switches articulations per row and loads the matching recorded lift', () => {
  const contacts = JSON.parse(readFileSync('performance/contacts/ledger.json', 'utf8')).files;
  for (const row of contacts)
    expect(
      createHash('sha256')
        .update(readFileSync('performance/contacts/' + row.file))
        .digest('hex'),
    ).toBe(row.sha256);
  const map: InstrumentMap = {
    upright: { attack: 0, release: 0, zones: [{ file: 'ring', root: 60, min: 0 }] },
    muted: {
      attack: 0,
      release: 0,
      zones: [{ file: 'mute', root: 60, min: 0, releaseSample: { instrument: 'lift', gain: 0.04 } }],
    },
    lift: {
      attack: 0,
      release: 0,
      zones: contacts.map((r: { file: string }) => ({ file: r.file, root: 60, min: 0 })),
    },
  };
  const music = {
    ...source,
    channels: [{ ...source.channels[0]!, patterns: ['a'] }],
    patterns: {
      a: {
        steps: 16,
        notes: [
          [0, 'C4', 4, 1],
          [4, 'C4', 4, 1, { sample: 'muted' }],
        ],
      },
    },
  } as SongSource;
  expect([...new SampleBank(map).files(compileSong(music))]).toEqual(['ring', 'mute', 'lift-2.flac']);
  expect(() => compileSong({ ...music, channels: [{ ...music.channels[0]!, sample: undefined }] })).toThrow(
    /sampled channel/,
  );
});

it('keeps packed takes independent through decode, eviction and reload', async () => {
  const data = Uint8Array.of(7, 8, 9, 10).buffer;
  const read = packedSamples(data, { a: [0, 1], b: [1, 3] });
  const b = await read('b');
  structuredClone(b, { transfer: [b] });
  expect(b.byteLength).toBe(0);
  expect([...new Uint8Array(await read('b'))]).toEqual([8, 9, 10]);
  expect([...new Uint8Array(await read('a'))]).toEqual([7]);
  await expect(read('constructor')).rejects.toThrow('Missing packed sample');
  for (const [offset, length] of [
    [-1, 1],
    [0, 0],
    [1, 4],
    [1.5, 2],
    [0, NaN],
  ] as const)
    expect(() => packedSamples(data, { a: [offset, length] })).toThrow('Invalid packed sample');
});

it('prepares only overlapping attacks and holds without mutating the scheduled score', () => {
  const song = compileSong(source);
  const held = { ...song.notes[0]!, holdSeconds: 1 };
  const fixture = { ...song, notes: [held, ...song.notes.slice(1)] };
  // The upright pedal holds the second retrigger until the bar ends.
  const second = song.notes[1]!;
  expect(second.holdSeconds).toBe(2);
  expect(noteWindow(fixture, 1, 0.5).notes).toEqual([held, second]);
  expect(noteWindow(fixture, 2, 0.0625).notes).toEqual([second]);
  expect(noteWindow(fixture, 2, 1).notes).toEqual(song.notes.slice(1));
  expect(noteWindow(fixture, 3, 1).notes).toEqual([]);
  expect(fixture.notes).toHaveLength(4);
  expect(() => noteWindow(fixture, -1, 2)).toThrow(/window/);
  expect(() => noteWindow(fixture, 0, NaN)).toThrow(/window/);
});
