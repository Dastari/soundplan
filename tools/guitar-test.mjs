// Kit pieces in one instrument, ringing cymbals, palm mutes and the high-gain amp, on real Web Audio.
// Pass a folder to write the amp comparison as WAV files: node tools/guitar-test.mjs /tmp/amps
import { mkdirSync, writeFileSync } from 'node:fs';
import { lab } from './lab.mjs';

await Promise.all([lab(kit), lab(strings)]);
const { levels, audio } = await lab(amp);
console.table(levels);
const folder = process.argv[2];
if (folder) {
  mkdirSync(folder, { recursive: true });
  for (const [name, data] of Object.entries(audio))
    writeFileSync(folder + '/' + name + '.wav', Buffer.from(data, 'base64'));
}
console.log('Kit, ringing takes, palm mutes and amp passed.');

async function kit() {
  // Every piece is a steady tone that dies away, so each can be measured by its own pitch.
  const tone = (hz, seconds, fall) =>
    signal(
      seconds,
      (t) => 0.25 * Math.sin(2 * Math.PI * hz * t) * Math.exp(-t * fall) * Math.min(1, (seconds - t) * 50),
    );
  const files = {
    kick: wav(tone(100, 0.4, 6)),
    closed: wav(tone(3000, 0.2, 10)),
    open: wav(tone(5000, 1.5, 1)),
    crash: wav(tone(2000, 3, 1)),
  };
  const pad = (file, root, more = {}) => ({
    file,
    root,
    min: 0,
    attack: 0.001,
    release: 0.02,
    ring: true,
    ...more,
  });
  const map = {
    kit: {
      attack: 0.001,
      release: 0.02,
      zones: [
        pad('kick', 36),
        pad('closed', 42, { chokeGroup: 1, pan: 0.5 }),
        pad('open', 46, { chokeGroup: 1, pan: 0.5 }),
        pad('crash', 49, { pan: -1, gain: 0.5 }),
      ],
    },
  };
  // Correlate a window with one pitch to get the level of that piece.
  const level = (x, hz, from, to) => {
    let re = 0,
      im = 0;
    const a = Math.round(from * rate),
      b = Math.round(to * rate);
    for (let i = a; i < b; i++) {
      re += x[i] * Math.cos((2 * Math.PI * hz * i) / rate);
      im += x[i] * Math.sin((2 * Math.PI * hz * i) / rate);
    }
    return (2 * Math.hypot(re, im)) / (b - a);
  };
  const beat = score([{ sample: 'kit', patterns: ['a'], pan: 0 }], {
    a: [
      [0, 'C#3', 1, 1],
      [0, 'A#2', 1, 1],
      [2, 'F#2', 1, 1],
      [2, 'C2', 1, 1],
    ],
  });
  const offline = await play(beat, map, files),
    live = await play(beat, map, files, { live: true });
  for (const [name, [left, right]] of Object.entries({ offline, live })) {
    // A sixteenth on the open hat rings on until the closed hat stops it half a second later.
    check(level(right, 5000, 0.3, 0.45) > 0.1, name + ' open hat must ring', level(right, 5000, 0.3, 0.45));
    check(
      level(right, 5000, 0.6, 0.8) < 1e-4,
      name + ' closed hat must stop it',
      level(right, 5000, 0.6, 0.8),
    );
    check(level(left, 2000, 0.6, 0.8) > 0.05, name + ' crash must go on', level(left, 2000, 0.6, 0.8));
    check(level(left, 2000, 2, 2.8) > 0.005, name + ' crash must ring out', level(left, 2000, 2, 2.8));
    check(level(left, 100, 0.52, 0.62) > 0.08, name + ' kick must sound', level(left, 100, 0.52, 0.62));
    // Half level and hard left. The hats sit at half right, the kick in the middle.
    const near = (a, b) => Math.abs(a / b - 1) < 0.01;
    check(level(right, 2000, 0.1, 0.4) < 1e-4, name + ' crash must be left');
    const expected = (level(tone(2000, 3, 1), 2000, 0.1, 0.4) * 0.5) / 1;
    check(
      near(level(left, 2000, 0.1, 0.4), expected),
      name + ' crash level',
      level(left, 2000, 0.1, 0.4),
      expected,
    );
    const angle = Math.atan2(level(right, 5000, 0.1, 0.4), level(left, 5000, 0.1, 0.4));
    check(near(angle, (1.5 * Math.PI) / 4), name + ' hat place', angle);
    check(near(level(left, 100, 0.52, 0.62), level(right, 100, 0.52, 0.62)), name + ' kick place');
  }
  const { bank } = offline;
  const tail = (source) => bank.tail(new OfflineAudioContext(1, 1, rate), S.compileSong(source));
  check((await tail(beat)) === 0, 'Tail of a crash inside the bar');
  const last = await tail(score([{ sample: 'kit', patterns: ['a'] }], { a: [[15, 'C#3', 1, 1]] }));
  check(Math.abs(last - 2.75) < 1e-6, 'Tail of a crash on the last step', last);

  // The kick is as loud in the middle of a spread kit as on its own.
  const alone = score(
    [{ sample: 'kit', patterns: ['a'], pan: 0, inserts: [{ type: 'saturation', drive: 3 }] }],
    {
      a: [[0, 'C2', 1, 1]],
    },
  );
  const among = score(alone.channels, {
    a: [
      [0, 'C2', 1, 1],
      [8, 'C#3', 1, 1],
    ],
  });
  const [a, b] = [
    await play(alone, map, files, { seconds: 0.4 }),
    await play(among, map, files, { seconds: 0.4 }),
  ];
  for (const side of [0, 1]) check(db(minus(a[side], b[side])) < -90, 'Level of a voice without a place');
  // Notes add their place to the channel's, also while automation moves it.
  const spread = (pan, automation) =>
    score([{ sample: 'kit', patterns: ['a'], pan: 0.2, automation }], {
      a: [[0, 'C2', 1, 1, pan ? { pan } : {}]],
    });
  for (const [note, automation, place] of [
    [-0.6, undefined, -0.4],
    [0.9, undefined, 1],
    [-0.6, { pan: [[0, 0.5]] }, -0.1],
  ]) {
    const [left, right] = await play(spread(note, automation), map, files, { seconds: 0.3 });
    const angle = Math.atan2(level(right, 100, 0.02, 0.22), level(left, 100, 0.02, 0.22));
    check(Math.abs(angle - ((place + 1) * Math.PI) / 4) < 0.01, 'Place of a note', angle, place);
  }
  // Two notes of a synth that sound together, each in a place of its own.
  const [left, right] = await play(
    score([{ patterns: ['a'], pan: 0, instrument: { oscillators: [{ wave: 'sine' }] } }], {
      a: [
        [0, 'A2', 6, 1, { pan: -0.5 }],
        [1, 'A4', 5, 1, { pan: 0.75 }],
      ],
    }),
    {},
    {},
  );
  for (const [hz, place] of [
    [110, -0.5],
    [440, 0.75],
  ]) {
    const angle = Math.atan2(level(right, hz, 0.5, 1.4), level(left, hz, 0.5, 1.4));
    check(Math.abs(angle - ((place + 1) * Math.PI) / 4) < 0.01, 'Place of a synth note', angle, place);
  }
}

