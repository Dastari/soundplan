import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { it, expect, vi } from 'vitest';
import { SampleBank, sampleZone, type InstrumentMap } from './sample-bank.js';
import { arpeggiate, compileSong } from './sequencer.js';

import { boundary, PCM_BUDGET, Player } from './player.js';

const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
const map: InstrumentMap = read('bank/instruments.json');
it('ties every recording to a CC0 source and a measured zone', () => {
  const files = read('bank/ledger.json');
  const names = files.map((x: { file: string }) => x.file).sort();
  expect(
    readdirSync('bank')
      .filter((x) => x.endsWith('.mp3'))
      .sort(),
  ).toEqual(names);
  expect(
    Object.values(map)
      .flatMap((d) => d.zones?.map((z) => z.file) ?? [])
      .sort(),
  ).toEqual(names);
  for (const row of files) {
    expect(row.licence).toBe('CC0-1.0');
    expect(
      createHash('sha256')
        .update(readFileSync('bank/' + row.file))
        .digest('hex'),
    ).toBe(row.sha256);
  }
  for (const file of readdirSync('examples')) {
    const song = compileSong(read('examples/' + file));
    const files = new SampleBank(map).files(song);
    expect(song.notes.length).toBeGreaterThan(0);
    if (song.channels.some((ch) => ch.sample)) expect(files.size).toBeGreaterThan(0);
    for (const file of files) expect(names).toContain(file);
  }
});
it('selects nearest roots, velocity layers and alternate takes independently', () => {
  const soft = sampleZone(map, 'grand', 61, 0.3);
  expect(soft.root).toBe(60);
  expect(soft.file).not.toBe(sampleZone(map, 'grand', 61, 0.9).file);
  const takes = [1, 2, 3, 4].map((i) => sampleZone(map, 'riff', 52, 0.8, i).file);
  expect(new Set(takes).size).toBe(3);
  expect(takes[3]).toBe(takes[0]);
});
it('limits requests across preparations, retries failures and releases unused decoded files', async () => {
  const bank = new SampleBank(map);
  const song = compileSong(read('examples/01-theme-piano.song.json'));
  let active = 0,
    peak = 0;
  const fetcher = vi
    .fn(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
    })
    .mockResolvedValueOnce({ ok: false });
  const context = {
    decodeAudioData: async () => ({ length: 1, numberOfChannels: 1 }),
  } as unknown as BaseAudioContext;
  vi.stubGlobal('fetch', fetcher);
  try {
    await expect(bank.prepare(context, song)).rejects.toThrow(/Missing sample/);
    await Promise.all([bank.prepare(context, song), bank.prepare(context, song)]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(fetcher).toHaveBeenCalledTimes(bank.files(song).size + 1);
    expect(bank.decodedBytes).toBe(4 * bank.files(song).size);
    bank.retain([]);
    expect(bank.decodedBytes).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('maps every recorded performance onto a continuous grid of verified 48 kHz clips', () => {
  const files = new Map<string, number>();
  const ids = read('phrases/sources.json').map((s: { id: string }) => s.id);
  for (const clip of read('phrases/ledger.json').files) {
    expect(ids).toContain(clip.source);
    const data = readFileSync('phrases/' + clip.file);
    expect(createHash('sha256').update(data).digest('hex')).toBe(clip.sha256);
    expect(data.toString('ascii', 0, 4)).toBe('fLaC');
    files.set(clip.file, clip.frames);
  }
  expect(readdirSync('examples')).toHaveLength(22);
  for (const file of readdirSync('examples')) {
    const song = compileSong(read('examples/' + file));
    let size = 0;
    for (const layer of song.source.recording!) {
      let frames = 0;
      for (const clip of layer.clips) {
        expect(Math.round(song.secondsAt(clip.step) * 48000)).toBe(frames);
        expect(files.get(clip.file)).toBe(clip.frames);
        frames += clip.frames;
      }
      expect(frames).toBe(Math.round(song.lengthSeconds * 48000));
      size += 8 * frames;
    }
    expect(size).toBeLessThan(PCM_BUDGET);
  }
});
it('keeps the two-bar response deadline and rejects invalid transitions before fetching', async () => {
  const score = read('examples/11-scifi-b-pulse.song.json');
  const song = compileSong(score);
  for (const section of score.sections) {
    const at = song.secondsAt(song.barSteps[section.entry]!);
    for (const layer of score.recording) {
      const wait = boundary(song, at, layer.quantize) - at;
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual((8 * 60) / score.bpm + 1e-8);
    }
  }
  const player = new Player(
    { createGain: () => ({ connect() {} }) } as unknown as BaseAudioContext,
    {} as AudioNode,
    (f) => f,
  );
  score.sections[1].transition.accent = 'missing';
  await expect(player.load(score)).rejects.toThrow(/Missing accent/);
  expect(() => player.play()).toThrow(/Load/);
});
it('arpeggiates only the supplied held pitches and clips the final gate', () => {
  const input = read('examples/01-theme-piano.song.json');
  const notes = Object.values(input.patterns)[0] as { notes: [number, string, number][] };
  const a = notes.notes[0]![1],
    b = notes.notes.find((n) => n[1] !== a)![1];
  const out = arpeggiate(
    [
      [0, a, 5],
      [0, b, 5],
    ],
    { every: 2 },
  );
  expect(out.map((n) => n[0])).toEqual([0, 2, 4]);
  expect(new Set(out.map((n) => n[1]))).toEqual(new Set([a, b]));
  expect(out[2]![2]).toBe(1);
  expect(() => arpeggiate([], { every: 0 })).toThrow(/interval/);
});
