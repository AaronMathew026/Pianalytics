// The steps of one section's lesson, built from the course (guide) and how the person chose to learn.
// Pure: no DOM, no fetches.
//
//   guided   intro → for each mini-section: note by note (right, left, both if hands separately), then in
//            time → the whole section in time at its tempo rung → done
//   chunks   intro → each mini-section in time → the whole section → done
//   section  intro → the whole section in time → done
//   notes    intro → each mini-section note by note → the whole section note by note → done
//
// Step ids name what a step plays (bars, hands, mode), not its position, so progress survives a change of
// path or mini-section size wherever the same step still exists. The server checks the same pattern.
import type { GuideSection, LessonPath, LessonPrefs } from '../api';

export type Hands = 'both' | 'L' | 'R';
export type StepKind = 'intro' | 'notes' | 'time' | 'done';

export interface Step {
  id: string;
  kind: StepKind;
  firstBar: number;
  lastBar: number;
  hands: Hands;
  tempo: number; // percent of the written tempo
  whole: boolean; // the whole section, rather than one mini-section
  chunk: { index: number; count: number } | null;
  tip: string | null;
}

export interface Chunk {
  first: number;
  last: number;
  tip: string | null;
}

export const DEFAULT_PREFS: LessonPrefs = { path: 'guided', chunk_bars: 0, hands: 'separate', tempo: 50 };

export const PATHS: { value: LessonPath; label: string; detail: string }[] = [
  { value: 'guided', label: 'Guided', detail: 'Note by note, then each mini-section in time, then the whole section.' },
  { value: 'chunks', label: 'Mini-sections', detail: 'Skip note by note: each mini-section in time, then the whole section.' },
  { value: 'section', label: 'Whole section', detail: 'Straight to the whole section, climbing the tempo ladder.' },
  { value: 'notes', label: 'Notes only', detail: 'Note by note through every mini-section, then the whole section. No timing.' },
];

/** The mini-sections to learn: the course's own (size 0), or fixed-size blocks of 1, 2 or 4 bars. */
export function chunksOf(section: GuideSection, size: LessonPrefs['chunk_bars']): Chunk[] {
  const own = section.chunks ?? [];
  if (size === 0 && own.length) return own.map((c) => ({ first: c.first_bar, last: c.last_bar, tip: c.tip }));
  const n = size || 2;
  const out: Chunk[] = [];
  for (let a = section.first_bar; a <= section.last_bar; a += n) {
    const b = Math.min(section.last_bar, a + n - 1);
    // carry over the course's tip for the mini-section this block starts in, when there is one
    const tip = own.find((c) => c.first_bar <= a && a <= c.last_bar)?.tip ?? null;
    out.push({ first: a, last: b, tip });
  }
  return out;
}

export const notesId = (a: number, b: number, h: Hands) => `notes:${a}-${b}:${h}`;
export const timeId = (a: number, b: number) => `time:${a}-${b}`;

/** Which hands have notes in bars a..b (a chunk of rests in one hand skips that hand's step). */
export type HandsIn = (first: number, last: number) => { L: boolean; R: boolean };

export function buildSteps(section: GuideSection, prefs: LessonPrefs, rung: number, handsIn: HandsIn): Step[] {
  const chunks = chunksOf(section, prefs.chunk_bars);
  const steps: Step[] = [];
  const seen = new Set<string>();
  const add = (s: Step) => {
    if (!seen.has(s.id)) {
      seen.add(s.id);
      steps.push(s);
    }
  };
  const base = { firstBar: section.first_bar, lastBar: section.last_bar, hands: 'both' as Hands, tempo: rung, whole: true, chunk: null, tip: null };
  add({ ...base, id: 'intro', kind: 'intro' });

  const noteSteps = (first: number, last: number, whole: boolean, chunk: Step['chunk'], tip: string | null) => {
    const has = handsIn(first, last);
    const both = has.L && has.R;
    const variants: Hands[] = prefs.hands === 'separate' && both ? ['R', 'L', 'both'] : has.L || has.R ? [both ? 'both' : has.R ? 'R' : 'L'] : [];
    for (const h of variants) add({ id: notesId(first, last, h), kind: 'notes', firstBar: first, lastBar: last, hands: h, tempo: prefs.tempo, whole, chunk, tip });
  };

  const withNotes = prefs.path === 'guided' || prefs.path === 'notes';
  const withTime = prefs.path === 'guided' || prefs.path === 'chunks';
  if (prefs.path !== 'section') {
    chunks.forEach((c, index) => {
      const has = handsIn(c.first, c.last);
      if (!has.L && !has.R) return; // rests only: nothing to learn here
      const chunk = { index, count: chunks.length };
      if (withNotes) noteSteps(c.first, c.last, false, chunk, c.tip);
      if (withTime && !(c.first === section.first_bar && c.last === section.last_bar))
        add({ id: timeId(c.first, c.last), kind: 'time', firstBar: c.first, lastBar: c.last, hands: 'both', tempo: prefs.tempo, whole: false, chunk, tip: c.tip });
    });
  }
  if (prefs.path === 'notes') noteSteps(section.first_bar, section.last_bar, true, null, null);
  else add({ ...base, id: timeId(section.first_bar, section.last_bar), kind: 'time' });
  add({ ...base, id: 'done', kind: 'done' });
  return steps;
}

const HAND_WORD: Record<Hands, string> = { both: 'both hands', R: 'right hand', L: 'left hand' };
export const handsWord = (h: Hands) => HAND_WORD[h];
export const barsWord = (a: number, b: number) => (a === b ? `Bar ${a}` : `Bars ${a}–${b}`);

/** Short label for the step list: "Bars 9–10, note by note, right hand". */
export function stepLabel(s: Step): string {
  if (s.kind === 'intro') return 'Introduction';
  if (s.kind === 'done') return 'Section complete';
  const where = s.whole ? `Whole section` : barsWord(s.firstBar, s.lastBar);
  if (s.kind === 'notes') return `${where}, note by note${s.hands === 'both' ? '' : `, ${HAND_WORD[s.hands]}`}`;
  return `${where}, in time at ${s.tempo}%`;
}

/** Where to pick a lesson up: the saved step if it still exists, else the first step not yet done. */
export function resumeIndex(steps: Step[], done: string[], at: string | null): number {
  if (at) {
    const i = steps.findIndex((s) => s.id === at);
    if (i >= 0 && steps[i].kind !== 'done') return i;
  }
  const i = steps.findIndex((s) => s.kind !== 'done' && !done.includes(s.id));
  return i >= 0 ? i : 0;
}

/** Steps done, out of the steps that count (the intro and the closing summary do not). */
export function lessonProgress(steps: Step[], done: string[]): { done: number; total: number; finished: boolean } {
  const work = steps.filter((s) => s.kind === 'notes' || s.kind === 'time');
  const d = work.filter((s) => done.includes(s.id)).length;
  return { done: d, total: work.length, finished: done.includes('done') || (work.length > 0 && d === work.length) };
}

/** A section's summary without the bar numbers it often opens with: they are in the title beside it. */
export const summaryText = (summary: string) => {
  const s = summary.replace(/^Bars? \d+(?:\s*[-–]\s*\d+)?\s*[:,]\s*/i, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