async function strings() {
  const files = {
    low: wav(pluck(82.4, 3)),
    high: wav(pluck(329.6, 4, 0.35, 0.9995)),
    loop: wav(
      signal(1.2, (t) => 0.2 * (Math.sin(2 * Math.PI * 100 * t) + 0.5 * Math.sin(2 * Math.PI * 1500 * t))),
    ),
  };
  const zone = (file, root, more) => ({
    zones: [{ file, root, min: 0, ...more }],
    attack: 0.002,
    release: 0.25,
  });
  const map = { low: zone('low', 40), high: zone('high', 64), loop: zone('loop', 60, { loop: [0.2, 1.2] }) };
  const mute = { damping: 1, releaseMs: 60 };
  const guitar = (notes, more) => score([{ sample: 'low', patterns: ['a'], ...more }], { a: notes });
  const left = async (...args) => (await play(...args))[0];

  // The pick is whole. Then the highs and the level fall.
  const open = await left(guitar([[0, 'E2', 4, 1]]), map, files, { seconds: 2 }),
    muted = await left(guitar([[0, 'E2', 4, 1, mute]]), map, files, { seconds: 2 });
  check(
    db(minus(open, muted), 0, 0.01) < db(open, 0, 0.01) - 30,
    'Muted attack',
    db(minus(open, muted), 0, 0.01),
  );
  check(db(muted, 0.3, 0.5) < db(open, 0.3, 0.5) - 20, 'Muted body', db(muted, 0.3, 0.5), db(open, 0.3, 0.5));
  const lows = (x) => chain(x, [{ type: 'filter', hz: 300 }]);
  const thump = db(await lows(muted), 0.04, 0.1) - db(await lows(open), 0.04, 0.1);
  check(thump > -7, 'Muted thump', thump);
  check(db(muted, 0.04, 0.1) < db(open, 0.04, 0.1) - 9, 'Highs of a mute', db(muted, 0.04, 0.1));
  check(step(muted, 0.05) < step(open, 0.05), 'Click in a muted note', step(muted, 0.05));
  check(peak(muted, 1.065) < 1e-6, 'Stale ring after a mute', peak(muted, 1.061));
  check(peak(open, 1.061, 1.2) > 0.001 && peak(open, 1.2505) === 0, 'Release of an open note');

  // Muted and open notes on one patch, and a muted low string under a held high one, only add up.
  const both = [
    [0, 'E2', 2, 1, mute],
    [2, 'E2', 2, 1],
    [4, 'E2', 2, 1, mute],
    [6, 'E2', 2, 1],
  ];
  const held = [[0, 'E4', 14, 1, { sample: 'high' }], ...both.filter((n) => n[4])];
  for (const [name, notes] of Object.entries({ both, held })) {
    const render = (list) => left(guitar(list), map, files, { seconds: 3 });
    const [all, dry, damped] = await Promise.all([
      render(notes),
      render(notes.filter((n) => !n[4]?.damping)),
      render(notes.filter((n) => n[4]?.damping)),
    ]);
    check(db(minus(minus(all, dry), damped)) < -120, 'Voices disturb each other: ' + name);
  }
  // Every hit of a retrigger picks the string again.
  const hits = await left(guitar([[0, 'E2', 4, 1, { ...mute, retrigger: 4 }]]), map, files, { seconds: 1.2 });
  for (let i = 1; i < 4; i++)
    check(
      Math.abs(peak(hits, i / 4, i / 4 + 0.02) / peak(hits, 0, 0.02) - 1) < 0.05,
      'Retriggered attack',
      i,
    );

  // A seek inside a looped, half-damped sustain meets the level, tone and phase of the whole take.
  const looped = guitar([[0, 'C4', 12, 1, { sample: 'loop', damping: 0.45, releaseMs: 400 }]]);
  const whole = await left(looped, map, files, { seconds: 4 });
  for (const from of [0.5, 3, 6.3]) {
    const part = await left(looped, map, files, { seconds: 4 - from / 4, from });
    const rest = whole.slice(Math.round((from / 4) * rate));
    // A resumed note fades in for 220 ms.
    const error = db(minus(part, rest.slice(0, part.length)), 0.23) - db(rest, 0.23);
    check(error < -40, 'Seek into a damped loop', from, error);
    check(step(part) < step(whole) * 1.1, 'Click at a seek', from);
  }
  // The amp sees the damped string. Its first stage squeezes the pick, so the thump stays in reach.
  const driven = await left(
    guitar([[0, 'E2', 4, 1, mute]], { inserts: [{ type: 'highGain', drive: 24 }] }),
    map,
    files,
  );
  check(
    db(driven, 0.1, 0.2) - db(driven, 0, 0.05) > db(muted, 0.1, 0.2) - db(muted, 0, 0.05) + 6,
    'Amp after the damping',
  );
  check(db(driven, 1.6) < -90, 'Amp must fall silent', db(driven, 1.6));
}

