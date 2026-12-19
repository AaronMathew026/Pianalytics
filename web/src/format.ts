import type { Generation, SectionProgress } from './api';

export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-GB');

export function fmtDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtPercent(x: number | null | undefined, digits = 0): string {
  return x == null ? '–' : `${(x * 100).toFixed(digits)}%`;
}

/** "today", "yesterday", "3 days ago", or the date for anything older than a week. */
export function fmtRelativeDay(iso: string | null, today: Date = new Date()): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  const start = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function weekdayInitial(isoDay: string): string {
  return new Date(`${isoDay}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'narrow' });
}

/** One line on where a course came from and what the background generation is doing. */
export function generationLabel(g: Generation): { text: string; tone: 'brass' | 'sage' | 'coral' | 'plain'; busy: boolean } {
  const what = g.generator === 'model' ? 'Full AI course' : 'Quick guide';
  if (g.status === 'pending' || g.status === 'running') {
    const doing = g.status === 'pending' ? 'Full AI course queued' : g.step === 'plan' ? 'Planning the course (1 of 2)' : 'Writing the course (2 of 2)';
    return { text: `${doing} · ${what.toLowerCase()} in use`, tone: 'brass', busy: true };
  }
  if (g.status === 'failed') return { text: `Full AI course failed · ${what.toLowerCase()} in use`, tone: 'coral', busy: false };
  return { text: g.generator === 'model' ? `Full AI course · ${g.model ?? 'Claude'}` : 'Quick guide', tone: g.generator === 'model' ? 'sage' : 'plain', busy: false };
}

/** The section a learner should open next: the first one being learnt, else the first due review, else s1. */
export function nextSection(sections: SectionProgress[], today = new Date()): SectionProgress | undefined {
  const todayIso = today.toISOString().slice(0, 10);
  return (
    sections.find((s) => s.status === 'mastered' && s.next_review != null && s.next_review <= todayIso) ??
    sections.find((s) => s.status === 'learning') ??
    sections[0]
  );
}

export const STATUS_LABEL: Record<SectionProgress['status'], string> = {
  locked: 'Locked',
  learning: 'Learning',
  mastered: 'Mastered',
  retained: 'Retained',
};

const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
/** "C4" for middle C (MIDI 60). */
export function noteName(pitch: number): string {
  return `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}
