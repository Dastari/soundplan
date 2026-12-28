import type { CueMarkers } from './transitions.js';
export type PatchName = 'flute' | 'pluck' | 'strings' | 'subtractive' | 'wavetable' | 'fm';

/** Base waveforms for voices without a wavetable. */
export type InstrumentWave = 'sine' | 'triangle' | 'sawtooth' | 'square';

/** One oscillator layer of an instrument voice. */
export interface InstrumentOscillator {
  readonly wave: InstrumentWave;
  /** Fourier amplitudes starting at the fundamental. Adjacent frames crossfade. */
  readonly table?: readonly (readonly number[])[];
  readonly scanHz?: number;
  /** Frequency modulation in multiples of the carrier. */
  readonly fm?: { ratio: number; index: number; decay: number };
  /** Frequency multiple of the played note: 1 = unison, 2 = octave up, 2.76 = bell partial. */
  readonly ratio?: number;
  /** Fixed detune in cents; pairs of ±cents make a chorused, "analogue" layer. */
  readonly detuneCents?: number;
  /** Linear mix level of this layer before the voice filter (default 1). */
  readonly gain?: number;
  /** When set, this layer fades out on its own over `decay` seconds (bell/tine partials). */
  readonly decay?: number;
  /** Stereo position of this layer, -1 (left) … 1 (right); used to spread pads. */
  readonly pan?: number;
}

export interface InstrumentEnvelope {
  /** Seconds from silence to the velocity peak. */
  readonly attack: number;
  /** Time constant (seconds, roughly 95% settled) from peak to the sustain level. */
  readonly decay: number;
  /** Sustain level as a fraction of the peak (0 = percussive). */
  readonly sustain: number;
  /** Seconds for the note to die away after its length ends. */
  readonly release: number;
}

export interface InstrumentFilter {
  readonly type: 'lowpass' | 'bandpass' | 'highpass';
  /** Resting cutoff for a middle-C note at full velocity. */
  readonly cutoffHz: number;
  /** Resonance (Q). 0.5–1 is smooth; above 4 becomes whistly. */
  readonly q: number;
  /** Octaves the cutoff opens above `cutoffHz` at the note start (the "brightness pluck"). */
  readonly envOctaves: number;
  /** Time constant (seconds) for the filter envelope to settle back to `cutoffHz`. */
  readonly envDecay: number;
  /** 0 = fixed cutoff, 1 = cutoff follows pitch fully (keeps high notes as bright as low ones). */
  readonly keyTrack: number;
  /** Octaves the cutoff closes at velocity 0 (soft notes are darker, like real instruments). */
  readonly velocityOctaves: number;
  readonly lfo?: { rateHz: number; cents: number; wave?: InstrumentWave };
}

export interface InstrumentNoise {
  /** Linear level of the filtered-noise layer (breath, rosin, rattle). */
  readonly gain: number;
  /** Band-pass centre frequency of the noise. */
  readonly filterHz: number;
  readonly q: number;
  /** Seconds for the noise burst to fade; 0 = follow the amplitude envelope (breathy sustain). */
  readonly decay: number;
}

export interface InstrumentVibrato {
  readonly rateHz: number;
  readonly depthCents: number;
  /** Seconds after note start before vibrato fades in (natural players wait before vibrating). */
  readonly delay: number;
}

export interface InstrumentSends {
  /** Level sent to the shared hall reverb. */
  readonly reverb: number;
  /** Level sent to the stereo chorus (width and shimmer). */
  readonly chorus: number;
  /** Level sent to the tempo-synced ping-pong echo. */
  readonly delay: number;
}

