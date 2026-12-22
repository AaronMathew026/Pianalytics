import { describe, expect, it } from 'vitest';
import { phrase, readyFor, TIMED, TimedJudge } from './timed';

const rng = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

describe('reading in time', () => {
  it('fills every bar exactly, inside the span of the level', () => {
    TIMED.forEach((l, level) => {
      for (let s = 1; s < 40; s++) {
        const p = phrase(level, 60, rng(s));
        expect(p.score.bars.length).toBe(l.bars);
        for (const hand of ['R', 'L'] as const) {
          const own = p.score.notes.filter((n) => n.hand === hand);
          if (!own.length) continue;
          expect(own.every((n) => n.pitch >= l.span[hand][0] && n.pitch <= l.span[hand][1])).toBe(true);
          own.forEach((n, i) => i && expect(n.start - own[i - 1].end).toBeCloseTo(0.02, 5));
          expect(own[own.length - 1].end).toBeCloseTo(p.score.duration - 0.02, 5);
        }
        expect(p.hand === 'both').toBe(!!l.together);
      }
    });
  });

  it('marks what is on time, early, late, missed and wrong', () => {
    const p = phrase(0, 60, rng(7)), j = new TimedJudge(p), [a, b] = p.score.notes;
    expect(j.noteOn(a.pitch, a.start + 0.05)).toBe('good');
    expect(j.noteOn(a.pitch + 1, a.start + 0.1)).toBe('wrong');
    expect(j.noteOn(b.pitch, b.start - 0.3)).toBe('early');
    j.tick(p.score.duration + 1);
    expect(j.count()).toMatchObject({ right: 2, onTime: 1, early: 1, wrong: 1, missed: p.score.notes.length - 2 });
  });
});

it('sends nobody to the next level for finding the notes by trying keys', () => {
  expect(readyFor({ right: 20, onTime: 18, wrong: 1, total: 20 })).toBe(true);
  expect(readyFor({ right: 20, onTime: 18, wrong: 9, total: 20 })).toBe(false);
  expect(readyFor({ right: 0, onTime: 0, wrong: 0, total: 0 })).toBe(false);
});
