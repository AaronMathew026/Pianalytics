// Reading in time: a few new bars with a rhythm, played along with a beat that does not wait. The bars are made
// up here, and judged here too: one simple voice in each hand needs no matching beyond "that key, about then".
import type { ScoreJson } from '../api';
import { pick, melody, PC, type Rng } from './theory';

export interface TimedLevel {
  label: string;
  hands: ('R' | 'L')[]; // one of these, or both together
  together?: boolean;
  keys: string[];
  beats: number[]; // beats in a bar
  bars: number;
  /** one beat, or a few, cut into notes (in beats) */
  cells: number[][];
  span: Record<'R' | 'L', [number, number]>;
  leap: number;
  bpm: number;
}
const FIVE = { R: [60, 67], L: [48, 55] } as TimedLevel['span'];
export const TIMED: TimedLevel[] = [
  { label: 'Two bars, right hand', hands: ['R'], keys: ['C'], beats: [4], bars: 2, cells: [[1], [1], [2]], span: FIVE, leap: 1, bpm: 60 },
  { label: 'Two bars, left hand', hands: ['L'], keys: ['C'], beats: [4], bars: 2, cells: [[1], [1], [2]], span: FIVE, leap: 1, bpm: 60 },
  { label: 'Four bars, either hand', hands: ['R', 'L'], keys: ['C', 'G', 'F'], beats: [4, 3], bars: 4, cells: [[1], [2], [0.5, 0.5]], span: { R: [60, 72], L: [43, 57] }, leap: 2, bpm: 66 },
  { label: 'Both hands', hands: ['R', 'L'], together: true, keys: ['C', 'G', 'F'], beats: [4, 3], bars: 4, cells: [[1], [1], [2]], span: { R: [60, 72], L: [43, 55] }, leap: 2, bpm: 60 },
  { label: 'Both hands, more keys', hands: ['R', 'L'], together: true, keys: ['D', 'Bb', 'A', 'Eb'], beats: [4, 3], bars: 4, cells: [[1], [0.5, 0.5], [1.5, 0.5], [2]], span: { R: [62, 79], L: [41, 57] }, leap: 3, bpm: 66 },
];

/** A bar filled with cells that fit what is left of it. */
function rhythm(cells: number[][], beats: number, r: Rng): number[] {
  const out: number[] = [];
  for (let left = beats; left > 0; ) {
    const c = pick(cells.filter((x) => x.reduce((a, b) => a + b, 0) <= left), r);
    out.push(...c);
    left -= c.reduce((a, b) => a + b, 0);
  }
  return out;
}

export interface Phrase {
  score: ScoreJson;
  hand: 'R' | 'L' | 'both';
  /** seconds a beat lasts */
  beat: number;
  beats: number;
}
export function phrase(level: number, bpm: number, r: Rng = Math.random): Phrase {
  const l = TIMED[level], key = pick(l.keys, r), beats = pick(l.beats, r), beat = 60 / bpm;
  const lead = l.together ? 'R' : pick(l.hands, r);
  const notes: ScoreJson['notes'] = [];
  const voice = (hand: 'R' | 'L', bars: number[][]) => {
    const line = melody({ length: bars.flat().length, low: l.span[hand][0], high: l.span[hand][1], key, leap: l.leap }, r);
    // it ends at home: on the nearest key note
    const last = line.length - 1, home = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6].map((d) => line[last] + d).find((p) => (p - PC[key] + 120) % 12 === 0 && p >= l.span[hand][0] && p <= l.span[hand][1]);
    if (home !== undefined && home !== line[last - 1]) line[last] = home;
    let i = 0;
    bars.forEach((cells, b) => {
      let t = b * beats;
      for (const d of cells) {
        notes.push({ id: 0, pitch: line[i++], start: t * beat, end: (t + d) * beat - 0.02, velocity: 80, hand, bar: b + 1 });
        t += d;
      }
    });
  };
  const bars = Array.from({ length: l.bars }, (_, b) => (b === l.bars - 1 ? [beats] : rhythm(l.cells, beats, r))); // the last bar is one long note
  voice(lead, bars);
  if (l.together) voice('L', Array.from({ length: l.bars }, () => [beats])); // long notes under the tune
  notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch).forEach((n, i) => (n.id = i));
  return {
    hand: l.together ? 'both' : lead,
    beat,
    beats,
    score: {
      key: `${key} major`,
      title: '',
      duration: l.bars * beats * beat,
      initial_bpm: bpm,
      time_signature: `${beats}/4`,
      bars: Array.from({ length: l.bars }, (_, b) => ({ number: b + 1, start: b * beats * beat, end: (b + 1) * beats * beat, numerator: beats, denominator: 4, bpm })),
      notes,
    },
  };
}

/** Ready for the next level: nearly every note, mostly on the beat, and without trying other keys on the way. */
export const readyFor = (t: { right: number; onTime: number; wrong: number; total: number }) => t.total > 0 && t.right >= 0.9 * t.total && t.onTime >= 0.7 * t.total && t.wrong <= 0.1 * t.total;

export type Mark = 'good' | 'early' | 'late' | 'miss';
/** Follows the player through a phrase. Times are seconds from the first bar; `tick` before looking at the marks. */
export class TimedJudge {
  readonly marks = new Map<number, Mark>();
  wrong = 0;
  private window: number;
  private near: number;
  constructor(private p: Phrase) {
    // eighth notes on one key are half a beat apart: a key belongs to the nearest of them
    this.window = p.beat * 0.4;
    this.near = Math.max(0.09, p.beat * 0.16);
  }
  noteOn(pitch: number, t: number): Mark | 'wrong' {
    this.tick(t);
    const n = this.p.score.notes.filter((x) => x.pitch === pitch && !this.marks.has(x.id) && Math.abs(x.start - t) <= this.window).sort((a, b) => Math.abs(a.start - t) - Math.abs(b.start - t))[0];
    if (!n) {
      this.wrong++;
      return 'wrong';
    }
    const d = t - n.start, mark = Math.abs(d) <= this.near ? 'good' : d < 0 ? 'early' : 'late';
    this.marks.set(n.id, mark);
    return mark;
  }
  /** Notes whose time has gone are missed. True if something changed. */
  tick(t: number): boolean {
    let changed = false;
    for (const n of this.p.score.notes)
      if (!this.marks.has(n.id) && t > n.start + this.window) {
        this.marks.set(n.id, 'miss');
        changed = true;
      }
    return changed;
  }
  count() {
    const all = [...this.marks.values()], of = (m: Mark) => all.filter((x) => x === m).length;
    return { right: of('good') + of('early') + of('late'), onTime: of('good'), early: of('early'), late: of('late'), missed: of('miss'), wrong: this.wrong, total: this.p.score.notes.length };
  }
}
