// Shelves, filters and delay, a master chain, part offsets, shaped automation and live notes, on real Web Audio.
import { lab } from './lab.mjs';

const parts = await Promise.allSettled([effects, master, time, shapes, hands].map((part) => lab(part)));
const errors = parts.flatMap((part) => part.reason ?? []);
if (errors.length) throw AggregateError(errors, errors.map((e) => e.message.split('\n')[0]).join('\n'));
console.log('Inserts, master, offsets, shapes and live notes passed.');

async function effects() {
  // The level of a tone after one insert, in dB against the tone alone.
  const through = async (insert, hz) => {
    const x = signal(0.6, (t) => 0.2 * Math.sin(2 * Math.PI * hz * t));
    return db(await chain(x, [insert]), 0.3) - db(x, 0.3);
  };
  const near = (value, wanted, what, off = 0.6) => check(Math.abs(value - wanted) < off, what, value, wanted);
  near(await through({ type: 'eq', shape: 'lowShelf', hz: 300, db: 9 }, 50), 9, 'Low shelf below');
  near(await through({ type: 'eq', shape: 'lowShelf', hz: 300, db: 9 }, 5000), 0, 'Low shelf above');
  near(await through({ type: 'eq', shape: 'highShelf', hz: 3000, db: -9 }, 15000), -9, 'High shelf above');
  near(await through({ type: 'eq', shape: 'highShelf', hz: 3000, db: -9 }, 200), 0, 'High shelf below');
  near(await through({ type: 'eq', hz: 1000, db: 6 }, 1000), 6, 'Peak');
  near(await through({ type: 'eq', shape: 'peak', hz: 1000, db: 6 }, 8000), 0, 'Peak elsewhere');
  check((await through({ type: 'filter', mode: 'highpass', hz: 1000 }, 100)) < -36, 'High-pass below');
  near(await through({ type: 'filter', mode: 'highpass', hz: 1000 }, 8000), 0, 'High-pass above');
  near(await through({ type: 'filter', mode: 'bandpass', hz: 1000, q: 4 }, 1000), 0, 'Band-pass inside');
  check(
    (await through({ type: 'filter', mode: 'bandpass', hz: 1000, q: 4 }, 100)) < -25,
    'Band-pass outside',
  );
  check((await through({ type: 'filter', hz: 1000 }, 8000)) < -30, 'Low-pass stays the default');

  // A short hit through a delay of half a beat. The tempo doubles on the second bar.
  const files = { hit: wav(signal(0.01, (t) => Math.sin(2 * Math.PI * 1000 * t) * 0.5)) };
  const map = { hit: { attack: 0, release: 0.005, zones: [{ file: 'hit', root: 60, min: 0 }] } };
  const echo = { type: 'delay', beats: 0.5, feedback: 0.5, mix: 0.8, tone: 20000 };
  const notes = { a: [[0, 'C4', 1, 1]] };
  const peaks = (x, times) => times.map((t) => peak(x, Math.max(0, t - 0.004), t + 0.014));
  const part = (inserts, more) => ({ sample: 'hit', patterns: ['a'], inserts, ...more });
  const [plain] = await play(score([part([echo])], notes), map, files);
  const levels = peaks(plain, [0, 0.5, 1, 1.5]);
  check(Math.abs(levels[1] / levels[0] - 0.8) < 0.04, 'First repeat', levels[1] / levels[0]);
  check(Math.abs(levels[2] / levels[1] - 0.5) < 0.04, 'Second repeat', levels[2] / levels[1]);
  check(peak(plain, 0.02, 0.48) < 1e-6 && peak(plain, 0.53, 0.98) < 1e-3, 'Nothing between the repeats');
  // Buses and the second chain of a channel follow the tempo as well.
  const fast = { tempo: [[0, 120]] };
  const layouts = {
    channel: score([part([echo])], notes, fast),
    bus: score([part([], { bus: 'b' })], notes, { ...fast, buses: { b: { gain: 1, inserts: [echo] } } }),
    parallel: score([part([], { parallel: { mix: 1, inserts: [echo] } })], notes, fast),
    master: score([part([])], notes, { ...fast, master: { inserts: [echo] } }),
  };
  for (const [name, source] of Object.entries(layouts)) {
    const [x] = await play(source, map, files, { seconds: 1 });
    const [dry, first] = peaks(x, [0, 0.25]);
    check(Math.abs(first / dry - 0.8) < 0.06, 'Delay at 120 BPM: ' + name, first / dry);
  }
  // Two notes around a change of tempo, each repeated on the beat it belongs to.
  const change = score(
    [part([{ ...echo, feedback: 0 }])],
    {
      a: [
        [4, 'C4', 1, 1],
        [12, 'C4', 1, 1],
      ],
    },
    { tempo: [[8, 120]] },
  );
  const song = S.compileSong(change),
    [x] = await play(change, map, files);
  for (const step of [6, 14]) {
    const [level] = peaks(x, [song.secondsAt(step)]);
    check(level > 0.2, 'Repeat after a change of tempo', step, level);
  }
  // Its settings move like those of any insert, and feedback cannot run away.
  const lanes = {
    '0.mix': [
      [0, 0],
      [16, 1],
    ],
    '0.feedback': [[0, 0.5]],
    '0.beats': [[0, 0.5]],
    '0.tone': [[0, 9000]],
  };
  await play(score([part([echo], { automation: lanes })], notes), map, files, { seconds: 0.1 });
  const refuses = async (f, what) =>
    check(
      await f().then(
        () => false,
        () => true,
      ),
      'Accepted ' + what,
    );
  const wild = score([part([echo], { automation: { '0.feedback': [[0, 1.1]] } })], notes);
  await refuses(async () => S.compileSong(wild), 'runaway feedback');
  for (const wrong of [{ feedback: 1 }, { beats: 0 }, { beats: 9 }, { mix: 2 }, { tone: 5 }])
    await refuses(
      () =>
        chain(
          signal(0.1, () => 0),
          [{ ...echo, ...wrong }],
        ),
      JSON.stringify(wrong),
    );
  await refuses(
    () =>
      chain(
        signal(0.1, () => 0),
        [{ type: 'filter', mode: 'notch', hz: 100 }],
      ),
    'a notch',
  );
  await refuses(
    () =>
      chain(
        signal(0.1, () => 0),
        [{ type: 'eq', shape: 'tilt', hz: 100, db: 1 }],
      ),
    'a tilt',
  );
}

