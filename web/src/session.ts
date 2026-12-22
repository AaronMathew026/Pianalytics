// Today's session: the reviews that are due and the plan of the piece in hand, played through in order from one
// button. The queue lives in this tab only, so closing the app ends the session.
import { useSyncExternalStore } from 'react';
import type { Home, PlanStep } from './api';
import { drillHref, navigate } from './router';

export interface SessionItem {
  href: string;
  title: string;
  why: string;
  kind: PlanStep['kind'];
  minutes: number;
}
export interface Session {
  items: SessionItem[];
  at: number;
}

const KEY = 'pianalytics.session';
let current: Session | null = null;
try {
  current = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
} catch {
  /* a private window: the session lasts as long as the page */
}
const listeners = new Set<() => void>();
function set(s: Session | null) {
  current = s;
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* as above */
  }
  listeners.forEach((f) => f());
}

/** Practising a passage takes a few goes at it: roughly three, plus reading what the coach says. */
const minutesFor = (bars: number, tempo: number) => Math.max(2, Math.min(8, Math.round((bars * 2.2 * 100 * 3) / tempo / 60 + 1)));

const bars = (a: number, b: number) => (a === b ? `bar ${a}` : `bars ${a}–${b}`);
const HAND = { both: '', R: ', right hand', L: ', left hand' };
function planItem(pieceId: string, s: PlanStep): SessionItem {
  const where = bars(s.first_bar, s.last_bar);
  const drill = s.kind === 'drill' && !/ hand alone, bars? [\d-]+$/.test(s.title) ? s.title.replace(/^Drill: /, '') : '';
  const text = {
    retrieval: { title: `From memory: ${where}`, why: 'The hardest bars of your last practice day, before you warm up' },
    review: { title: `Review ${where}`, why: 'Mastered, and due to be played again before it fades' },
    drill: { title: `Work on ${where}${HAND[s.hands]}`, why: drill || 'One hand at a time first, then the two together' },
    run: { title: `Play ${where} straight through`, why: `The whole section at ${s.tempo_percent}%, without stopping` },
  }[s.kind];
  return { ...text, kind: s.kind, minutes: minutesFor(s.last_bar - s.first_bar + 1, s.tempo_percent),
    href: drillHref(pieceId, { first: s.first_bar, last: s.last_bar, hands: s.hands, tempo: s.tempo_percent }, s.section_id) };
}

/** Due reviews first (two at most, or a session of nothing but reviews), then the piece's own plan. */
export function sessionItems(home: Home): SessionItem[] {
  const plan = home.plan?.steps ?? [];
  const pieceId = home.recent[0]?.piece.id;
  const planned = new Set(plan.filter((s) => s.kind === 'review').map((s) => `${pieceId}/${s.section_id}`));
  const reviews = home.reviews.filter((r) => !planned.has(`${r.piece_id}/${r.section_id}`)).slice(0, plan.length ? 2 : 4);
  const items = [
    ...reviews.map(
      (r): SessionItem => ({
        href: drillHref(r.piece_id, { first: r.first_bar, last: r.last_bar, hands: 'both', tempo: 100 }, r.section_id),
        title: `Review ${r.piece_title}, ${bars(r.first_bar, r.last_bar)}`,
        why: 'Mastered, and due to be played again before it fades',
        kind: 'review',
        minutes: minutesFor(r.last_bar - r.first_bar + 1, 100),
      }),
    ),
    ...(pieceId ? plan.map((s) => planItem(pieceId, s)) : []),
  ];
  return items.filter((it, i) => !items.slice(0, i).some((x) => x.href === it.href)); // nothing twice
}

export function startSession(items: SessionItem[], at = 0) {
  set({ items, at });
  navigate(items[at].href);
}
/** The next item, or the end: back to Today. */
export function nextInSession() {
  if (!current) return;
  const at = current.at + 1;
  if (at >= current.items.length) {
    set(null);
    navigate('#/');
  } else {
    set({ ...current, at });
    navigate(current.items[at].href);
  }
}
export const endSession = () => set(null);

/** The session, if ``hash`` is its current item. */
export function useSession(): Session | null {
  const s = useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => current,
  );
  return s && s.items[s.at]?.href === window.location.hash ? s : null;
}