async function amp() {
  const cabinet = { type: 'cabinet', resonance: 110, presence: 1, cutoff: 5000 };
  const at = (list, seconds = 2) => {
    const x = new Float32Array(seconds * rate);
    for (const [when, hz, length, level, loss] of list)
      pluck(hz, length, level, loss).forEach((v, i, all) => {
        const k = Math.round(when * rate) + i;
        if (k < x.length) x[k] += v * Math.min(1, (all.length - i) / 960);
      });
    return x;
  };
  const takes = {
    pick: at([[0.1, 82.4, 1.8, 0.35]]),
    mutes: at(Array.from({ length: 12 }, (_, i) => [0.1 + i * 0.14, 82.4, 0.1, 0.35, 0.96])),
    fifth: at([
      [0.1, 82.4, 1.8, 0.25],
      [0.112, 123.5, 1.8, 0.25],
      [0.12, 164.8, 1.8, 0.25],
    ]),
    lead: at([[0.1, 440, 1.8, 0.35, 0.9998]]),
  };
  const levels = {},
    audio = {};
  for (const [name, di] of Object.entries(takes)) {
    const before = await chain(di, [{ type: 'amp', drive: 8 }, cabinet]),
      after = await chain(di, [{ type: 'highGain', drive: 24 }, cabinet]);
    const row = { amp: db(before, 0.1, 1.9), highGain: db(after, 0.1, 1.9) };
    check(Math.abs(row.amp - row.highGain) < 5, 'Loudness of ' + name, row.amp, row.highGain);
    check(peak(after) < 1, 'Headroom of ' + name, peak(after));
    check(peak(after, 0, 0.09) < 1e-6, 'Noise before ' + name, peak(after, 0, 0.09));
    // How far the note falls from its body to its end. The new amp should hold on for longer.
    const fall = (x) => db(x, 0.3, 0.6) - db(x, 1.4, 1.6);
    if (name !== 'mutes') {
      Object.assign(row, { 'fall amp': fall(before), 'fall highGain': fall(after) });
      check(fall(after) < fall(before), 'Sustain of ' + name, fall(after), fall(before));
    } else
      check(
        db(after, 0.215, 0.235) < db(after, 0.105, 0.17) - 30,
        'Gaps between mutes',
        db(after, 0.215, 0.235),
      );
    levels[name] = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v.toFixed(1))]));
    // Listening copies at one loudness.
    for (const [kind, x] of [
      ['di', di],
      ['amp', before],
      ['highGain', after],
    ]) {
      const gain = 10 ** ((-20 - db(x, 0.1, 1.9)) / 20);
      const bytes = new Uint8Array(wav(x.map((v) => v * gain)));
      let text = '';
      for (let i = 0; i < bytes.length; i += 16384)
        text += String.fromCharCode(...bytes.subarray(i, i + 16384));
      audio[name + '-' + kind] = btoa(text);
    }
  }
  const hum = signal(3, (t) => 0.2 * Math.sin(2 * Math.PI * 110 * t));
  const high = (o) => ({ type: 'highGain', drive: 12, ...o });
  // Silence stays silent, whatever the gain.
  check(
    peak(await chain(new Float32Array(rate), [high({ drive: 60, input: 36, output: 24 })])) < 1e-9,
    'Noise',
  );
  // Output is a plain gain in dB. Input is one too, before the first stage.
  const quiet = await chain(hum, [high()]),
    loud = await chain(hum, [high({ output: 6 })]);
  check(Math.abs(db(loud, 1) - db(quiet, 1) - 6) < 0.01, 'Output in dB', db(loud, 1) - db(quiet, 1));
  const faint = hum.map((v) => v / 1000);
  const [clean, more] = [await chain(faint, [high()]), await chain(faint, [high({ input: 6 })])];
  check(Math.abs(db(more, 1) - db(clean, 1) - 6) < 0.05, 'Input in dB', db(more, 1) - db(clean, 1));

  // Sweep the drive by 24 dB and take the extra level back at the output.
  const points = await Promise.all(
    [12, 16, 20, 24, 28, 32, 36].map(async (drive) => [drive, db(await chain(hum, [high({ drive })]), 1, 2)]),
  );
  const sweep = await chain(hum, [high()], (params) => {
    points.forEach(([drive, level], i) => {
      const method = i ? 'linearRampToValueAtTime' : 'setValueAtTime';
      params.get('0.drive')[method](drive, 1 + i / 6);
      params.get('0.output')[method](points[0][1] - level, 1 + i / 6);
    });
  });
  for (let t = 0.9; t < 2.9; t += 0.1)
    check(Math.abs(db(sweep, t, t + 0.1) - points[0][1]) < 0.5, 'Level in a sweep', t, db(sweep, t, t + 0.1));
  const steady = await Promise.all([12, 36].map((drive) => chain(hum, [high({ drive })])));
  const most = Math.max(
    ...steady.map((x, i) => step(x, 1, 2) * 10 ** ((points[0][1] - points.at(-i)[1]) / 20)),
  );
  check(step(sweep, 0.9, 2.9) < most * 1.1, 'Transient in a sweep', step(sweep, 0.9, 2.9), most);

  // A seek into automated gain plays like the take from the start.
  const files = { tone: wav(signal(1, (t) => 0.2 * Math.sin(2 * Math.PI * 110 * t))) };
  const map = {
    tone: { attack: 0.01, release: 0.1, zones: [{ file: 'tone', root: 45, min: 0, loop: [0, 1] }] },
  };
  const song = score(
    [
      {
        ...{ sample: 'tone', patterns: ['a'], inserts: [high(), cabinet] },
        automation: {
          '0.drive': [
            [0, 12],
            [14, 40],
          ],
          '0.output': [
            [0, 0],
            [14, -12],
          ],
          '0.input': [
            [0, 0],
            [8, 6],
          ],
        },
      },
    ],
    { a: [[0, 'A2', 15, 1]] },
  );
  const [whole] = await play(song, map, files, { seconds: 3.5 });
  for (const from of [2, 7.5]) {
    const [part] = await play(song, map, files, { from, seconds: 3.5 - from / 4 });
    const rest = whole.slice(Math.round((from / 4) * rate));
    const error = db(minus(part, rest), 0.3) - db(rest, 0.3);
    check(error < -40, 'Seek into automated gain', from, error);
  }
  const bad = [{ drive: 61 }, { drive: 9, input: 40 }, { drive: 9, bassCut: 5 }, { drive: 9, tone: 1 }];
  for (const wrong of bad)
    check(
      await chain(hum, [high(wrong)]).then(
        () => false,
        () => true,
      ),
      'Accepted ' + JSON.stringify(wrong),
    );
  return { levels, audio };
}
