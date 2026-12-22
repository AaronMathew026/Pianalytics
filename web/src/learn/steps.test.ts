import { describe, expect, it } from 'vitest';
import type { GuideSection, LessonPrefs } from '../api';
import { buildSteps, chunksOf, DEFAULT_PREFS, lessonProgress, resumeIndex, stepLabel, type HandsIn } from './steps';

const section = {
  id: 's2', first_bar: 9, last_bar: 16, summary: 'runs', difficulty: 3, problems: [], fingering: [], tempo_ladder: [], drills: [],
  chunks: [
    { first_bar: 9, last_bar: 10, tip: 'thumb under' },
    { first_bar: 11, last_bar: 11, tip: 'the leap' },
    { first_bar: 12, last_bar: 16, tip: 'cadence' },
  ],
} as unknown as GuideSection;
const bothHands = () => ({ L: true, R: true });
const ids = (prefs: Partial<LessonPrefs>, handsIn: HandsIn = bothHands, rung = 70) => buildSteps(section, { ...TOGETHER, ...prefs }, rung, handsIn).map((s) => s.id);

const TOGETHER: LessonPrefs = { ...DEFAULT_PREFS, hands: 'together' };

describe('lesson steps', () => {
  it('guided: each mini-section note by note then in time, then the whole section at its rung', () => {
    expect(ids({})).toEqual(['intro', 'notes:9-10:both', 'time:9-10', 'notes:11-11:both', 'time:11-11', 'notes:12-16:both', 'time:12-16', 'time:9-16', 'done']);
    const steps = buildSteps(section, TOGETHER, 70, bothHands);
    expect(steps.find((s) => s.id === 'time:9-10')!.tempo).toBe(50); // the chosen mini-section tempo
    expect(steps.find((s) => s.id === 'time:9-16')!.tempo).toBe(70); // the section's rung
    expect(steps[1].tip).toBe('thumb under');
    expect(stepLabel(steps[1])).toBe('Bars 9–10, note by note');
    expect(stepLabel(steps[7])).toBe('Whole section, in time at 70%');
  });

  it('starts with each hand on its own unless asked otherwise', () => {
    expect(DEFAULT_PREFS.hands).toBe('separate');
  });

  it('hands separately: right, left, then both, note by note', () => {
    expect(ids({ hands: 'separate', chunk_bars: 4 })).toEqual([
      'intro', 'notes:9-12:R', 'notes:9-12:L', 'notes:9-12:both', 'time:9-12', 'notes:13-16:R', 'notes:13-16:L', 'notes:13-16:both', 'time:13-16', 'time:9-16', 'done',
    ]);
  });

  it('skips hands and mini-sections with nothing to play', () => {
    const handsIn = (a: number) => (a === 11 ? { L: false, R: false } : a === 12 ? { L: false, R: true } : { L: true, R: true });
    expect(ids({ hands: 'separate' }, handsIn)).toEqual(['intro', 'notes:9-10:R', 'notes:9-10:L', 'notes:9-10:both', 'time:9-10', 'notes:12-16:R', 'time:12-16', 'time:9-16', 'done']);
  });

  it('the other paths', () => {
    expect(ids({ path: 'chunks' })).toEqual(['intro', 'time:9-10', 'time:11-11', 'time:12-16', 'time:9-16', 'done']);
    expect(ids({ path: 'section' })).toEqual(['intro', 'time:9-16', 'done']);
    expect(ids({ path: 'notes' })).toEqual(['intro', 'notes:9-10:both', 'notes:11-11:both', 'notes:12-16:both', 'notes:9-16:both', 'done']);
  });

  it('fixed-size mini-sections keep the course tips where they start', () => {
    expect(chunksOf(section, 2)).toEqual([
      { first: 9, last: 10, tip: 'thumb under' }, { first: 11, last: 12, tip: 'the leap' }, { first: 13, last: 14, tip: 'cadence' }, { first: 15, last: 16, tip: 'cadence' },
    ]);
    const noChunks = { ...section, chunks: [] } as GuideSection;
    expect(chunksOf(noChunks, 0).map((c) => [c.first, c.last])).toEqual([[9, 10], [11, 12], [13, 14], [15, 16]]);
  });

  it('a one-chunk section does not repeat the whole-section run', () => {
    const one = { ...section, chunks: [{ first_bar: 9, last_bar: 16, tip: 'x' }] } as unknown as GuideSection;
    expect(buildSteps(one, TOGETHER, 50, bothHands).map((s) => s.id)).toEqual(['intro', 'notes:9-16:both', 'time:9-16', 'done']);
  });

  it('resumes at the saved step, else the first not done; counts only the work', () => {
    const steps = buildSteps(section, TOGETHER, 50, bothHands);
    expect(resumeIndex(steps, [], null)).toBe(0);
    expect(resumeIndex(steps, ['intro', 'notes:9-10:both'], null)).toBe(2);
    expect(resumeIndex(steps, ['intro'], 'time:11-11')).toBe(4);
    expect(resumeIndex(steps, ['intro'], 'notes:1-2:L')).toBe(1); // a step from another path: fall back
    expect(lessonProgress(steps, ['intro', 'notes:9-10:both', 'time:9-10'])).toEqual({ done: 2, total: 7, finished: false });
    expect(lessonProgress(steps, ['done']).finished).toBe(true);
  });
});
