// Feeds a piece's notes to the sampler a little ahead of time. Called from the render loop (never from the
// audio thread); each call sends only the notes that enter the lookahead window, with exact start and end
// times, so the audio thread plays them sample-accurately however irregular these calls are.

export interface TimedNote {
  start: number; // seconds on the piece's timeline
  end: number;
  pitch: number;
  velocity: number;
}

export type ScheduledEvent = { type: 'on'; note: number; velocity: number; when: number } | { type: 'off'; note: number; when: number };

export class NoteScheduler {
  private cursor = 0;
  constructor(
    private notes: TimedNote[],
    public lookahead = 0.3,
  ) {
    this.notes = notes.slice().sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  }

  /** Start from `pieceTime`: notes that began before it are not played (a seek lands mid-note silently). */
  reset(pieceTime: number): void {
    let lo = 0, hi = this.notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.notes[mid].start < pieceTime - 1e-9) lo = mid + 1;
      else hi = mid;
    }
    this.cursor = lo;
  }

  get done(): boolean {
    return this.cursor >= this.notes.length;
  }

  /** Send every note starting before `pieceNow + lookahead`. `toWhen` maps piece time to audio-clock time. */
  pump(pieceNow: number, toWhen: (pieceTime: number) => number, send: (ev: ScheduledEvent) => void): number {
    const horizon = pieceNow + this.lookahead;
    let sent = 0;
    while (this.cursor < this.notes.length && this.notes[this.cursor].start < horizon) {
      const n = this.notes[this.cursor++];
      send({ type: 'on', note: n.pitch, velocity: n.velocity, when: toWhen(n.start) });
      send({ type: 'off', note: n.pitch, when: toWhen(Math.max(n.end, n.start + 0.02)) });
      sent++;
    }
    return sent;
  }
}
