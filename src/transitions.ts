import type { Player } from './player.js';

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


/** Resolve a game snapshot on change. A rule can deliberately leave the player silent. */
export class Director<State> {
  private active?: Player;
  constructor(
    private rules: readonly {
      when: (state: State) => boolean;
      player?: Player;
      intensity?: (state: State) => number;
    }[],
  ) {}
  update(state: State) {
    const rule = this.rules.find((r) => r.when(state)),
      next = rule?.player;
    const value = rule?.intensity?.(state) ?? 1;
    if (this.active !== next) {
      const previous = this.active;
      const at = previous?.nextBoundary('bar');
      next?.play({ at, intensity: value, repeat: true });
      previous?.fadeOut(at);
      this.active = next;
    } else next?.setIntensity(value);
  }
  stop() {
    this.active?.stop();
    this.active = undefined;
  }
}

/** Preserve the incoming harmony. Move existing voices by octaves only. */
export function invertChord(midi: readonly number[], inversions = 0) {
  if (!Number.isSafeInteger(inversions) || inversions < 0 || inversions > midi.length)
    throw Error('Invalid inversion');
  const sorted = [...midi].sort((a, b) => a - b);
  return sorted.slice(inversions).concat(sorted.slice(0, inversions).map((v) => v + 12));
}
export function inScale(midi: number, root: number, intervals: readonly number[]) {
  return intervals.includes((((midi - root) % 12) + 12) % 12);
}
