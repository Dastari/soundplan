import { type CompiledSong } from './sequencer.js';


export type ExitKind = 'calm' | 'door' | 'travel' | 'combat' | 'death';
export interface CueMarkers {
  /** MIDI pitch class. */
  readonly tonic: number;
  readonly minor: boolean;
  readonly entryBar: number;
  readonly phraseBars: number;
  readonly exit: ExitKind;
  readonly closingStep?: number;
}

