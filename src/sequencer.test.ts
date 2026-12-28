import { describe, expect, it } from 'vitest';
import { mergeInstrument, PATCHES } from './patches.js';
import {
  compileSong,
  humanizeNote,
  humanizeUnit,
  liveNote,
  noteMidi,
  Sequencer,
  type ScheduledVoice,
  type SequencerHost,
} from './sequencer.js';
import type { SongSource } from './types.js';

function song(overrides: Partial<SongSource> = {}): SongSource {
  return {
    name: 'test_song',
    bpm: 60,
    swing: 0,
    stepsPerBeat: 4,
    beatsPerBar: 4,
    loopBars: 1,
    masterGainDb: 0,
    humanize: 0,
    channels: [
      { patch: 'strings', vol: 1, patterns: ['A'] },
      { patch: 'pluck', vol: 0.5, patterns: ['B'] },
    ],
    patterns: {
      A: {
        steps: 16,
        notes: [
          [0, 'C3', 8],
          [8, 'G2', 8, 0.5],
        ],
      },
      B: {
        steps: 16,
        notes: [
          [3, 'E5', 2],
          [12, 'G5', 4],
        ],
      },
    },
    ...overrides,
  };
}

class FakeHost implements SequencerHost {
  time = 0;
  readonly voices: ScheduledVoice[] = [];
  private readonly timers = new Map<number, () => void>();
  private nextTimer = 1;
  currentTime(): number {
    return this.time;
  }
  playVoice(voice: ScheduledVoice): void {
    this.voices.push(voice);
  }
  setInterval(callback: () => void): unknown {
    const id = this.nextTimer++;
    this.timers.set(id, callback);
    return id;
  }
  clearInterval(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  get timerCount(): number {
    return this.timers.size;
  }
  advance(seconds: number, stepSeconds = 0.25): void {
    const end = this.time + seconds;
    while (this.time < end - 1e-9) {
      this.time = Math.min(end, this.time + stepSeconds);
      for (const callback of [...this.timers.values()]) callback();
    }
  }
}

describe('tracker song compilation', () => {
  it('computes step timing, swing, velocity defaults, and per-channel mix', () => {
    const compiled = compileSong(song({ swing: 0.5, masterGainDb: -6 }));
    expect(compiled.secondsPerStep).toBe(0.25);
    expect(compiled.lengthSteps).toBe(16);
    expect(compiled.lengthSeconds).toBe(4);
    const swung = compiled.notes.find((note) => note.step === 3)!;
    expect(swung.startSeconds).toBeCloseTo(3 * 0.25 + 0.125);
    expect(swung.velocity).toBe(0.8);
    expect(compiled.notes.find((note) => note.step === 8)!.velocity).toBe(0.5);
    expect(compiled.channels[0]!.level).toBeCloseTo(0.501, 2);
    expect(compiled.channels[1]!.pan).toBe(PATCHES.pluck.pan);
    expect(compiled.notes.map((note) => note.startSeconds)).toEqual(
      [...compiled.notes.map((note) => note.startSeconds)].sort((a, b) => a - b),
    );
  });

  it('applies additive channel overrides without mutating the closed patch set', () => {
    const compiled = compileSong(
      song({
        channels: [
          {
            patch: 'strings',
            vol: 1,
            patterns: ['A'],
            pan: -0.4,
            sends: { reverb: 0.5 },
            instrument: { amp: { release: 2 }, filter: { cutoffHz: 400 } },
          },
        ],
      }),
    );
    const channel = compiled.channels[0]!;
    expect(channel.pan).toBe(-0.4);
    expect(channel.sends).toEqual({ ...PATCHES.strings.sends, reverb: 0.5 });
    expect(channel.instrument.amp).toEqual({ ...PATCHES.strings.amp, release: 2 });
    expect(channel.instrument.filter.cutoffHz).toBe(400);
    expect(PATCHES.strings.amp.release).not.toBe(2);
    expect(mergeInstrument(PATCHES.flute, undefined)).toBe(PATCHES.flute);
  });

  it('humanises deterministically and within the patch limits', () => {
    expect(humanizeUnit(1, 2, 3)).toBe(humanizeUnit(1, 2, 3));
    expect(humanizeUnit(1, 2, 3)).not.toBe(humanizeUnit(1, 2, 4));
    const compiled = compileSong(song({ humanize: 1 }));
    for (const note of compiled.notes) {
      for (const pass of [0, 1, 2]) {
        const human = humanizeNote(compiled, note, pass);
        const limits = compiled.channels[note.channel]!.instrument.humanize;
        expect(Math.abs(human.offsetSeconds)).toBeLessThanOrEqual(limits.timingMs / 1000);
        expect(human).toEqual(humanizeNote(compiled, note, pass));
        expect(human.velocity).toBeGreaterThan(0);
        expect(human.velocity).toBeLessThanOrEqual(1);
      }
    }
    const tight = compileSong(song({ humanize: 0 }));
    expect(humanizeNote(tight, tight.notes[0]!, 0)).toEqual({
      offsetSeconds: 0,
      velocity: tight.notes[0]!.velocity,
    });
  });
});

describe('look-ahead sequencer', () => {
  it('schedules each note exactly once, ahead of time, on the audio clock', () => {
    const host = new FakeHost();
    const sequencer = new Sequencer(host, 1, 250);
    const compiled = compileSong(song());
    sequencer.start(compiled, { at: 0.1, loop: false });
    expect(host.voices.map((voice) => voice.note.step)).toEqual([0, 3]);
    host.advance(1);
    expect(host.voices.map((voice) => voice.note.step)).toEqual([0, 3]);
    host.advance(0.25);
    expect(host.voices.map((voice) => voice.note.step)).toEqual([0, 3, 8]);
    for (const voice of host.voices) expect(voice.start).toBeCloseTo(0.1 + voice.note.startSeconds);
    host.advance(5);
    expect(host.voices.map((voice) => voice.note.step)).toEqual([0, 3, 8, 12]);
    expect(host.voices.every((voice) => !voice.resumed)).toBe(true);
  });

  it('ends a one-pass song once and releases its timer', () => {
    const host = new FakeHost();
    let ended = 0;
    const sequencer = new Sequencer(host, 1, 250);
    sequencer.start(compileSong(song()), {
      at: 0,
      loop: false,
      onEnded: () => {
        ended += 1;
      },
    });
    expect(sequencer.remainingSeconds()).toBe(4);
    host.advance(3.5);
    expect(ended).toBe(0);
    host.advance(1);
    expect(ended).toBe(1);
    expect(sequencer.playing).toBe(false);
    expect(host.timerCount).toBe(0);
    host.advance(10);
    expect(ended).toBe(1);
    expect(host.voices).toHaveLength(4);
  });

  it('loops seamlessly and reports a wrapped position', () => {
    const host = new FakeHost();
    const sequencer = new Sequencer(host, 1.5, 250);
    sequencer.start(compileSong(song()), { at: 0, loop: true });
    host.advance(12);
    const starts = host.voices.filter((voice) => voice.note.step === 0).map((voice) => voice.start);
    expect(starts.slice(0, 3)).toEqual([0, 4, 8]);
    expect(sequencer.remainingSeconds()).toBe(Number.POSITIVE_INFINITY);
    host.time = 13;
    expect(sequencer.positionSteps()).toBeCloseTo(4);
    const counts = new Map<string, number>();
    for (const voice of host.voices)
      counts.set(
        `${voice.note.step}@${Math.round(voice.start)}`,
        (counts.get(`${voice.note.step}@${Math.round(voice.start)}`) ?? 0) + 1,
      );
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
  });

  it('resumes from a saved step, re-entering sustained notes but not percussive ones', () => {
    const host = new FakeHost();
    host.time = 10;
    const sequencer = new Sequencer(host, 1, 250);
    // Step 4 is inside the strings note that started on step 0 and after the bell on step 3.
    sequencer.start(compileSong(song()), { at: 10, fromStep: 4, loop: false });
    const resumed = host.voices.filter((voice) => voice.resumed);
    expect(resumed).toHaveLength(1);
    expect(resumed[0]!.note.step).toBe(0);
    expect(resumed[0]!.start).toBe(10);
    expect(resumed[0]!.duration).toBeCloseTo(1);
    expect(host.voices.some((voice) => voice.note.step === 3)).toBe(false);
    host.advance(1);
    const next = host.voices.find((voice) => voice.note.step === 8)!;
    expect(next.start).toBeCloseTo(11);
    expect(sequencer.positionSteps(11)).toBeCloseTo(8);
    expect(sequencer.remainingSeconds(11)).toBeCloseTo(2);
  });

  it('stops scheduling immediately when stopped', () => {
    const host = new FakeHost();
    const sequencer = new Sequencer(host, 1, 250);
    sequencer.start(compileSong(song()), { at: 0, loop: true });
    const scheduled = host.voices.length;
    sequencer.stop();
    host.advance(20);
    expect(host.voices).toHaveLength(scheduled);
    expect(host.timerCount).toBe(0);
    expect(sequencer.positionSteps()).toBe(0);
  });

  it('never starts a humanised note before the requested start time', () => {
    const host = new FakeHost();
    const sequencer = new Sequencer(host, 2, 250);
    const compiled = compileSong(song({ humanize: 1 }));
    sequencer.start(compiled, { at: 0.1, loop: true });
    host.advance(9);
    expect(Math.min(...host.voices.map((voice) => voice.start))).toBeGreaterThanOrEqual(0.1);
  });
});

describe('intensity', () => {
  const levels = (intensity: SongSource['intensity'], more: Partial<SongSource> = {}) =>
    compileSong(song({ intensity, ...more })).intensity;

  it('keeps plain levels as they are and passes the ones between on the beat', () => {
    expect(
      levels([
        [0, 0],
        [8, 3],
      ]),
    ).toEqual([
      [0, 0],
      [8, 3],
    ]);
    expect(
      levels([
        [0, 0, 'hold'],
        [8, 3],
      ]),
    ).toEqual([
      [0, 0],
      [8, 3],
    ]);
    const rise = levels([
      [0, 0, 0],
      [12, 3],
    ]);
    expect(rise[0]).toEqual([0, 0]);
    expect(rise.at(-1)).toEqual([12, 3]);
    for (const [step] of rise) expect(step % 4).toBe(0);
    const passed = rise.map(([, level]) => level);
    expect(passed).toEqual([...passed].sort((a, b) => a - b));
    expect(passed.length).toBeGreaterThan(2);
  });
});

describe('keys', () => {
  const markers = { barBeats: [0, 4, 8], tonic: 9, minor: true };

  it('gives the key of any step', () => {
    const plain = compileSong(song());
    expect(plain.keyAt(0)).toBeUndefined();
    const marked = compileSong(song({ loopBars: 3, markers }));
    expect(marked.keyAt(40)).toEqual({ tonic: 9, minor: true });
    const changes = compileSong(
      song({
        loopBars: 3,
        markers,
        keys: [
          [1, 2, false],
          [2, 11, true],
        ],
      }),
    );
    expect([0, 15.9, 16, 31, 32, 47].map((step) => changes.keyAt(step)!.tonic)).toEqual([9, 9, 2, 2, 11, 11]);
    expect(changes.keyAt(16)!.minor).toBe(false);
  });

  it('rejects keys out of order or out of range', () => {
    for (const keys of [
      [
        [1, 2, false],
        [1, 3, false],
      ],
      [[0, 12, false]],
      [[0.5, 1, false]],
      [[9, 1, false]],
      [[-1, 1, true]],
    ])
      expect(() => compileSong(song({ loopBars: 3, markers, keys } as never))).toThrow();
  });
});

describe('part offset', () => {
  const run = (offsetMs: number | undefined, loop: boolean, fromStep = 0, seconds = 12) => {
    const host = new FakeHost();
    const source = song();
    const compiled = compileSong({
      ...source,
      humanize: 1,
      channels: source.channels.map((channel) => ({
        ...channel,
        ...(offsetMs !== undefined && { offsetMs }),
      })),
    });
    const sequencer = new Sequencer(host);
    sequencer.start(compiled, { at: 0, fromStep, loop });
    host.advance(seconds);
    sequencer.stop();
    return host.voices;
  };

  it('moves a part without losing or doubling notes, on every pass', () => {
    const grid = run(undefined, true);
    for (const offset of [-100, -35, 0, 35, 100]) {
      const moved = run(offset, true);
      expect(moved.map((v) => v.note)).toEqual(grid.map((v) => v.note));
      moved.forEach((voice, i) => {
        // Only the first beat of a pass cannot be early.
        const first = offset < 0 && voice.note.startSeconds === 0;
        if (!first) expect(voice.start - grid[i]!.start).toBeCloseTo(offset / 1000, 9);
        expect(voice.velocity).toBe(grid[i]!.velocity);
      });
    }
  });

  it('starts from a step with the late attacks that are still to come', () => {
    // The pluck on step 3 starts at 0.75 s. Moved by 100 ms, it is still ahead at step 3.2.
    const late = run(100, false, 3.2, 4).filter((v) => v.channel.instrument.oneShot || v.note.midi === 76);
    expect(late[0]!.resumed).toBe(false);
    expect(late[0]!.start).toBeCloseTo(0.05, 9);
    const early = run(-100, false, 3.2, 4).filter((v) => v.note.midi === 76 && !v.resumed);
    expect(early).toHaveLength(0);
  });

  it('accepts at most a tenth of a second', () => {
    for (const offsetMs of [101, -101, NaN]) {
      const source = song();
      const channels = source.channels.map((channel) => ({ ...channel, offsetMs }));
      expect(() => compileSong({ ...source, channels })).toThrow('offset');
    }
  });
});

describe('live notes', () => {
  const compiled = compileSong(song());

  it('has no end, and the length of its own articulation is not written', () => {
    const note = liveNote(compiled, 0, 60, 0.7, { pan: -0.5 }, 3);
    expect(note).toMatchObject({ midi: 60, velocity: 0.7, durationSeconds: Infinity, holdSeconds: 0 });
    expect(note.frequency).toBeCloseTo(261.6256, 3);
  });

  it('rejects what needs a written length, and anything out of range', () => {
    for (const effects of [
      { delay: 1 },
      { retrigger: 2 },
      { slideCents: 100 },
      { gainCurve: [[0, 1]] },
      { pan: 2 },
    ])
      expect(() => liveNote(compiled, 0, 60, 0.7, effects as never, 1)).toThrow();
    expect(() => liveNote(compiled, 5, 60, 0.7, undefined, 1)).toThrow('Unknown channel');
    expect(() => liveNote(compiled, 0, 128, 0.7, undefined, 1)).toThrow();
    expect(() => liveNote(compiled, 0, 60, 1.1, undefined, 1)).toThrow();
  });
});