/** Complete synth definition for one patch. */
export interface Instrument {
  readonly oscillators: readonly InstrumentOscillator[];
  readonly noise?: InstrumentNoise;
  readonly amp: InstrumentEnvelope;
  readonly filter: InstrumentFilter;
  readonly vibrato?: InstrumentVibrato;
  /** Pitch starts `cents` sharp and glides down to the note over `seconds` (woody thump, tine). */
  readonly pitchDrop?: { readonly cents: number; readonly seconds: number };
  /** 0 = every note equally loud, 1 = velocity fully scales loudness. */
  readonly velocity: number;
  /** Output trim so patches sit at comparable loudness at `vol` 1. */
  readonly gain: number;
  /** Default stereo position of the channel, -1 … 1. */
  readonly pan: number;
  readonly sends: InstrumentSends;
  /** Ignore authored note length; the voice ends after attack + decay + release (drums, plucks). */
  readonly oneShot?: boolean;
  /** Default random timing (±ms) and velocity (±fraction) humanisation for this patch. */
  readonly humanize: { readonly timingMs: number; readonly velocity: number };
}

/** Additive per-channel overrides: nested objects merge shallowly; `oscillators` replaces the list. */
export interface InstrumentOverrides {
  readonly oscillators?: readonly InstrumentOscillator[];
  readonly noise?: Partial<InstrumentNoise>;
  readonly amp?: Partial<InstrumentEnvelope>;
  readonly filter?: Partial<InstrumentFilter>;
  readonly vibrato?: Partial<InstrumentVibrato>;
  readonly pitchDrop?: { readonly cents: number; readonly seconds: number };
  readonly velocity?: number;
  readonly gain?: number;
  readonly pan?: number;
  readonly sends?: Partial<InstrumentSends>;
  readonly oneShot?: boolean;
  readonly humanize?: Partial<Instrument['humanize']>;
}

/**
 * The way to the next point. `'hold'` keeps the value and then jumps. A number from -1 to 1 bends the
 * line: above zero most of the change comes late, below zero early. Zero is straight.
 */
export type Shape = 'hold' | number;
export type AutomationPoint = readonly [step: number, value: number, shape?: Shape];
export type Automation = Record<string, readonly AutomationPoint[]>;

/** `[step, note, lengthInSteps, velocity?]`; velocity is 0–1 and defaults to 0.8. */
export interface RowEffects {
  /** Select an alternate sample instrument on this row. Routing and timing stay on the channel. */
  readonly sample?: SampleName;
  /** Deliberate pickup or rolled chord that may brush a neighbouring row. */
  readonly grace?: 1;
  /** Fractions of one step, then number of evenly spaced attacks. */
  readonly delay?: number;
  readonly retrigger?: number;
  /** One-based alternate within the selected root and velocity layer. Retriggers advance from here. */
  readonly take?: number;
  /** Start below/above the target, reach it over the first part of the note. */
  readonly bendCents?: number;
  readonly vibratoDelay?: number;
  /** Skip the pick transient when the left hand carries the phrase. */
  readonly legatoMs?: number;
  readonly slideCents?: number;
  /** Signed cents relative to the corrected sample. Offsets are local steps. */
  readonly pitchCurve?: readonly (readonly [offsetSteps: number, signedCents: number, shape?: Shape])[];
  /** Per-voice multiplier after the normal envelope. */
  readonly gainCurve?: readonly (readonly [offsetSteps: number, multiplier: number, shape?: Shape])[];
  readonly vibratoCents?: number;
  /** Gain multiplier at note off. */
  readonly endVolume?: number;
  /** Stereo position added to the channel's, -1 (left) to 1 (right). */
  readonly pan?: number;
  /** Fade after note off in milliseconds. Replaces the release of the take, the phrasing and the instrument. */
  readonly releaseMs?: number;
  /** The hand on the string, 0 to 1. The attack stays whole, then the highs and the level die away before the inserts. */
  readonly damping?: number;
}

export type SampleName = string;
export type SongNote = readonly [
  step: number,
  note: string,
  length: number,
  velocity?: number,
  effects?: RowEffects,
];

export interface SongPattern {
  readonly steps: number;
  readonly notes: readonly SongNote[];
}

