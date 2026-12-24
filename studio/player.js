import { referenceFile } from './files.js';
import { Player, compileSong, MusicMixer, SampleBank, Sequencer, protectOutput } from '/dist/index.js';
const $ = (selector) => document.querySelector(selector);
const read = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw Error('Could not load ' + url);
  return response.json();
};
const colors = ['#83e4d5', '#ffc590', '#b5ceff', '#f9a5bc', '#cbdc94'];
const play = $('#play'),
  stop = $('#stop'),
  seek = $('#seek'),
  status = $('#status'),
  level = $('#level'),
  tracks = $('#tracks');
const names = {
  '01': 'Piano study A',
  '02': 'Piano study B',
  '03': 'Development',
  '04': 'Deep space',
  '05': 'Space combat',
  '06': 'Finale',
  '07': 'Main theme',
  10: 'Vast',
  11: 'Pulse',
  12: 'Eerie',
  13: 'Question',
  14: 'Return',
  15: 'Relay',
  16: 'Violin and synth',
  17: 'String harmonics',
  18: 'Classical guitar',
  19: 'Riff combat',
  21: 'Station',
  22: 'Quantum',
};
const variants = {
  '06-theme-finale-v02b': 'Finale · long opening',
  '21-station-quiet-v02': 'Ship · quiet',
  '22-quantum-v02': 'Quantum · pulse',
};
const titleFor = (file) => variants[file.replace('.song.json', '')] ?? names[file.slice(0, 2)] ?? file;
const files = await read('/songs'),
  refs = await read('/references');
const mode = $('#mode'),
  ab = $('#ab'),
  rendered = $('#rendered'),
  attack = $('#attack');
let reference,
  refBuffer,
  refGain,
  musicGain,
  original = false,
  active,
  player;
const live = () => !!(seq || player);
const elapsed = () => player?.position ?? song.secondsAt(seq.positionSteps());
function listen(a) {
  original = a;
  ab.setAttribute('aria-pressed', a);
  rendered.setAttribute('aria-pressed', !a);
  if (!ctx || !musicGain) return;
  refGain.gain.setTargetAtTime(a ? 1 : 0, ctx.currentTime, 0.01);
  musicGain.gain.setTargetAtTime(a ? 0 : 1, ctx.currentTime, 0.01);
}
ab.onclick = () => listen(true);
rendered.onclick = () => listen(false);
const bank = new SampleBank(await read('/bank/instruments.json'), (file) => '/bank/' + file);
let ctx,
  mixer,
  deck,
  seq,
  song,
  rows = [],
  version = 0,
  loadId = 0,
  frame,
  paused = 0;
