import { describe, expect, it } from 'vitest';
import { engrave, FREE, isMinor, signature, spell, type SheetBar, type SheetNote } from './notation';

const bars = (n: number, num = 4, den = 4, len = 2): SheetBar[] => Array.from({ length: n }, (_, i) => ({ number: i + 1, start: i * len, end: (i + 1) * len, numerator: num, denominator: den }));
const seq = (starts: number[], ends: number[], hand: 'L' | 'R' = 'R'): SheetNote[] => starts.map((s, i) => ({ id: i, pitch: 60 + i, start: s, end: ends[i], hand, bar: Math.floor(s / 2) + 1 }));
const shape = (n: SheetNote[], b = bars(1)) => engrave(n, b).measures[0].hands.R.map((s) => `${s.pitches.length ? '' : 'r'}${s.ticks}${s.tuplet ? `t${s.tuplet}` : ''}${s.tied ? '~' : ''}`).join(' ');

describe('notation', () => {
  it('writes plain values, a little detached as they are played', () => {
    expect(shape(seq([0, 0.5, 1, 1.5], [0.47, 0.97, 1.47, 1.97]))).toBe('24 24 24 24');
    expect(shape(seq([0, 1], [0.95, 1.95]))).toBe('48 48');
    expect(shape(seq([0, 0.5], [0.45, 1.95], 'R'), bars(1, 3, 4, 1.5))).toBe('24 48');
    expect(shape(seq([0, 0.75, 1], [0.7, 0.97, 1.95]))).toBe('36 12 48');
  });
  it('leaves rests where nothing sounds, and none in a hand that is silent', () => {
    expect(shape(seq([0.5], [0.95]))).toBe('r24 24 r48');
    expect(engrave([], bars(1)).measures[0].hands.R).toEqual([]);
  });
  it('sees triplets, and ties over a beat they start in', () => {
    const t = 0.5 / 3;
    expect(shape(seq([0, t, 2 * t, 0.5, 1], [t, 2 * t, 0.5, 1, 2]))).toBe('8t3 8t3 8t3 24 48');
    expect(shape(seq([0, 0.375], [0.37, 2]))).toBe('18 6~ 72');
  });
  it('fills every bar exactly', () => {
    for (let k = 0; k < 200; k++) {
      let t = 0;
      const s: number[] = [];
      while (t < 2) {
        s.push(t);
        t += [0.125, 0.25, 0.375, 0.5, 1, 0.5 / 3][(k * 7 + s.length * 5) % 6];
      }
      const n = engrave(seq(s, s.map((_, i) => (s[i + 1] ?? 2) - (k % 3 ? 0.02 : 0.2))), bars(1)).measures[0].hands.R;
      expect(n.reduce((sum, x) => sum + x.ticks, 0)).toBe(96);
      expect(n.every((x) => x.ticks > 0)).toBe(true);
    }
  });
  it('knows when music was played freely', () => {
    const strict = Array.from({ length: 16 }, (_, i) => i * 0.25);
    expect(engrave(seq(strict, strict.map((s) => s + 0.2)), bars(2)).fit).toBeLessThan(0.01);
    const free = Array.from({ length: 24 }, (_, i) => (i * 0.1618 * 1.03 + 0.031 * ((i * 7) % 5)) % 4).sort((a, b) => a - b);
    expect(engrave(seq(free, free.map((s) => s + 0.1)), bars(2)).fit).toBeGreaterThan(FREE / 3);
  });
  it('spells notes for the key', () => {
    const name = (p: number, key: string) => ((s) => s.letter + s.accidental + s.octave)(spell(p, signature(key), isMinor(key)));
    expect([name(68, 'Am'), name(63, 'A minor'), name(63, 'C major'), name(63, 'Bb'), name(66, 'G'), name(70, 'Dm'), name(61, 'Dm'), name(59, 'Cb')]).toEqual(['G#4', 'D#4', 'Eb4', 'Eb4', 'F#4', 'Bb4', 'C#4', 'Cb4']);
    expect([signature('F#m'), signature('Eb'), signature('C'), signature('Cm'), signature('A minor'), signature('F# minor'), signature('Bb major')]).toEqual([3, -3, 0, -3, 0, 3, -2]);
  });
});