export interface SongChannel {
  /** Include this part alongside recorded layers when using Player. */
  readonly alongside?: boolean;
  /**
   * Short, oneShot and ring skip held notes on seek. Ring also plays each recording to its end.
   * Bowed applies string joins and releases to custom banks.
   */
  readonly articulation?: 'short' | 'oneShot' | 'ring' | 'bowed';
  readonly chokeGroup?: number;
  /** Second microphone, doubled guitar, ornamental parts, etc. */
  readonly optional?: boolean;
  readonly sample?: SampleName;
  /** Minimum intensity for this layer. Zero is always on. */
  readonly layer?: number;
  readonly patch: PatchName;
  readonly vol: number;
  readonly patterns: readonly (
    | string
    | { name: string; transpose?: number; velocity?: number; when?: string }
  )[];
  readonly locked?: boolean;
  /** Cycle through overlapping pitches from the same row. */
  readonly arp?: {
    every: number;
    gate?: number;
    order?: 'up' | 'down' | 'bounce';
  };
  readonly inserts?: readonly Insert[];
  /** Blend a second insert chain from the same channel input, before volume, pan and sends. */
  readonly parallel?: { readonly mix: number; readonly inserts: readonly Insert[] };
  readonly bus?: string;
  readonly automation?: Automation;
  /** Moves the whole part, -100 to 100 ms, after swing and before the humanised timing. */
  readonly offsetMs?: number;
  /** Stereo position -1 … 1; defaults to the patch pan. */
  readonly pan?: number;
  /** Per-channel send levels; default to the patch sends. */
  readonly sends?: Partial<InstrumentSends>;
  /** Per-channel tweaks to the patch sound. */
  readonly instrument?: InstrumentOverrides;
}

/** Song-wide effect settings. All optional. */
export interface SongFx {
  /** Reverb return level (default 0.9). */
  readonly reverb?: number;
  /** Echo time in beats (default 0.75 = dotted eighth). */
  readonly delayBeats?: number;
  /** Echo feedback 0–0.7 (default 0.32). */
  readonly delayFeedback?: number;
}

export interface SongSource {
  readonly recording?: readonly PhraseLayer[];
  readonly sections?: readonly Section[];
  readonly stingers?: Record<string, { file: string; gain: number }>;
  /** Notes sharing a row share one timing gesture. Piano hands also share a seat and sends. */
  readonly buses?: Record<
    string,
    {
      gain: number;
      inserts?: readonly Insert[];
      duckBy?: number;
      depth?: number;
    }
  >;
  /** The whole mix with its reverb and echo, before the limiter. Automation also takes `volume`. */
  readonly master?: { readonly inserts?: readonly Insert[]; readonly automation?: Automation };
  readonly sharedPulse?: boolean;
  readonly kind?: 'theme' | 'piece' | 'combat' | 'sting';
  /** Repedal at each event even if the depth repeats. Default is one pedal per quiet bar. */
  readonly pedal?: readonly (readonly [step: number, depth: 'down' | 'half' | 'up'])[];
  readonly articulation?: 'flowing' | 'tight';
  readonly markers?: CueMarkers;
  readonly fragment?: {
    readonly zone: string;
    readonly affinity: string;
    readonly reply?: number;
  };
  readonly character?: 'dark' | 'boss' | 'combat';
  /** Optional 'linear' interpolates BPM in score space from the previous point. */
  readonly tempo?: readonly (readonly [step: number, bpm: number, curve?: 'linear'])[];
  /** Zero-based bar, numerator and denominator. BPM always counts quarters. */
  readonly meter?: readonly (readonly [bar: number, beats: number, unit: number])[];
  /** Key changes by zero-based bar, with the tonic as a pitch class. `markers` holds the key before them. */
  readonly keys?: readonly (readonly [bar: number, tonic: number, minor: boolean])[];
  /**
   * Optional conductor track for auditions. Live games can drive the same deck gains.
   * With a number as its shape, a point passes the levels in between on the beat.
   */
  readonly intensity?: readonly (readonly [step: number, level: number, shape?: Shape])[];
  readonly name: string;
  readonly bpm: number;
  readonly swing: number;
  readonly stepsPerBeat: number;
  readonly beatsPerBar: number;
  readonly loopBars: number;
  readonly masterGainDb: number;
  readonly loop?: boolean;
  readonly channels: readonly SongChannel[];
  readonly patterns: Readonly<Record<string, SongPattern>>;
  /** Multiplies every patch's humanisation (0 = machine-tight, default 1). */
  readonly humanize?: number;
  readonly fx?: SongFx;
}