async function master() {
  const tone = wav(signal(1, (t) => 0.2 * Math.sin(2 * Math.PI * 200 * t)));
  const files = { tone },
    map = {
      tone: { attack: 0.01, release: 0.05, zones: [{ file: 'tone', root: 60, min: 0, loop: [0, 1] }] },
    };
  const source = (chain, more) =>
    score(
      [{ sample: 'tone', patterns: ['a'], sends: { reverb: 0.5, chorus: 0, delay: 0 } }],
      { a: [[0, 'C4', 16, 1]] },
      {
        ...(chain && { master: chain }),
        ...more,
      },
    );
  // The chain takes in the sends: a filter that removes the tone leaves nothing of its reverb either.
  const cut = {
    inserts: [
      { type: 'filter', mode: 'highpass', hz: 6000 },
      { type: 'filter', mode: 'highpass', hz: 6000 },
    ],
  };
  const [open] = await play(source(), map, files, { seconds: 1 }),
    [closed] = await play(source(cut), map, files, { seconds: 1 });
  check(
    db(open, 0.3) > -26 && db(closed, 0.3) < db(open, 0.3) - 60,
    'Master filter',
    db(open, 0.3),
    db(closed, 0.3),
  );
  // Automation, also after a seek.
  const fade = source({
    automation: {
      volume: [
        [0, 1],
        [16, 0],
      ],
    },
  });
  const [whole] = await play(fade, map, files),
    [late] = await play(fade, map, files, { from: 8, seconds: 2 });
  check(Math.abs(db(late, 1, 1.2) - db(whole, 3, 3.2)) < 0.1, 'Master volume after a seek', db(late, 1, 1.2));
  check(
    Math.abs(db(whole, 2.9, 3.1) - db(whole, 0.4, 0.6) - 20 * Math.log10(0.25 / 0.875)) < 0.2,
    'Master volume',
  );

  // Two songs change places on one mixer. Their chains differ by 12 dB, and the change is smooth.
  const louder = { inserts: [{ type: 'eq', shape: 'lowShelf', hz: 4000, db: 6 }] },
    softer = { inserts: [{ type: 'eq', shape: 'lowShelf', hz: 4000, db: -6 }] };
  const overlap = async (a, b, seconds) => {
    const [x] = await graph(3, async (c) => {
      const bank = new S.SampleBank(map, undefined, async () => tone.slice(0));
      const songs = [a, b].map((m) => S.compileSong(source(m)));
      await bank.prepare(c, songs[0]);
      const mixer = new S.MusicMixer(c, c.destination, bank, c.createBuffer(2, 128, rate), 'flat');
      songs.forEach((song, i) => {
        const deck = mixer.createDeck(song);
        for (const note of song.notes)
          deck.playVoice({
            note,
            channel: song.channels[0],
            start: 0,
            duration: 4,
            velocity: 1,
            resumed: false,
          });
        if (i) deck.fadeTo(1, seconds, 1.5, 0);
        else {
          deck.fadeTo(1, 0.001, 0, 0);
          c.suspend(1.4).then(() => {
            deck.fadeTo(0, seconds, 1.5, 1);
            c.resume();
          });
        }
      });
    });
    return x;
  };
  for (const [a, b] of [
    [louder, softer],
    [undefined, louder],
    [softer, undefined],
  ]) {
    const x = await overlap(a, b, 0.5);
    // Both songs play the same tone, so the largest step may never exceed that of the louder one.
    const most = Math.max(step(x, 0.5, 1.4), step(x, 2.2, 3));
    check(step(x, 1.4, 2.2) < most * 1.02, 'Click between two masters', step(x, 1.4, 2.2), most);
    const gain = (m) => m?.inserts[0].db ?? 0;
    const change = db(x, 2.2, 3) - db(x, 0.5, 1.4);
    check(Math.abs(change - gain(b) + gain(a)) < 0.2, 'Level behind the second master', change);
  }

  // The phrase player puts it behind recordings and the notes that play beside them.
  globalThis.fetch = async () => new Response(tone.slice(0));
  const phrase = async (chain, alongside) => {
    const recording = [
      {
        name: 'tone',
        floor: 1,
        quantize: 'beat',
        fadeBeats: 1,
        clips: [{ step: 0, file: 'tone', frames: 48000 }],
      },
    ];
    const [x] = await graph(1.5, async (c) => {
      const bank = new S.SampleBank(map, undefined, async () => tone.slice(0));
      const player = new S.Player(c, c.destination, (f) => f, undefined, bank);
      const own = source(chain, { recording, keys: [[0, 2, true]] });
      own.channels[0].alongside = alongside;
      await player.load(own);
      player.play({ at: 0, offlineSeconds: 1.5 });
      check(player.keyAt(1).tonic === 2, 'Key of the player');
    });
    return db(x, 0.4, 0.9);
  };
  for (const alongside of [false, true]) {
    const change = (await phrase(louder, alongside)) - (await phrase(undefined, alongside));
    check(Math.abs(change - 6) < 0.1, 'Master of the player, once', alongside, change);
  }
}