function clock(seconds) {
  return (
    Math.floor((seconds + 0.00001) / 60) + ':' + String(Math.floor((seconds + 0.00001) % 60)).padStart(2, '0')
  );
}
function position(seconds) {
  seek.value = seconds;
  $('#time').textContent = clock(seconds) + ' / ' + clock(song.lengthSeconds);
  const step = song.stepAt(seconds);
  tracks.style.setProperty('--position', seconds / song.lengthSeconds);
  $('#bar').textContent =
    'Bar ' +
    Math.min(song.source.loopBars, song.barSteps.findLastIndex((s) => s <= step) + 1) +
    ' of ' +
    song.source.loopBars +
    ' · ' +
    song.notes.length +
    ' notes';
}
function tick() {
  if (!live()) return;
  if (!seek.matches(':active')) position(elapsed());
  for (const row of rows) {
    row.analyser.getFloatTimeDomainData(row.samples);
    let peak = 0;
    for (const v of row.samples) peak = Math.max(peak, Math.abs(v));
    row.meter.style.width = Math.max(0, Math.min(100, 100 + 40 * Math.log10(peak))) + '%';
  }
  frame = requestAnimationFrame(tick);
}
function halt(at = 0) {
  version++;
  cancelAnimationFrame(frame);
  if (reference) {
    reference.stop();
    reference.disconnect();
    reference = undefined;
  }
  player?.dispose();
  player = undefined;
  const old = deck;
  if (old) {
    old.fadeTo(0, 0.02);
    setTimeout(() => old.dispose(), 50);
  }
  seq?.stop();
  seq = undefined;
  deck = undefined;
  for (const row of rows) {
    row.analyser?.disconnect();
    row.meter.style.width = '0';
  }
  paused = at;
  if (song) position(at);
  play.textContent = '▶ Play';
  play.disabled = !song;
  stop.disabled = !at;
}
function gates() {
  const solo = rows.some((r) => r.solo);
  for (const [i, r] of rows.entries()) {
    const hear = (!solo || r.solo) && !r.muted;
    r.lane.style.opacity = hear && Number(level.value) * 3 >= r.layer ? 1 : 0.28;
    deck?.audible(i, hear);
    player?.tap(i).gain.setTargetAtTime(hear ? 1 : 0, ctx.currentTime, 0.008);
  }
}
async function start() {
  const id = ++version;
  try {
    ctx ??= new AudioContext();
    play.disabled = true;
    stop.disabled = false;
    status.textContent = 'Loading instruments…';
    let wakeTimer;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise((_, reject) => {
          wakeTimer = setTimeout(
            () => reject(Error('Audio suspended. Check the output device and press Play again.')),
            5000,
          );
        }),
      ]);
    } finally {
      clearTimeout(wakeTimer);
    }
    if (id !== version) return;
    if (!mixer) {
      const output = await protectOutput(ctx, ctx.destination);
      if (id !== version) {
        output.dispose();
        return;
      }
      musicGain = ctx.createGain();
      refGain = ctx.createGain();
      musicGain.connect(output.input);
      refGain.connect(output.input);
      mixer = new MusicMixer(ctx, musicGain, bank);
      listen(original);
    }
    if (!refBuffer && !ab.disabled) {
      const data = await fetch('/references/' + referenceFile(active)).then((r) => r.arrayBuffer());
      const decoded = await ctx.decodeAudioData(data);
      if (id !== version) return;
      refBuffer = decoded;
    }
    let at;
    if (mode.value === 'phrases') {
      const next = new Player(ctx, musicGain, (f) => '/phrases/' + f, undefined, bank);
      await next.load(song.source);
      if (id !== version) {
        next.dispose();
        return;
      }
      player = next;
      at = ctx.currentTime + 0.05;
      player.play({
        at,
        from: paused,
        intensity: +level.value,
        onEnded: () => {
          if (id === version) halt();
        },
      });
    } else {
      await bank.prepare(ctx, song);
      if (id !== version) return;
      deck = mixer.createDeck(song);
      at = ctx.currentTime + 0.05;
    }
    rows.forEach((r, i) => {
      r.analyser = ctx.createAnalyser();
      r.analyser.fftSize = 512;
      r.samples = new Float32Array(512);
      (player ?? deck).tap(i).connect(r.analyser);
    });
    gates();
    if (refBuffer) {
      reference = ctx.createBufferSource();
      reference.buffer = refBuffer;
      reference.connect(refGain);
      reference.start(at, paused);
    }
    if (deck) {
      deck.setIntensity(+level.value * 3, at, 0.01, true);
      deck.fadeTo(1, 0.02, at, 0);
      seq = new Sequencer({
        currentTime: () => ctx.currentTime,
        playVoice: (v) => deck.playVoice(v),
        automate: (...args) => deck.automate(...args),
        setInterval: (fn, ms) => window.setInterval(fn, ms),
        clearInterval: (id) => window.clearInterval(id),
      });
      seq.start(song, {
        at,
        fromStep: song.stepAt(paused),
        loop: false,
        onEnded: () => {
          if (id === version) halt();
        },
      });
    }
    play.textContent = 'Ⅱ Pause';
    play.disabled = false;
    status.textContent =
      ((player?.bytes ?? bank.decodedBytes) / 1048576).toFixed(1) +
      ' MiB ' +
      (player ? 'phrases' : 'samples');
    tick();
  } catch (e) {
    if (id === version) {
      halt();
      status.textContent = e.message;
    }
  }
}
function jump(seconds) {
  const resume = live();
  halt(Math.min(song.lengthSeconds - 0.01, seconds));
  if (resume) void start();
}
function draw(row) {
  const c = row.lane,
    scale = devicePixelRatio;
  const width = c.clientWidth,
    height = c.clientHeight;
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const g = c.getContext('2d');
  g.scale(scale, scale);
  const x = (t) => (width * t) / song.lengthSeconds;
  g.fillStyle = '#315366';
  for (const bar of song.barSteps) g.fillRect(x(song.secondsAt(bar)), 0, 1, height);
  if (row.clips) {
    g.fillStyle = row.color;
    for (const clip of row.clips)
      g.fillRect(
        x(song.secondsAt(clip.step)),
        height * 0.3,
        Math.max(1, x(clip.frames / 48000) - 2),
        height * 0.4,
      );
    return;
  }
  const pitches = row.notes.map((n) => n.midi),
    low = Math.min(...pitches) - 1,
    range = Math.max(...pitches) - low + 1;
  g.fillStyle = row.color;
  for (const n of row.notes) {
    g.globalAlpha = 0.35 + 0.65 * n.velocity;
    g.fillRect(
      x(n.startSeconds),
      height - 5 - ((height - 10) * (n.midi - low)) / range,
      Math.max(1, x(n.durationSeconds) - 0.6),
      Math.max(2, Math.min(6, height / range)),
    );
  }
}
const observer = new ResizeObserver(() => rows.forEach(draw));
observer.observe(tracks);
async function select(file, at = 0, resume = false) {
  const id = ++loadId;
  halt();
  song = undefined;
  play.disabled = true;
  seek.disabled = true;
  level.value = '1';
  observer.disconnect();
  tracks.replaceChildren();
  rows = [];
  status.textContent = 'Loading score…';
  for (const b of document.querySelectorAll('nav button'))
    b.setAttribute('aria-current', b.dataset.file === file);
  try {
    const source = await read('/examples/' + file);
    if (id !== loadId) return;
    if (file !== active) refBuffer = undefined;
    active = file;
    song = compileSong(source);
    ab.disabled = !refs.includes(referenceFile(file));
    $('#missing').hidden = !ab.disabled;
    listen(false);
    const recorded = mode.value === 'phrases';
    attack.hidden = !(recorded && source.sections?.some((s) => s.transition));
    attack.textContent = 'Attack!';
    if (!attack.hidden) level.value = '0';
    $('#download').href = '/examples/' + file;
    $('h1').textContent = titleFor(file);
    level.disabled = recorded
      ? !source.recording.some((r) => r.floor < 1)
      : !source.channels.some((c) => c.layer);
    $('#levelControl').hidden = level.disabled;
    bank.retain(recorded ? [] : [song]);
    rows = (recorded ? source.recording : source.channels).map((ch, i) => {
      const el = document.createElement('div');
      el.className = 'track';
      el.innerHTML =
        '<div class="controls"><strong></strong><button>M</button><button>S</button><div class="meter"><b></b></div></div><canvas></canvas>';
      const lane = el.querySelector('canvas'),
        color = colors[i % colors.length];
      const title = ch.name ?? ch.patterns.map((p) => (typeof p === 'string' ? p : p.name)).join(' / ');
      el.style.setProperty('--tint', color);
      el.querySelector('strong').textContent = title;
      lane.setAttribute(
        'aria-label',
        title + (recorded && source.recording.length > 1 ? ' clip boundaries' : ' pitch over time'),
      );
      const r = {
        lane,
        color,
        meter: el.querySelector('b'),
        clips: recorded && source.recording.length > 1 ? ch.clips : undefined,
        notes: recorded ? song.notes : song.notes.filter((n) => n.channel === i),
        layer: ch.layer ?? 0,
      };
      el.querySelectorAll('button').forEach((b, j) => {
        b.setAttribute('aria-pressed', 'false');
        b.setAttribute('aria-label', (j ? 'Solo ' : 'Mute ') + title);
        const flag = j ? 'solo' : 'muted';
        b.onclick = () => {
          r[flag] = !r[flag];
          b.setAttribute('aria-pressed', r[flag]);
          gates();
        };
      });
      lane.onclick = (e) => jump((song.lengthSeconds * e.offsetX) / lane.clientWidth);
      tracks.append(el);
      return r;
    });
    observer.observe(tracks);
    gates();
    seek.max = song.lengthSeconds;
    seek.disabled = false;
    paused = at;
    position(at);
    status.textContent =
      (recorded
        ? source.recording.reduce((n, r) => n + r.clips.length, 0) + ' phrases'
        : bank.files(song).size + ' samples') +
      ' · ' +
      source.bpm.toFixed(1) +
      ' grid BPM';
    play.disabled = false;
    if (resume) await start();
  } catch (e) {
    status.textContent = e.message;
  }
}
mode.onchange = () => {
  if (song) void select(active, live() ? elapsed() : paused, live());
};
play.onclick = () => (live() ? halt(elapsed()) : start());
stop.onclick = () => {
  halt();
  status.textContent = 'Stopped';
};
seek.onchange = () => jump(+seek.value);
attack.onclick = async () => {
  const strong = +level.value < 0.5;
  listen(false);
  if (!live()) await start();
  player?.setState(strong ? 'combat' : 'calm');
  level.value = strong ? '1' : '0';
  attack.textContent = strong ? 'Calm' : 'Attack!';
};
level.oninput = () => {
  player?.setIntensity(+level.value);
  attack.textContent = +level.value < 0.5 ? 'Attack!' : 'Calm';
  if (deck) deck.setIntensity(+level.value * 3, ctx.currentTime, 0.15, true);
  gates();
};
for (const file of files) {
  const b = document.createElement('button');
  b.dataset.file = file;
  const number = document.createElement('span');
  number.textContent = file.slice(0, 2);
  b.append(number, titleFor(file));
  b.onclick = () => select(file);
  $('nav').append(b);
}
await select(files.find((f) => f.startsWith('11-')) ?? files[0]);
