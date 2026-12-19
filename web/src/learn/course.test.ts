import { describe, expect, it } from 'vitest';
import type { LessonState, ScoreJson, SectionProgress } from '../api';
import { continueSection, handsInFor, modeFor, offeredMode, sectionMode, sectionRung } from './course';
import { DEFAULT_PREFS } from './steps';

const sec = (id: string, status: SectionProgress['status'], extra: Partial<SectionProgress> = {}): SectionProgress => ({
  id, first_bar: 1, last_bar: 4, title: '', difficulty: 1, status, rung: 50, clean_days: [], mastered_on: null, next_review: null, lapses: 0, ...extra,
});

describe('course rules', () => {
  it('continues a due review first, then the lesson left part-way, then the first unfinished open section', () => {
    const sections = [sec('s1', 'learning', { rung: 70 }), sec('s2', 'learning'), sec('s3', 'locked')];
    const lesson: LessonState = { last_mode: null, sections: { s1: { mode: null, done: ['intro', 'done'], at: 'done', updated_at: '2026-12-18T10:00' } } };
    expect(continueSection(sections, lesson)?.id).toBe('s2'); // s1's lesson is finished
    lesson.sections.s2 = { mode: null, done: ['intro'], at: 'time:5-6', updated_at: '2026-12-18T11:00' };
    lesson.sections.s1 = { mode: null, done: ['intro'], at: 'time:1-2', updated_at: '2026-12-18T09:00' };
    expect(continueSection(sections, lesson)?.id).toBe('s2'); // the most recent part-way lesson
    const withReview = [sec('s1', 'mastered', { next_review: '2000-01-01' }), ...sections.slice(1)];
    expect(continueSection(withReview, lesson)?.id).toBe('s1');
    expect(continueSection([sec('s1', 'learning')], null)?.id).toBe('s1');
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
