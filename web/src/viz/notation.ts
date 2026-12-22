// From notes in seconds to notes on paper: which line, which value, which rests and ties. Pure, no drawing.
// A MIDI file says when keys go down, not how the music was written, so each beat is read on the grid that fits it
// best, and `fit` says how well that went: played freely, a piece has no honest notation and none is shown.

export const Q = 24; // ticks in a quarter note
const GRIDS = [
  { ticks: 6, tuplet: 0, cost: 0 }, // sixteenths
  { ticks: 8, tuplet: 3, cost: 0.012 }, // triplet eighths
  { ticks: 3, tuplet: 0, cost: 0.022 }, // thirty-seconds
  { ticks: 4, tuplet: 6, cost: 0.03 }, // triplet sixteenths
];

export interface SheetNote {
  id: number;
  pitch: number;
  start: number;
  end: number;
  hand: 'L' | 'R';
  bar: number;
}
export interface SheetBar {
  number: number;
  start: number;
  end: number;
  numerator: number;
  denominator: number;
}
/** One written symbol: a chord, or a rest when it has no pitches. */
export interface Sym {
  at: number; // ticks from the bar's start
  ticks: number;
  pitches: number[];
  ids: number[];
  tied: boolean; // into the next symbol
  tuplet: number; // 0, 3 (triplet eighths) or 6
  /** which beat it is in, for grouping tuplets */
  beat: number;
}
export interface SheetMeasure {
  number: number;
  length: number;
  beat: number; // ticks in a beat, for beams
  numerator: number;
  denominator: number;
  hands: { R: Sym[]; L: Sym[] };
}

const VALUES = [96, 72, 48, 36, 24, 18, 12, 9, 6, 3];
export const VALUE_NAME: Record<number, [string, number]> = {
  96: ['w', 0], 72: ['h', 1], 48: ['h', 0], 36: ['q', 1], 24: ['q', 0], 18: ['8', 1], 12: ['8', 0], 9: ['16', 1], 6: ['16', 0], 3: ['32', 0],
};
const TUPLET_NAME: Record<number, [string, number]> = { 16: ['q', 0], 8: ['8', 0], 4: ['16', 0], 12: ['8', 1] };
export const valueName = (s: Sym): [string, number] => (s.tuplet ? TUPLET_NAME[s.ticks] : VALUE_NAME[s.ticks]) ?? ['q', 0];

/** The pieces a stretch is written as: whole beats together where it starts on one, otherwise up to the next beat. */
function split(from: number, to: number, beat: number, tupletAt: (tick: number) => number): { at: number; ticks: number; tuplet: number }[] {
  const out = [];
  let t = from;
  while (t < to) {
    const start = Math.floor(t / beat) * beat, tup = tupletAt(t);
    let end = to;
    if (tup) end = Math.min(to, start + beat);
    else for (let b = start + beat; b < to; b += beat) if (tupletAt(b)) { end = b; break; }
    if (tup) {
      const left = end - t;
      const ticks = [16, 12, 8, 4].find((v) => v <= left && (tup === 6 || v % 8 === 0)) ?? left;
      out.push({ at: t, ticks, tuplet: tup });
      t += ticks;
      continue;
    }
    const off = t - start;
    if (off) end = Math.min(end, off * 2 === beat && t + beat <= to ? t + beat : start + beat); // eighth, quarter, eighth stays readable
    // on a beat: any value that is whole beats or a beat and a half; a whole note only at the start of the bar
    const v = VALUES.find((v) => v <= end - t && (off || v <= beat || (beat === 36 ? v % 36 === 0 : v < 96 || t === 0))) ?? end - t;
    out.push({ at: t, ticks: v, tuplet: 0 });
    t += v;
  }
  return out;
}

