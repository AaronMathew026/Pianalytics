// Everything a course page or a lesson needs about one piece, loaded together, plus the rules both share.
import { api, type GuideJson, type GuideSection, type LessonPrefs, type LessonState, type LibraryEntry, type ScoreJson, type SectionProgress, type SettingsPayload, type TakeSummaryRow } from '../api';
import { buildSteps, DEFAULT_PREFS, lessonProgress, type HandsIn, type Step } from './steps';

export interface Course {
  entry: LibraryEntry;
  score: ScoreJson;
  guide: GuideJson;
  lesson: LessonState;
  settings: SettingsPayload;
  takes: TakeSummaryRow[];
}

export async function loadCourse(pieceId: string): Promise<Course> {
  const [piece, progress, score, guide, lesson, settings, takes] = await Promise.all([
    api.piece(pieceId),
    api.progress(pieceId),
    api.score(pieceId),
    api.guide(pieceId),
    api.lesson(pieceId),
    api.settings(),
    api.takes(pieceId),
  ]);
  return { entry: { piece: piece.piece, ...progress }, score, guide: guide.guide, lesson, settings, takes: takes.takes };
}

/** Which hands have notes in a range of bars, from a per-bar table built once per score. */
export function handsInFor(score: ScoreJson): HandsIn {
  const per = new Map<number, { L: boolean; R: boolean }>();
  for (const n of score.notes) {
    const b = per.get(n.bar) ?? { L: false, R: false };
    b[n.hand] = true;
    per.set(n.bar, b);
  }
  return (first, last) => {
    const out = { L: false, R: false };
    for (let b = first; b <= last; b++) {
      const h = per.get(b);
      if (h) {
        out.L ||= h.L;
        out.R ||= h.R;
      }
    }
    return out;
  };
}

/** The tempo the whole section is played at: its rung, or full tempo once mastered. */
export const sectionRung = (p: SectionProgress | undefined) => (p && (p.status === 'mastered' || p.status === 'retained') ? 100 : (p?.rung ?? 50));

export function sectionSteps(section: GuideSection, progress: SectionProgress | undefined, prefs: LessonPrefs | null, handsIn: HandsIn): Step[] {
  return buildSteps(section, prefs ?? DEFAULT_PREFS, sectionRung(progress), handsIn);
}

/** A section's own teaching mode, or null until it has been chosen (inside Learn). */
export const sectionMode = (lesson: LessonState | null, sectionId: string): LessonPrefs | null => lesson?.sections[sectionId]?.mode ?? null;

/** The mode offered first for a section that has none yet: the one chosen most recently, else Guided. */
export const offeredMode = (lesson: LessonState | null): LessonPrefs => lesson?.last_mode ?? DEFAULT_PREFS;

/** The mode a section is taught in: its own, else the one that would be offered. */
export const modeFor = (lesson: LessonState | null, sectionId: string): LessonPrefs => sectionMode(lesson, sectionId) ?? offeredMode(lesson);

const todayIso = () => new Date().toISOString().slice(0, 10);
export const reviewDue = (p: SectionProgress, today = todayIso()) => p.status === 'mastered' && !!p.next_review && p.next_review <= today;

/**
 * The section to carry on with: a review that is due; else the lesson left part-way most recently; else the
 * first open section whose lesson is not finished; else the first section being learnt; else the first.
 */
export function continueSection(sections: SectionProgress[], lesson: LessonState | null, stepsOf?: (id: string) => Step[]): SectionProgress | undefined {
  const due = sections.find((s) => reviewDue(s));
  if (due) return due;
  const finished = (id: string) => {
    const l = lesson?.sections[id];
    if (!l) return false;
    return stepsOf ? lessonProgress(stepsOf(id), l.done).finished : l.done.includes('done');
  };
  const started = sections
    .filter((s) => lesson?.sections[s.id]?.updated_at && !finished(s.id) && s.status !== 'retained')
    .sort((a, b) => (lesson!.sections[b.id].updated_at! > lesson!.sections[a.id].updated_at! ? 1 : -1));
  if (started[0]) return started[0];
  return sections.find((s) => s.status === 'learning' && !finished(s.id)) ?? sections.find((s) => s.status === 'learning') ?? sections[0];
}
