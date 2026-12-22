// Note by note ("wait mode"): the music stops at each note or chord until the right keys are played.
// Pure: notes in, verdicts out. The lesson screen moves the falling notes and lights the keys.
import type { TimelineNote } from '../viz/layout';

export const CHORD_EPS = 0.035; // seconds: notes starting this close together are one chord

export interface Group {
  time: number; // timeline seconds of the chord's first note
  notes: TimelineNote[];
  pitches: Set<number>;
}

/** Notes (sorted by start) grouped into chords: what has to be played together at each stop. */
export function groupChords(notes: TimelineNote[], eps = CHORD_EPS): Group[] {
  const groups: Group[] = [];
  for (const n of notes) {
    const g = groups[groups.length - 1];
    if (g && n.start - g.time <= eps) {
      if (!g.pitches.has(n.pitch)) {
        g.notes.push(n);
        g.pitches.add(n.pitch);
      }
    } else groups.push({ time: n.start, notes: [n], pitches: new Set([n.pitch]) });
  }
  return groups;
}

export type WaitVerdict =
  | { kind: 'hit'; advanced: boolean } // a right key; advanced when it completed the chord
  | { kind: 'wrong' } // a key that is not in this chord
  | { kind: 'apart' } // the chord's keys, but one after another: to be played again, together
  | { kind: 'ignored' }; // a key already played in this chord, or the previous chord's key again, or after the end

export class WaitSession {
  readonly groups: Group[];
  index = 0;
  wrong = 0;
  private struck = new Set<number>();
  private missedFirstTry: boolean[];
  private played: boolean[]; // chords the learner really played, rather than scrolled past
  private movedOn = -Infinity;
  private down = new Set<number>();
  private since = 0; // when the first key of this chord went down
  /** wrong keys since the last right one */
  stuck = 0;

  /** ``together``: ms within which a chord's keys must go down, unless they are all held; null: in any time. */
  constructor(
    notes: TimelineNote[],
    private together: number | null = null,
  ) {
    this.groups = groupChords(notes);
    this.missedFirstTry = this.groups.map(() => false);
    this.played = this.groups.map(() => false);
  }

  /** Every chord was played, from first to last. */
  get complete(): boolean {
    return this.played.every(Boolean);
  }
  get done(): boolean {
    return this.index >= this.groups.length;
  }
  get current(): Group | undefined {
    return this.groups[this.index];
  }
  /** Keys of the current chord not played yet. */
  remaining(): number[] {
    const g = this.current;
    return g ? [...g.pitches].filter((p) => !this.struck.has(p)) : [];
  }
  get notesDone(): number {
    let n = 0;
    for (let i = 0; i < this.index; i++) n += this.groups[i].notes.length;
    return n + this.struck.size;
  }
  get notesTotal(): number {
    return this.groups.reduce((n, g) => n + g.notes.length, 0);
  }

  /** ``at``: when, in milliseconds; without it any repeat of the previous chord is forgiven. */
  noteOn(pitch: number, at?: number): WaitVerdict {
    const g = this.current;
    this.down.add(pitch);
    if (!g) return { kind: 'ignored' };
    if (g.pitches.has(pitch)) {
      if (this.struck.has(pitch)) return { kind: 'ignored' };
      if (!this.struck.size) this.since = at ?? 0;
      this.struck.add(pitch);
      this.stuck = 0;
      if (this.struck.size < g.pitches.size) return { kind: 'hit', advanced: false };
      if (this.together !== null && at !== undefined && at - this.since > this.together && ![...g.pitches].every((p) => this.down.has(p))) {
        this.struck.clear();
        this.missedFirstTry[this.index] = true;
        return { kind: 'apart' };
      }
      this.played[this.index++] = true;
      this.struck.clear();
      this.movedOn = at ?? Infinity;
      return { kind: 'hit', advanced: true };
    }
    // the previous chord's key again, straight after it (a repeated strike or a bounce), is not a mistake
    if (this.index > 0 && (at === undefined || at - this.movedOn < 400) && this.groups[this.index - 1].pitches.has(pitch)) return { kind: 'ignored' };
    this.wrong++;
    this.stuck++;
    this.missedFirstTry[this.index] = true;
    return { kind: 'wrong' };
  }

  /** The rest of this chord was played for the learner: it counts neither for nor against. */
  shown() {
    if (!this.current) return;
    this.played[this.index] = false;
    this.missedFirstTry[this.index] = true;
    this.struck.clear();
    this.stuck = 0;
    this.index++;
  }

  noteOff(pitch: number) {
    this.down.delete(pitch);
  }

  /** Skip the current chord (the "Show me" help plays it for you); it counts as not first time. */
  skip() {
    if (this.done) return;
    this.missedFirstTry[this.index] = true;
    this.index++;
    this.struck.clear();
  }

  /**
   * Move the place in the music to the first chord at or after `time` (a scrub). Chords before it are
   * passed over (they count only if they were really played); the ones from it onwards are to play again.
   */
  jumpTo(time: number) {
    let i = this.groups.findIndex((g) => g.time >= time - 0.02);
    if (i < 0) i = this.groups.length;
    this.index = i;
    this.struck.clear();
    for (let k = i; k < this.groups.length; k++) this.missedFirstTry[k] = this.played[k] = false;
  }

  restart() {
    this.index = 0;
    this.wrong = 0;
    this.stuck = 0;
    this.struck.clear();
    this.missedFirstTry = this.groups.map(() => false);
    this.played = this.groups.map(() => false);
  }

  /** Notes right first time, out of the notes played. */
  firstTry(): { clean: number; total: number } {
    const notes = (ok: (i: number) => boolean) => this.groups.reduce((n, g, i) => n + (this.played[i] && ok(i) ? g.notes.length : 0), 0);
    return { clean: notes((i) => !this.missedFirstTry[i]), total: notes(() => true) };
  }
}
