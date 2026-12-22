import type { Generation, SectionProgress } from './api';

export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-GB');

export function fmtDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtPercent(x: number | null | undefined, digits = 0): string {
  // rounded down: 89.6% beside "you need 90%" must not read as 90%
  const k = 10 ** digits;
  return x == null ? '–' : `${(Math.floor(x * 100 * k + 1e-6) / k).toFixed(digits)}%`;
}

/** "today", "yesterday", "3 days ago", or the date for anything older than a week. */
export function fmtRelativeDay(iso: string | null, today: Date = new Date()): string {
  if (!iso) return 'never';
  const d = asLocal(iso);
  const start = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

/** Today on this device, as the server writes days: YYYY-MM-DD in local time. */
export function localDay(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A plain day ("2026-12-22") is that day here, not midnight in Greenwich. */
export const asLocal = (iso: string) => new Date(/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso}T12:00:00` : iso);

export const fmtDay = (iso: string) => asLocal(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

export function weekdayInitial(isoDay: string): string {
  return new Date(`${isoDay}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'narrow' });
}

/** One line on where a course came from and what the background generation is doing. */
export function generationLabel(g: Generation): { text: string; busy: boolean; failed: boolean } {
  const what = g.generator === 'model' ? 'Full AI course' : 'Quick guide';
  if (g.status === 'pending' || g.status === 'running')
    return { text: g.status === 'pending' ? 'Full AI course queued' : g.step === 'plan' ? 'Planning the course, step 1 of 2' : 'Writing the course, step 2 of 2', busy: true, failed: false };
  if (g.status === 'failed') return { text: `The Full AI course failed. ${what} in use`, busy: false, failed: true };
  return { text: g.generator === 'model' ? `Full AI course by ${g.model ?? 'Claude'}` : 'Quick guide', busy: false, failed: false };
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

const SOLFEGE = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
/** Fixed-do name, without the octave. */
export const solfegeName = (pitch: number) => SOLFEGE[((pitch % 12) + 12) % 12];

/** "25 min", "1 h 5 min". */
export function fmtMinutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${fmtInt(n)} ${n === 1 ? one : many}`;