async function time() {
  // Count attacks: a short tick on every beat, with one part early and one late.
  const files = { tick: wav(signal(0.004, (t) => (t < 0.0005 ? 0.5 : 0))) };
  const map = { tick: { attack: 0, release: 0.005, zones: [{ file: 'tick', root: 60, min: 0 }] } };
  const beats = { a: [0, 4, 8, 12].map((s) => [s, 'C4', 1, 1]) };
  const attacks = (x) => {
    const found = [];
    for (let i = 0; i < x.length; i++)
      if (Math.abs(x[i]) > 0.05 && i - (found.at(-1) ?? -99) > 60) found.push(i);
    return found.map((i) => i / rate);
  };
  const expect = (found, wanted, what) =>
    check(
      found.length === wanted.length && found.every((t, i) => Math.abs(t - wanted[i]) < 0.0005),
      what,
      JSON.stringify(found),
      JSON.stringify(wanted),
    );
  const part = (offsetMs, more) => score([{ sample: 'tick', patterns: ['a'], offsetMs, ...more }], beats);
  const heard = async (source, options) => attacks((await play(source, map, files, options))[0]);
  expect(await heard(part(30)), [0.03, 1.03, 2.03, 3.03], 'Late part');
  expect(await heard(part(-30)), [0, 0.97, 1.97, 2.97], 'Early part');
  // Around the loop point nothing is lost or doubled, and the first attack waits for the bar.
  expect(
    await heard(part(-30), { seconds: 6, loop: true }),
    [0, 0.97, 1.97, 2.97, 4, 4.97, 5.97],
    'Early loop',
  );
  expect(await heard(part(100), { seconds: 5.5, loop: true }), [0.1, 1.1, 2.1, 3.1, 4.1, 5.1], 'Late loop');
  // Start from just after a beat. A late part still has that attack to come, an early one does not.
  expect(
    await heard(part(60), { from: 4.1, seconds: 2.5 }),
    [0.035, 1.035, 2.035],
    'Seek before a late attack',
  );
  expect(await heard(part(60), { from: 4.4, seconds: 2.5 }), [0.96, 1.96], 'Seek after a late attack');
  expect(await heard(part(-60), { from: 4, seconds: 2.5 }), [0, 0.94, 1.94], 'Seek to an early attack');
  // A change of intensity in the middle leaves the attacks alone.
  const during = ({ deck }) => deck.setIntensity(3, 1.5, 0.05);
  const layered = part(-30, { layer: 2 });
  expect(
    (await heard(layered, { during })).filter((t) => t > 1.6),
    [1.97, 2.97],
    'Intensity',
  );
}