export function engrave(notes: SheetNote[], bars: SheetBar[]): { measures: SheetMeasure[]; fit: number } {
  const perBar = new Map<number, SheetNote[]>();
  for (const n of notes) perBar.set(n.bar, [...(perBar.get(n.bar) ?? []), n]);
  let error = 0, counted = 0;
  const measures = bars.map((bar): SheetMeasure => {
    const length = Math.round((bar.numerator * 4 * Q) / bar.denominator);
    const compound = bar.denominator === 8 && bar.numerator % 3 === 0;
    const beat = compound ? 36 : (4 * Q) / bar.denominator;
    const tick = (s: number) => ((s - bar.start) / (bar.end - bar.start)) * length;
    const here = perBar.get(bar.number) ?? [];
    const hands = { R: [] as Sym[], L: [] as Sym[] };
    for (const hand of ['R', 'L'] as const) {
      const mine = here.filter((n) => n.hand === hand).sort((a, b) => a.start - b.start);
      // the grid of each beat
      const grid = Array.from({ length: Math.ceil(length / beat) }, (_, b) => {
        const inside = mine.map((n) => tick(n.start)).filter((t) => t >= b * beat - 1.5 && t < (b + 1) * beat - 1.5);
        const choices = compound || beat !== Q ? GRIDS.filter((g) => !g.tuplet) : GRIDS;
        const costs = choices.map((g) => inside.reduce((sum, t) => sum + Math.abs(t - Math.round(t / g.ticks) * g.ticks) / Q, 0) / Math.max(1, inside.length) + g.cost);
        const best = costs.indexOf(Math.min(...costs));
        if (inside.length) {
          error += (costs[best] - choices[best].cost) * inside.length;
          counted += inside.length;
        }
        return choices[inside.length ? best : 0];
      });
      const snap = (t: number) => {
        const g = grid[Math.max(0, Math.min(grid.length - 1, Math.floor((t + 1.5) / beat)))].ticks;
        return Math.max(0, Math.min(length, Math.round(t / g) * g));
      };
      const chords = new Map<number, SheetNote[]>();
      for (const n of mine) {
        const at = Math.min(snap(tick(n.start)), length - 3);
        chords.set(at, [...(chords.get(at) ?? []), n]);
      }
      const at = [...chords.keys()].sort((a, b) => a - b);
      const tupletAt = (t: number) => {
        const b = Math.floor(t / beat), g = grid[b];
        // a "triplet" with nothing off the beat is a plain beat
        return g?.tuplet && at.some((x) => x > b * beat && x < (b + 1) * beat) ? g.tuplet : 0;
      };
      const put = (from: number, to: number, chord: SheetNote[]) => {
        const parts = split(from, to, beat, tupletAt);
        parts.forEach((p, i) =>
          hands[hand].push({
            ...p,
            pitches: [...new Set(chord.map((n) => n.pitch))].sort((a, b) => a - b),
            ids: chord.map((n) => n.id),
            tied: chord.length > 0 && i < parts.length - 1,
            beat: Math.floor(p.at / beat),
          }),
        );
      };
      let t = 0;
      at.forEach((a, i) => {
        if (a > t) put(t, a, []);
        const next = at[i + 1] ?? length, chord = chords.get(a)!;
        const held = Math.max(...chord.map((n) => tick(n.end))) - a;
        const gap = next - a;
        // a key let go a little early is still the full value; a clear gap is a rest
        let end = held > gap * 0.55 || gap <= 6 ? next : Math.min(next, Math.max(a + 3, snap(a + held)));
        if (tupletAt(end - 0.01) && end < next) end = next;
        put(a, end, chord);
        t = end;
      });
      if (at.length && t < length) put(t, length, []);
    }
    return { number: bar.number, length, beat, numerator: bar.numerator, denominator: bar.denominator, hands };
  });
  return { measures, fit: counted ? error / counted : 0 };
}
/** Above this (in quarter notes, on average) the notes do not sit on any grid. */
export const FREE = 0.055;

// -- spelling -------------------------------------------------------------------------------------------------------
const MAJOR = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 } as Record<string, number>;
/** Sharps (+) or flats (-) in the signature of "D major", "F# minor", "Bbm". */
export function signature(key: string): number {
  const m = /^([A-G](?:#|b)?)(m(?!aj)| min)?/.exec(key.replace('♯', '#').replace('♭', 'b'));
  if (!m) return 0;
  const f = MAJOR[m[1]] ?? { 'G#': 8, 'D#': 9, 'A#': 10 }[m[1]] ?? 0;
  return m[2] ? f - 3 : f;
}
export const isMinor = (key: string) => /^[A-G][#b♯♭]?( min|m(?!aj))/.test(key);
export const signatureName = (fifths: number) => Object.keys(MAJOR).find((k) => MAJOR[k] === fifths) ?? 'C';

const LETTERS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const NATURAL: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** The note's name in a key: from the stretch of the circle of fifths around it, so A minor has G♯ and
    D♯, and B♭ major A♭. */
export function spell(pitch: number, fifths: number, minor = false): { letter: string; accidental: string; octave: number } {
  for (let f = fifths - (minor ? 2 : 3); f <= fifths + 9; f++) {
    const i = (((f + 1) % 7) + 7) % 7, acc = Math.floor((f + 1) / 7);
    const letter = LETTERS[i];
    if ((((NATURAL[letter] + acc - pitch) % 12) + 12) % 12 === 0)
      return { letter, accidental: acc === 0 ? '' : acc > 0 ? '#'.repeat(acc) : 'b'.repeat(-acc), octave: Math.floor((pitch - acc) / 12) - 1 };
  }
  return { letter: 'C', accidental: '', octave: 4 };
}
