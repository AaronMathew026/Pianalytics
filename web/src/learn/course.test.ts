import { describe, expect, it } from 'vitest';
import type { LessonState, ScoreJson, SectionProgress } from '../api';
import { handsInFor, modeFor, nextOf, offeredMode, sectionMode, sectionRung } from './course';
import { DEFAULT_PREFS } from './steps';

const sec = (id: string, status: SectionProgress['status'], extra: Partial<SectionProgress> = {}): SectionProgress => ({
  id, first_bar: 1, last_bar: 4, title: '', difficulty: 1, status, rung: 50, clean_days: [], mastered_on: null, next_review: null, lapses: 0, ...extra,
});

describe('course rules', () => {
  it('continues where the server says, on every screen', () => {
    const sections = [sec('s1', 'learning'), sec('s2', 'learning')];
    expect(nextOf({ sections, next_section: 's2' })?.id).toBe('s2');
    expect(nextOf({ sections: [], next_section: null })).toBeUndefined();
  });

  it('knows which hands play in a range of bars, and the tempo a section runs at', () => {
    const score = { notes: [{ bar: 1, hand: 'R' }, { bar: 2, hand: 'L' }, { bar: 4, hand: 'R' }] } as unknown as ScoreJson;
    const h = handsInFor(score);
    expect(h(1, 1)).toEqual({ L: false, R: true });
    expect(h(1, 2)).toEqual({ L: true, R: true });
    expect(h(3, 3)).toEqual({ L: false, R: false });
    expect(sectionRung(sec('s1', 'learning', { rung: 70 }))).toBe(70);
    expect(sectionRung(sec('s1', 'mastered', { rung: 100 }))).toBe(100);
    expect(sectionRung(undefined)).toBe(50);
  });

  it('teaches each section in its own mode, offering the last one chosen for a new section', () => {
    const notes = { path: 'notes', chunk_bars: 1, hands: 'separate', tempo: 50 } as const;
    const lesson: LessonState = { last_mode: null, sections: {} };
    expect(sectionMode(lesson, 's1')).toBeNull();
    expect(modeFor(lesson, 's1')).toEqual(DEFAULT_PREFS);
    lesson.sections.s2 = { mode: notes, done: [], at: null, updated_at: null };
    lesson.last_mode = notes;
    expect(sectionMode(lesson, 's2')).toEqual(notes);
    expect(sectionMode(lesson, 's1')).toBeNull(); // not chosen yet: asked when the section is opened
    expect(offeredMode(lesson)).toEqual(notes);
    expect(modeFor(lesson, 's3')).toEqual(notes);
    expect(modeFor(null, 's1')).toEqual(DEFAULT_PREFS);
  });
});
