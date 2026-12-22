// What the exercises are made of: scales with their fingering, chords and their names, intervals, melodies to read.
import { isMinor, signature, spell } from '../viz/notation';

export type Rng = () => number;
export const pick = <T>(a: readonly T[], r: Rng) => a[Math.min(a.length - 1, Math.floor(r() * a.length))];
export const pc = (p: number) => ((p % 12) + 12) % 12;
const pretty = (s: string) => s.replace(/#/g, '♯').replace(/b/g, '♭');

/** Keys in the order of the circle of fifths, easiest first. */
export const MAJOR_KEYS = ['C', 'G', 'F', 'D', 'Bb', 'A', 'Eb', 'E', 'Ab', 'B', 'Db', 'F#'] as const;
export const MINOR_KEYS = ['A', 'E', 'D', 'B', 'G', 'F#', 'C', 'C#', 'F', 'G#', 'Bb', 'Eb'] as const;
export const PC: Record<string, number> = { C: 0, 'C#': 1, Db: 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, Ab: 8, A: 9, Bb: 10, B: 11 };

// -- scales, arpeggios and chords -------------------------------------------------------------------------------------
export const PATTERNS = {
  major: { label: 'Major scale', minor: false, steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { label: 'Natural minor scale', minor: true, steps: [0, 2, 3, 5, 7, 8, 10] },
  harmonic: { label: 'Harmonic minor scale', minor: true, steps: [0, 2, 3, 5, 7, 8, 11] },
  arpeggio: { label: 'Major arpeggio', minor: false, steps: [0, 4, 7] },
  arpeggioMinor: { label: 'Minor arpeggio', minor: true, steps: [0, 3, 7] },
  chords: { label: 'Chords and inversions', minor: false, steps: [0, 4, 7] },
} as const;
export type Pattern = keyof typeof PATTERNS;
export type Hand = 'R' | 'L' | 'both';

// One octave up from the tonic, as printed in the usual scale manuals; the last finger is the top note's when the scale
// stops there. Keyed by the tonic's pitch class.
const MAJOR_R: Record<number, string> = { 0: '12312345', 1: '23123412', 2: '12312345', 3: '31234123', 4: '12312345', 5: '12341234', 6: '23412312', 7: '12312345', 8: '34123123', 9: '12312345', 10: '41231234', 11: '12312345' };
const MAJOR_L: Record<number, string> = { 0: '54321321', 1: '32143213', 2: '54321321', 3: '32143213', 4: '54321321', 5: '54321321', 6: '43213214', 7: '54321321', 8: '32143213', 9: '54321321', 10: '32143213', 11: '43214321' };
const MINOR_R: Record<number, string> = { 0: '12312345', 1: '34123123', 2: '12312345', 3: '31234123', 4: '12312345', 5: '12341234', 6: '34123123', 7: '12312345', 8: '34123123', 9: '12312345', 10: '41231234', 11: '12312345' };
const MINOR_L: Record<number, string> = { 0: '54321321', 1: '32143213', 2: '54321321', 3: '21432132', 4: '54321321', 5: '54321321', 6: '43213214', 7: '54321321', 8: '32132143', 9: '54321321', 10: '21321432', 11: '43214321' };
const WHITE = new Set([0, 2, 4, 5, 7, 9, 11]);

export interface Stop {
  /** what is played together */
  notes: { pitch: number; hand: 'L' | 'R'; finger?: number }[];
}

function run(tonic: number, octaves: number, hand: 'L' | 'R', pattern: Pattern): { pitch: number; finger?: number }[] {
  const { steps, minor } = PATTERNS[pattern];
  const up: { pitch: number; finger?: number }[] = [];
  const n = steps.length;
  const table = n === 7 ? (minor ? (hand === 'R' ? MINOR_R : MINOR_L) : hand === 'R' ? MAJOR_R : MAJOR_L)[pc(tonic)] : null;
  for (let i = 0; i <= n * octaves; i++) {
    const last = i === n * octaves, first = i === 0;
    let finger: number | undefined;
    if (table) {
      // inside a longer run the thumb passes, so the tonic takes the first octave's finger again (left: the last one's)
      if (last) finger = Number(table[n]);
      else if (hand === 'R') finger = Number(table[i % n]);
      else finger = first ? Number(table[0]) : i % n === 0 ? Number(table[n]) : Number(table[i % n]);
      if (hand === 'R' && !last && i > 0 && i % n === 0 && table[0] === '1') finger = 1;
    } else if (WHITE.has(pc(tonic))) {
      // arpeggios on a white key: 1 2 3 (1) … 5, and 5 4 2 1 in the left
      finger = hand === 'R' ? (last ? 5 : [1, 2, 3][i % 3]) : first ? 5 : last ? 1 : i % 3 === 0 ? 1 : [0, 4, 2][i % 3];
    }
    up.push({ pitch: tonic + 12 * Math.floor(i / n) + steps[i % n], finger });
  }
  return [...up, ...up.slice(0, -1).reverse()];
}

/** The exercise as stops: up and down again, with both hands an octave apart. */
export function exercise(key: string, pattern: Pattern, octaves: number, hand: Hand): Stop[] {
  const low = 48 + PC[key] - (PC[key] > 7 ? 12 : 0);
  if (pattern === 'chords') {
    const t = PC[key] + 60 - (PC[key] > 7 ? 12 : 0);
    const shapes = [[0, 4, 7], [4, 7, 12], [7, 12, 16], [12, 16, 19]].map((s) => s.map((x) => x + t));
    const all = [...shapes, ...shapes.slice(0, -1).reverse()];
    const fingers = { R: [[1, 3, 5], [1, 2, 5], [1, 3, 5], [1, 3, 5]], L: [[5, 3, 1], [5, 3, 1], [5, 2, 1], [5, 3, 1]] };
    return all.map((c, i) => {
      const f = i < 4 ? i : 6 - i;
      return { notes: (hand === 'both' ? (['L', 'R'] as const) : [hand]).flatMap((h) => c.map((p, k) => ({ pitch: h === 'L' ? p - 12 : p, hand: h, finger: fingers[h][f][k] }))) };
    });
  }
  const r = run(low + 12, octaves, 'R', pattern), l = run(low, octaves, 'L', pattern);
  return r.map((x, i) => ({
    notes: hand === 'R' ? [{ ...x, hand: 'R' as const }] : hand === 'L' ? [{ ...l[i], hand: 'L' as const }] : [{ ...l[i], hand: 'L' as const }, { ...x, hand: 'R' as const }],
  }));
}
export const keyLabel = (key: string, pattern: Pattern) => `${pretty(key)} ${PATTERNS[pattern].minor ? 'minor' : 'major'}`;

/** How even the playing was: the usual gap between notes, and how far gaps stray from it (0 = like clockwork). */
export function evenness(times: number[]): { bpm: number; spread: number } | null {
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  if (gaps.length < 4) return null;
  const mid = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (mid <= 0) return null;
  const off = gaps.map((g) => Math.abs(g - mid) / mid).sort((a, b) => a - b);
  return { bpm: Math.round(60000 / mid), spread: off[Math.floor(off.length / 2)] };
}

// -- chord names ------------------------------------------------------------------------------------------------------
const CHORDS: [string, number[]][] = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]],
  ['dim7', [0, 3, 6, 9]], ['m7♭5', [0, 3, 6, 10]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['6', [0, 4, 7, 9]], ['m6', [0, 3, 7, 9]],
  ['m(maj7)', [0, 3, 7, 11]], ['add9', [0, 2, 4, 7]], ['9', [0, 2, 4, 7, 10]], ['maj9', [0, 2, 4, 7, 11]], ['m9', [0, 2, 3, 7, 10]], ['7', [0, 4, 10]], ['maj7', [0, 4, 11]], ['m7', [0, 3, 10]],
];
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
/** "Am7/G" for what is held, "Perfect fifth" for two notes, null when it has no usual name. The bass is tried first. */
export function chordName(pitches: number[]): string | null {
  const sorted = [...new Set(pitches)].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const bass = pc(sorted[0]);
  const set = [...new Set(sorted.map(pc))];
  if (set.length === 1) return NAMES[bass];
  if (sorted.length === 2) return INTERVALS[sorted[1] - sorted[0]] ?? null;
  for (const root of [bass, ...set.filter((x) => x !== bass)]) {
    const shape = set.map((x) => pc(x - root)).sort((a, b) => a - b).join();
    const hit = CHORDS.find(([, s]) => s.join() === shape);
    if (hit) return NAMES[root] + hit[0] + (root === bass ? '' : `/${NAMES[bass]}`);
  }
  return null;
}