async function shapes() {
  // Automate the volume of a constant signal and read the shape back.
  const files = { one: wav(signal(1, () => 0.5)) };
  const map = {
    one: { attack: 0, release: 0.005, zones: [{ file: 'one', root: 60, min: 0, loop: [0, 1] }] },
  };
  const lane = (points, more) =>
    score(
      [{ sample: 'one', patterns: ['a'], automation: { volume: points } }],
      { a: [[0, 'C4', 16, 1]] },
      more,
    );
  const read = async (source, options) => {
    const [x] = await play(source, map, files, options);
    return (t) => x[Math.round(t * rate)] / 0.5 / Math.SQRT1_2;
  };
  const near = (value, wanted, what) => check(Math.abs(value - wanted) < 0.006, what, value, wanted);
  const curve = (b, u) => Math.expm1(5 * b * u) / Math.expm1(5 * b);
  for (const [shape, f] of [
    [undefined, (u) => u],
    [0, (u) => u],
    [0.6, (u) => curve(0.6, u)],
    [-1, (u) => curve(-1, u)],
  ]) {
    const at = await read(
      lane([
        [0, 0.2, shape],
        [12, 1],
      ]),
    );
    for (const u of [0.05, 0.25, 0.5, 0.8, 0.95]) near(at(3 * u), 0.2 + 0.8 * f(u), 'Shape ' + shape);
    near(at(3.5), 1, 'After the last point');
  }
  const held = await read(
    lane([
      [0, 0.2, 'hold'],
      [4, 1, 'hold'],
      [8, 0.5],
    ]),
  );
  for (const [t, v] of [
    [0.5, 0.2],
    [0.999, 0.2],
    [1.006, 1],
    [1.99, 1],
    [2.006, 0.5],
    [3, 0.5],
  ])
    near(held(t), v, 'Hold');
  near(held(1.002), 0.6, 'Half-way through a jump');

  // A seek lands on the curve, and a change of tempo inside it keeps its shape in steps.
  const bent = [
    [0, 0.1, 0.7],
    [16, 1],
  ];
  for (const more of [
    {},
    { tempo: [[8, 120]] },
    {
      tempo: [
        [0, 60],
        [16, 180, 'linear'],
      ],
      loopBars: 2,
    },
  ]) {
    const song = S.compileSong(lane(bent, more));
    // A note taken up in its middle fades in for 220 ms.
    const wanted = (s) => 0.1 + 0.9 * curve(0.7, s / 16);
    for (const from of [0, 5, 9.5]) {
      const seconds = song.secondsAt(15) - song.secondsAt(from);
      const at = await read(lane(bent, more), { from, seconds });
      for (const s of [from + 2.5, 12.5, 14.5])
        near(
          at(song.secondsAt(s) - song.secondsAt(from)),
          wanted(s),
          'Seek to ' + from + ' at ' + s + JSON.stringify(more),
        );
    }
  }
  // Written in stretches of any length, every lane sounds the same, and so do echoes through a change of tempo.
  const busy = {
    ...lane(
      [
        [2, 0.2, 0.6],
        [6, 1, 'hold'],
        [9, 0.4],
        [16, 0.9],
      ],
      { tempo: [[8, 120]] },
    ),
    master: {
      automation: {
        volume: [
          [4, 1, 'hold'],
          [10, 0.5, -0.8],
          [16, 1],
        ],
      },
    },
  };
  busy.channels[0].inserts = [{ type: 'delay', beats: 0.5, feedback: 0.3, mix: 0.5 }];
  const [once] = await play(busy, map, files, { seconds: 3 });
  for (const stretch of [0.0601, 0.0017, 0.9]) {
    const [often] = await play(busy, map, files, { seconds: 3, stretch });
    const error = db(minus(once, often)) - db(once);
    check(error < -55, 'Automation in stretches of ' + stretch, error);
  }

  // The curves of one note take the same shapes.
  const note = (effects) => score([{ sample: 'one', patterns: ['a'] }], { a: [[0, 'C4', 12, 1, effects]] });
  const swell = await read(
    note({
      gainCurve: [
        [0, 0.2, 'hold'],
        [4, 1, -0.5],
        [8, 0.4],
      ],
    }),
  );
  for (const [t, v] of [
    [0.9, 0.2],
    [1.006, 1],
    [1.5, 1 - 0.6 * curve(-0.5, 0.5)],
    [2.5, 0.4],
  ])
    near(swell(t), v, 'Gain curve');
}