export type Insert =
  | { type: 'width'; width: number }
  | { type: 'eq'; hz: number; db: number; q?: number; shape?: 'peak' | 'lowShelf' | 'highShelf' }
  | {
      type: 'filter';
      hz: number;
      q?: number;
      depth?: number;
      rate?: number;
      mode?: 'lowpass' | 'highpass' | 'bandpass';
    }
  | {
      /** An echo on the tempo, for one part. */
      type: 'delay';
      /** Time between repeats in quarter notes. */
      beats: number;
      /** Level of each repeat against the one before, 0 to 0.95. */
      feedback: number;
      /** Level of the echo beside the dry signal. */
      mix: number;
      /** Low-pass on every repeat in Hz (default 6000). */
      tone?: number;
    }
  | { type: 'saturation' | 'amp'; drive: number; tone?: number }
  | {
      /** Two saturating stages for a clean guitar signal. Put a cabinet after it. */
      type: 'highGain';
      /** Gain into the second stage in dB. */
      drive: number;
      /** Gain into the first stage in dB (default 0). */
      input?: number;
      /** Level after the amp in dB (default 0). */
      output?: number;
      /** High-pass before the first stage in Hz (default 140). */
      bassCut?: number;
      /** Low-pass after the second stage in Hz (default 6000). */
      tone?: number;
    }
  | { type: 'compressor'; threshold: number; ratio: number; attack?: number; release?: number; knee?: number }
  | { type: 'cabinet'; resonance?: number; presence?: number; cutoff?: number }
  | { type: 'room'; size: number; mix: number }
  | { type: 'tremolo'; rate: number; depth: number };

export interface Section {
  name: string;
  entry: number;
  exit: number;
  repeat?: boolean;
  /** Played by name, the section repeats from this bar to its exit until another one follows. */
  hold?: number;
  transition?: {
    /** Start opening the layer filters this many beats before their entries, capped at one bar. */
    leadBeats?: number;
    accent?: string;
    holdSeconds?: number;
    release?: Record<string, { delayBeats: number; fadeBeats: number }>;
  };
}
/** A stretch of a performance placed on the score. */
export interface PhraseClip {
  step: number;
  file: string;
  /** Length heard from the step onwards, at 48 kHz. */
  frames: number;
  /** Seconds into the file where the step falls. */
  offset?: number;
  /** Level of this clip (default 1). */
  gain?: number;
  /** Crossfade in seconds that ends on the step, so the first attack stays whole. Needs offset >= join. */
  join?: number;
  /** Other performances of the same bars. Each pass of a repeat plays the next one. */
  takes?: readonly { file: string; offset?: number; gain?: number }[];
}
export interface PhraseLayer {
  name: string;
  /** At intensity 0 the layer retains this fraction of its level. */
  floor: number;
  /** Fraction at maximum intensity. Set to zero to fade a calm layer out. */
  ceiling?: number;
  threshold?: number;
  quantize: 'beat' | 'bar' | 'phrase';
  fadeBeats: number;
  cutoff?: number;
  halfTime?: boolean;
  pan?: number;
  gain?: number;
  inserts?: readonly Insert[];
  automation?: Automation;
  clips: readonly PhraseClip[];
}