// -- ear training -----------------------------------------------------------------------------------------------------
export const INTERVALS: Record<number, string> = {
  1: 'Minor second', 2: 'Major second', 3: 'Minor third', 4: 'Major third', 5: 'Perfect fourth', 6: 'Tritone', 7: 'Perfect fifth',
  8: 'Minor sixth', 9: 'Major sixth', 10: 'Minor seventh', 11: 'Major seventh', 12: 'Octave',
};
export const EAR = {
  intervals: { label: 'Intervals', about: 'Two notes, one after the other. How far apart are they?', levels: [[4, 7, 12], [2, 3, 4, 5, 7, 12], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]] },
  chords: { label: 'Chords', about: 'Three or four notes at once. Which kind of chord is it?', levels: [['Major', 'Minor'], ['Major', 'Minor', 'Diminished', 'Augmented'], ['Major', 'Minor', 'Diminished', 'Dominant seventh', 'Major seventh', 'Minor seventh']] },
  echo: { label: 'Play it back', about: 'A short tune. Play the same notes on your keys.', levels: [3, 4, 6] },
} as const;
export type EarKind = keyof typeof EAR;
/** One choice as it sounds from a given lowest note: to hear them all side by side. */
export const sample = (kind: EarKind, choice: string, low: number): number[][] =>
  kind === 'chords' ? [QUALITY[choice].map((x) => x + low)] : [[low], [low + Number(Object.keys(INTERVALS).find((n) => INTERVALS[Number(n)] === choice))]];