async function hands() {
  const loop = wav(signal(1, (t) => 0.2 * Math.sin(2 * Math.PI * 220 * t))),
    lift = wav(signal(0.05, (t) => 0.2 * Math.sin(2 * Math.PI * 2000 * t)));
  const files = { loop, lift, hat: wav(signal(2, (t) => 0.2 * Math.sin(2 * Math.PI * 3000 * t))) };
  const zone = {
    file: 'loop',
    root: 57,
    min: 0,
    loop: [0, 1],
    releaseSample: { instrument: 'lift', gain: 0.5 },
  };
  const map = {
    organ: { attack: 0.02, release: 0.3, zones: [zone] },
    lift: { attack: 0, release: 0, zones: [{ file: 'lift', root: 57, min: 0 }] },
    kit: {
      attack: 0.001,
      release: 0.02,
      zones: [{ file: 'hat', root: 60, min: 0, chokeGroup: 1, ring: true }],
    },
  };
  const parts = {
    organ: { sample: 'organ' },
    synth: { patch: 'flute' },
    pluck: { patch: 'strings', instrument: { amp: { attack: 0.3 } } },
  };
  const empty = (part) => score([{ patterns: ['a'], ...part }], { a: [] });
  // The end of a held key is the end of a written note, on samples and synths, early and late.
  for (const [name, part] of Object.entries(parts))
    for (const steps of name === 'pluck' ? [1, 6] : [2]) {
      const effects = name === 'organ' ? { damping: 0.4, releaseMs: 200, pan: 0.5 } : {};
      const written = score([{ patterns: ['a'], ...part }], { a: [[0, 'A3', steps, 0.7, effects]] });
      const [a] = await play(written, map, files, { seconds: 2.5 });
      const [b] = await play(empty(part), map, files, {
        seconds: 2.5,
        async during({ deck, bank, context }) {
          await bank.prepareLive(context, name === 'organ' ? ['organ'] : []);
          deck.noteOn(0, 57, 0.7, effects, 0).off(steps / 4);
        },
      });
      const error = db(minus(a, b)) - db(a);
      check(error < -90, 'Key up on ' + name + ' after ' + steps, error);
    }
  // Eight keys on one strip: the level is that of eight voices, and each one bends and swells alone.
  const [chord] = await play(empty(parts.organ), map, files, {
    seconds: 1.5,
    async during({ deck, bank, context }) {
      await bank.prepareLive(context, ['organ']);
      const keys = Array.from({ length: 8 }, (_, i) => deck.noteOn(0, 57 + i, 0.5, {}, 0));
      check(bank.peakVoices === 8, 'Voices of a chord', bank.peakVoices);
      check(deck.strips.length === 1, 'Strips of a chord', deck.strips.length);
      keys.slice(1).forEach((key) => key.off(0.4));
      keys[0].bend(1200, 0.8);
      keys[0].level(0.5, 0.8);
    },
  });
  const turns = (x, from, to) => {
    let n = 0;
    for (let i = Math.round(from * rate); i < to * rate; i++) if (x[i] < 0 && x[i + 1] >= 0) n++;
    return n / (to - from);
  };
  check(Math.abs(turns(chord, 0.75, 0.8) - 220) < 25, 'Pitch of the last key', turns(chord, 0.75, 0.8));
  check(Math.abs(turns(chord, 1, 1.4) - 440) < 5, 'An octave up', turns(chord, 1, 1.4));
  check(Math.abs(db(chord, 1, 1.4) - db(chord, 0.75, 0.8) + 6) < 0.3, 'Half as loud', db(chord, 1, 1.4));

  // Choke groups and the voice limit do not care who plays. A cymbal ignores the key.
  const kit = score([{ sample: 'kit', patterns: ['a'] }], { a: [[4, 'C4', 1, 1]] });
  const [hats] = await play(kit, map, files, {
    seconds: 1.5,
    async during({ deck, bank, context }) {
      await bank.prepareLive(context, ['kit']);
      deck.noteOn(0, 60, 1, {}, 0).off(0.1);
    },
  });
  check(db(hats, 0.3, 0.9) > -21, 'A live cymbal rings', db(hats, 0.3, 0.9));
  // Both hits are in phase, so two of them at once would be 6 dB louder.
  const after = db(hats, 1.1, 1.4) - db(hats, 0.3, 0.9);
  check(Math.abs(after) < 0.5, 'The next written hit chokes it', after);
  const { bank } = await play(empty(parts.organ), map, files, {
    seconds: 0.2,
    async during({ deck, bank, context }) {
      await bank.prepareLive(context, ['organ']);
      const keys = Array.from({ length: 41 }, (_, i) => deck.noteOn(0, 40 + i, 0.5, {}, 0));
      check(bank.dropped === 1, 'A full bank keeps what is held', bank.dropped);
      keys.at(-1).off(0.05);
      keys[0].off(0.05);
      deck.noteOn(0, 90, 0.5, {}, 0.06);
      check(bank.steals === 1, 'A released key makes room', bank.steals);
    },
  });
  bank.retain([]);
  check(bank.ready('loop') && bank.ready('lift'), 'Live takes stay decoded');
  await bank.prepareLive(null, []);
  bank.retain([]);
  check(bank.decodedBytes === 0, 'Live takes are let go');

  // On the live clock: press, hold, let go.
  const [live] = await play(empty(parts.organ), map, files, {
    live: true,
    seconds: 1.2,
    async during({ deck, bank, context, at }) {
      await bank.prepareLive(context, ['organ']);
      const wait = (t) =>
        new Promise((resolve) => setTimeout(resolve, Math.max(0, at + t - context.currentTime) * 1000));
      await wait(0.1);
      const key = deck.noteOn(0, 57, 0.7);
      await wait(0.5);
      key.off();
      key.off();
      await wait(1.15);
    },
  });
  check(
    db(live, 0.3, 0.45) > -24 && peak(live, 1.1) < 1e-4,
    'A live key',
    db(live, 0.3, 0.45),
    peak(live, 1.1),
  );
}
