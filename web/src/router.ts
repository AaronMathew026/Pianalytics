import { useEffect, useState } from 'react';

/** The course page's tabs: the guide being learnt, or the AI plan and its progress. */
export type PieceTab = 'guide' | 'plan';

// Hash routes, so the Python server serves one index.html and needs no fallback rules.
export type Route =
  | { screen: 'home' }
  | { screen: 'library' }
  | { screen: 'piece'; piece: string; tab?: PieceTab }
  | { screen: 'learn'; piece?: string; section?: string; step?: string; drill?: Drill }
  | { screen: 'play'; piece: string; take?: string; section?: string }
  | { screen: 'skills'; tool?: SkillTool }
  | { screen: 'progress' }
  | { screen: 'community' }
  | { screen: 'profile' }
  | { screen: 'settings' };

/** A passage to practise on its own, away from a section's steps: a bar that went wrong, a step of today's session. */
export interface Drill {
  first: number;
  last: number;
  hands: 'both' | 'L' | 'R';
  tempo: number;
}
export const SKILL_TOOLS = ['free', 'sight', 'ear', 'scales'] as const;
export type SkillTool = (typeof SKILL_TOOLS)[number];

function parseDrill(q: URLSearchParams): Drill | undefined {
  const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(q.get('bars') ?? '');
  if (!m) return undefined;
  const first = Math.max(1, Number(m[1]));
  const hands = q.get('hands');
  const tempo = Number(q.get('tempo')) || 70;
  return { first, last: Math.max(first, Number(m[2] ?? m[1])), hands: hands === 'L' || hands === 'R' ? hands : 'both', tempo: Math.max(25, Math.min(150, tempo)) };
}

/** A malformed escape (a cut-off link) is taken as it stands. */
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function parseRoute(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean).map(decode);
  const q = new URLSearchParams(query);
  switch (parts[0]) {
    case 'library':
      // old links to a piece in the Library now open its course page
      return parts[1] ? { screen: 'piece', piece: parts[1] } : { screen: 'library' };
    case 'piece': {
      if (!parts[1]) return { screen: 'library' };
      const tab = q.get('tab');
      return tab === 'plan' || tab === 'guide' ? { screen: 'piece', piece: parts[1], tab } : { screen: 'piece', piece: parts[1] };
    }
    case 'learn': {
      const r: Route = { screen: 'learn' };
      if (parts[1]) r.piece = parts[1];
      if (q.get('section')) r.section = q.get('section')!;
      if (q.get('step')) r.step = q.get('step')!;
      const drill = parseDrill(q);
      if (drill) r.drill = drill;
      return r;
    }
    case 'play': {
      if (!parts[1]) return { screen: 'library' };
      const r: Route = { screen: 'play', piece: parts[1] };
      if (q.get('take')) r.take = q.get('take')!;
      if (q.get('section')) r.section = q.get('section')!;
      return r;
    }
    case 'skills': {
      const tool = SKILL_TOOLS.find((t) => t === parts[1]);
      return tool ? { screen: 'skills', tool } : { screen: 'skills' };
    }
    case 'recap': // what Progress was called
    case 'progress':
      return { screen: 'progress' };
    case 'community':
      return { screen: 'community' };
    case 'profile':
      return { screen: 'profile' };
    case 'settings':
      return { screen: 'settings' };
    default:
      return { screen: 'home' };
  }
}

const enc = encodeURIComponent;
export const pieceHref = (piece: string, tab?: PieceTab) => `#/piece/${enc(piece)}` + (tab ? `?tab=${tab}` : '');
export function learnHref(piece: string, section?: string, step?: string): string {
  const q = new URLSearchParams();
  if (section) q.set('section', section);
  if (step) q.set('step', step);
  return `#/learn/${enc(piece)}` + (String(q) && `?${q}`);
}
export function drillHref(piece: string, d: Drill, section?: string | null): string {
  const q = new URLSearchParams({ bars: `${d.first}-${d.last}`, hands: d.hands, tempo: String(Math.round(d.tempo)) });
  if (section) q.set('section', section);
  return `#/learn/${enc(piece)}?${q}`;
}
export function playHref(piece: string, opts: { take?: string; section?: string } = {}): string {
  const q = new URLSearchParams();
  if (opts.take) q.set('take', opts.take);
  if (opts.section) q.set('section', opts.section);
  return `#/play/${enc(piece)}` + (String(q) && `?${q}`);
}

export function navigate(href: string) {
  window.location.hash = href.replace(/^#/, '');
}

// -- back ----------------------------------------------------------------------------------------------------
// The app keeps its own trail of hashes visited in this tab, so Back can go to where the person came from
// (history.back) when there is somewhere in the app to go back to, and to the screen's parent otherwise (a
// fresh tab opened on a deep link).
const trail: string[] = [];
let at = -1;
function track() {
  const i = (window.history.state as { i?: number } | null)?.i; // set: an entry visited before; not set: a new one
  at = i ?? at + 1;
  if (i === undefined) {
    trail.length = at;
    window.history.replaceState({ i: at }, '');
  }
  trail[at] = window.location.hash || '#/';
}
track();
window.addEventListener('hashchange', track);
/** Change this entry's address (a tab, a step) without a new history entry. */
export function replaceRoute(hash: string) {
  window.history.replaceState({ i: at }, '', hash);
  trail[at] = hash;
}

export function previousRoute(): Route | null {
  return at > 0 && trail[at - 1] ? parseRoute(trail[at - 1]) : null;
}

/** Go back in the app if there is somewhere to go back to, else to `fallback`. */
export function goBack(fallback: string) {
  if (at > 0 && trail[at - 1]) window.history.back();
  else navigate(fallback);
}
/** Leave for `href`: back, if that is where the person came from, so no loop builds up in the history. */
export function leaveTo(href: string) {
  if (at > 0 && trail[at - 1]?.split('?')[0] === href.split('?')[0]) window.history.back();
  else navigate(href);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
