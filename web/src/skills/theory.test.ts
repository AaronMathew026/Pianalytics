import { describe, expect, it } from 'vitest';
import { chordName, EAR, evenness, exercise, MAJOR_KEYS, melody, MINOR_KEYS, PATTERNS, question, READING, reading, type EarKind, type Pattern } from './theory';

const rng = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

describe('exercises', () => {
  it('writes scales up and down with their fingering', () => {
    const c = exercise('C', 'major', 1, 'R');
    expect(c.map((s) => s.notes[0].pitch)).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60]);
    expect(c.slice(0, 8).map((s) => s.notes[0].finger).join('')).toBe('12312345');
    expect(exercise('C', 'major', 2, 'R').slice(0, 15).map((s) => s.notes[0].finger).join('')).toBe('123123412312345');
    expect(exercise('C', 'major', 2, 'L').slice(0, 15).map((s) => s.notes[0].finger).join('')).toBe('543213214321321');
    expect(exercise('F', 'major', 2, 'R').slice(0, 15).map((s) => s.notes[0].finger).join('')).toBe('123412312341234');
    expect(exercise('A', 'harmonic', 1, 'both')[6].notes.map((n) => n.pitch)).toEqual([56, 68]);
  });
  it('never puts a thumb on a black key in a scale, and stays on the keyboard', () => {
    for (const pattern of Object.keys(PATTERNS) as Pattern[])
      for (const key of PATTERNS[pattern].minor ? MINOR_KEYS : MAJOR_KEYS)
        for (const hand of ['R', 'L'] as const)
          for (const oct of [1, 2])
            for (const s of exercise(key, pattern, oct, hand))
              for (const n of s.notes) {
                expect(n.pitch).toBeGreaterThanOrEqual(33);
                expect(n.pitch).toBeLessThanOrEqual(96);
                if (PATTERNS[pattern].steps.length === 7 && n.finger === 1) expect([1, 3, 6, 8, 10], `${key} ${pattern} ${hand} ${n.pitch}`).not.toContain(n.pitch % 12);
              }
  });
  it('names chords and intervals', () => {
    expect([[60, 64, 67], [57, 60, 64, 67], [64, 67, 72], [60, 63, 66, 69], [60, 67], [60, 72], [60]].map(chordName)).toEqual(['C', 'Am7', 'C/E', 'Cdim7', 'Perfect fifth', 'C', 'C']);
    expect(chordName([60, 61, 62])).toBeNull();
    expect(chordName([])).toBeNull();
  });
  it('asks questions whose answer is among the choices', () => {
    const r = rng(7);
    for (const kind of Object.keys(EAR) as EarKind[])
      for (let level = 0; level < 3; level++)
        for (let i = 0; i < 30; i++) {
          const q = question(kind, level, r);
          if (kind === 'echo') expect(q.tune).toHaveLength(EAR.echo.levels[level]);
          else expect(q.choices).toContain(q.answer);
          expect(q.play.flat().every((p) => p >= 48 && p <= 84)).toBe(true);
        }
  });
  it('writes lines to read inside their range, without repeats', () => {
    const r = rng(3);
    READING.forEach((l, level) => {
      for (let i = 0; i < 40; i++) {
        const x = reading(level, 8, r), [lo, hi] = l.span[x.hand];
        expect(x.notes).toHaveLength(8);
        expect(x.notes.every((p, k) => p >= lo && p <= hi && p !== x.notes[k - 1])).toBe(true);
      }
    });
    expect(melody({ length: 5, low: 60, high: 67, key: 'C', leap: 1 }, r).every((p) => [60, 62, 64, 65, 67].includes(p))).toBe(true);
  });
  it('measures evenness', () => {
    expect(evenness([0, 500, 1000, 1500, 2000, 2500])).toEqual({ bpm: 120, spread: 0 });
    expect(evenness([0, 1])).toBeNull();
  });
});
