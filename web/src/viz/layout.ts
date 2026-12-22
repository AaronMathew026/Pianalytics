// Pure layout and timeline maths for the falling-notes view. No DOM access.

const BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
export const isBlack = (p: number) => BLACK[((p % 12) + 12) % 12];

export const PIANO_LO = 21; // A0
export const PIANO_HI = 108; // C8

/** Pitch range to draw: the notes' range widened to whole octaves (C..B), at least `minSpan` semitones. */
export function pitchRange(pitches: Iterable<number>, minSpan = 24): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const p of pitches) {
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  if (lo === Infinity) {
    lo = 48;
    hi = 72;
  }
  lo -= ((lo % 12) + 12) % 12;
  hi += 11 - (((hi % 12) + 12) % 12);
  while (hi - lo + 1 < minSpan) {
    lo -= 12;
    if (hi - lo + 1 < minSpan) hi += 12;
  }
  return [Math.max(PIANO_LO, lo), Math.min(PIANO_HI, hi)];
}

export interface KeyboardLayout {
  lo: number;
  hi: number;
  whiteW: number;
  blackW: number;
  x: Float32Array; // indexed by MIDI pitch
  w: Float32Array;
  black: Uint8Array;
  width: number;
}

/** Key geometry for pitches lo..hi across `width` pixels. */
export function keyboardLayout(lo: number, hi: number, width: number): KeyboardLayout {
  let whites = 0;
  for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites++;
  const whiteW = width / Math.max(1, whites);
  const blackW = whiteW * 0.6;
  const x = new Float32Array(128), w = new Float32Array(128), black = new Uint8Array(128);
  let wi = 0;
  for (let p = lo; p <= hi; p++) {
    if (isBlack(p)) {
      black[p] = 1;
      x[p] = wi * whiteW - blackW / 2; // centred on the boundary with the previous white key
      w[p] = blackW;
    } else {
      x[p] = wi * whiteW;
      w[p] = whiteW;
      wi++;
    }
  }
  return { lo, hi, whiteW, blackW, x, w, black, width };
}

/** First index i with arr[i] >= value (arr sorted ascending). */
export function lowerBound(arr: ArrayLike<number>, value: number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index range [i0, i1) of notes (sorted by start) that can be on screen at `now`. */
export function visibleRange(starts: ArrayLike<number>, now: number, behind: number, ahead: number, maxDur: number): [number, number] {
  return [lowerBound(starts, now - behind - maxDur), lowerBound(starts, now + ahead + 1e-9)];
}

export interface ScoreNote {
  id: number;
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  hand: 'L' | 'R';
  bar: number;
}
export interface ScoreBar {
  number: number;
  start: number;
  end: number;
  numerator?: number;
}
export interface TimelineNote {
  id: number;
  pitch: number;
  hand: 'L' | 'R';
  bar: number;
  velocity: number;
  start: number;
  end: number;
}
export interface PassageOpts {
  start?: number; // score time of the passage start
  tempoPercent?: number;
  leadIn?: number;
  firstBar?: number;
  lastBar?: number;
  hands?: 'both' | 'L' | 'R';
}

/** Map score notes into a take timeline; the same formula as pianalytics.aligner.expected_from_notes. */
export function toTimeline(notes: ScoreNote[], o: PassageOpts = {}): TimelineNote[] {
  const { start = 0, tempoPercent = 100, leadIn = 0, firstBar = 1, lastBar = Infinity, hands = 'both' } = o;
  const scale = 100 / tempoPercent;
  const out: TimelineNote[] = [];
  for (const n of notes) {
    if (n.bar < firstBar || n.bar > lastBar) continue;
    if (hands !== 'both' && n.hand !== hands) continue;
    out.push({ id: n.id, pitch: n.pitch, hand: n.hand, bar: n.bar, velocity: n.velocity,
      start: leadIn + (n.start - start) * scale, end: leadIn + (n.end - start) * scale });
  }
  out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return out;
}

export function barsToTimeline(bars: ScoreBar[], o: PassageOpts = {}): { number: number; time: number; beats?: number; end: number }[] {
  const { start = 0, tempoPercent = 100, leadIn = 0, firstBar = 1, lastBar = Infinity } = o;
  const scale = 100 / tempoPercent;
  return bars.filter((b) => b.number >= firstBar && b.number <= lastBar).map((b) => ({ number: b.number, time: leadIn + (b.start - start) * scale, beats: b.numerator, end: leadIn + (b.end - start) * scale }));
}

/** Every beat of the bars on the timeline, for the metronome. */
export function beatsOf(bars: { time: number; beats?: number; end: number }[]): { time: number; accent: boolean }[] {
  return bars.flatMap((b) => {
    const n = b.beats ?? 4, len = b.end - b.time;
    return Array.from({ length: n }, (_, k) => ({ time: b.time + (len * k) / n, accent: k === 0 }));
  });
}

/** The count before a passage: whole bars of it where they are short enough, always at least a moment. */
export function countInFor(bar: ScoreBar | undefined, tempoPercent: number, bars: number): { seconds: number; beats: number; beat: number; perBar: number } {
  const perBar = bar?.numerator ?? 4;
  const beat = (((bar ? bar.end - bar.start : 2) * 100) / tempoPercent) / perBar;
  if (!bars || beat <= 0) return { seconds: 1.2, beats: 0, beat, perBar };
  let beats = perBar * bars;
  if (beats * beat > 8) beats = Math.max(2, Math.floor(8 / beat)); // a slow bar counted in full would be a long wait
  while (beats * beat < 1.2) beats += perBar;
  return { seconds: beats * beat, beats, beat, perBar };
}