/** What there is to tell apart at a level. */
export const choicesOf = (kind: EarKind, level: number): string[] =>
  kind === 'intervals' ? EAR.intervals.levels[level].map((x) => INTERVALS[x]) : kind === 'chords' ? [...EAR.chords.levels[level]] : [];
const QUALITY: Record<string, number[]> = {
  Major: [0, 4, 7], Minor: [0, 3, 7], Diminished: [0, 3, 6], Augmented: [0, 4, 8], 'Dominant seventh': [0, 4, 7, 10], 'Major seventh': [0, 4, 7, 11], 'Minor seventh': [0, 3, 7, 10],
};
export interface Question {
  /** notes played at each moment */
  play: number[][];
  answer: string;
  choices: string[];
  /** for "play it back" */
  tune?: number[];
}
export function question(kind: EarKind, level: number, r: Rng = Math.random, last?: Question): Question {
  for (let tries = 0; ; tries++) {
    const q = make(kind, level, r);
    if (tries > 8 || !last || q.play.join('|') !== last.play.join('|')) return q; // not the same twice running
  }
}
function make(kind: EarKind, level: number, r: Rng): Question {
  if (kind === 'intervals') {
    const set = EAR.intervals.levels[level], n = pick(set, r), low = 55 + Math.floor(r() * 12);
    const down = level === 2 && r() < 0.4;
    return { play: down ? [[low + n], [low]] : [[low], [low + n]], answer: INTERVALS[n], choices: set.map((x) => INTERVALS[x]) };
  }
  if (kind === 'chords') {
    const set = EAR.chords.levels[level], name = pick(set, r), low = 53 + Math.floor(r() * 12);
    return { play: [QUALITY[name].map((x) => x + low)], answer: name, choices: [...set] };
  }
  const tune = melody({ length: EAR.echo.levels[level], low: 60, high: level ? 72 : 67, key: 'C', leap: level + 1 }, r);
  return { play: tune.map((p) => [p]), answer: tune.join(), choices: [], tune };
}

// -- sight reading ----------------------------------------------------------------------------------------------------
export interface ReadingLevel {
  label: string;
  clefs: ('R' | 'L')[];
  keys: string[];
  span: Record<'R' | 'L', [number, number]>;
  leap: number;
}
export const READING: ReadingLevel[] = [
  { label: 'Five notes, right hand', clefs: ['R'], keys: ['C'], span: { R: [60, 67], L: [48, 55] }, leap: 1 },
  { label: 'Five notes, left hand', clefs: ['L'], keys: ['C'], span: { R: [60, 67], L: [48, 55] }, leap: 1 },
  { label: 'An octave, either hand', clefs: ['R', 'L'], keys: ['C', 'G', 'F'], span: { R: [60, 72], L: [43, 57] }, leap: 2 },
  { label: 'The whole staff', clefs: ['R', 'L'], keys: ['C', 'G', 'F', 'D', 'Bb'], span: { R: [62, 79], L: [41, 59] }, leap: 4 },
  { label: 'Ledger lines and more keys', clefs: ['R', 'L'], keys: ['D', 'Bb', 'A', 'Eb', 'E', 'Ab'], span: { R: [57, 84], L: [36, 62] }, leap: 7 },
];
export function reading(level: number, length: number, r: Rng = Math.random): { hand: 'R' | 'L'; key: string; notes: number[] } {
  const l = READING[level], hand = pick(l.clefs, r), key = pick(l.keys, r);
  return { hand, key, notes: melody({ length, low: l.span[hand][0], high: l.span[hand][1], key, leap: l.leap }, r) };
}
/** Notes of the key that mostly move by step, turn back at the edges and are never the same twice running. */
export function melody(o: { length: number; low: number; high: number; key: string; leap: number }, r: Rng = Math.random): number[] {
  const scale: number[] = [];
  for (let p = o.low; p <= o.high; p++) if (PATTERNS.major.steps.some((s) => pc(PC[o.key] + s) === pc(p))) scale.push(p);
  let i = Math.floor(r() * scale.length), way = r() < 0.5 ? -1 : 1;
  const out = [scale[i]];
  while (out.length < o.length) {
    if (r() < 0.3) way = -way;
    const by = r() < 0.6 ? 1 : 1 + Math.floor(r() * o.leap);
    if (i + way * by < 0 || i + way * by >= scale.length) way = -way;
    i = Math.max(0, Math.min(scale.length - 1, i + way * by));
    if (scale[i] === out[out.length - 1]) i += i ? -1 : 1;
    out.push(scale[i]);
  }
  return out;
}
export const spelled = (pitch: number, key = 'C') => ((s) => s.letter + pretty(s.accidental))(spell(pitch, signature(key), isMinor(key)));
