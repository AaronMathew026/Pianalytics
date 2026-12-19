import { useEffect, useState } from 'react';

/** The course page's tabs: the guide being learnt, or the AI plan and its progress. */
export type PieceTab = 'guide' | 'plan';

// Hash routes, so the Python server serves one index.html and needs no fallback rules.
export type Route =
  | { screen: 'home' }
  | { screen: 'library' }
  | { screen: 'piece'; piece: string; tab?: PieceTab }
  | { screen: 'learn'; piece?: string; section?: string; step?: string }
  | { screen: 'play'; piece: string; take?: string; section?: string }
  | { screen: 'recap' }
  | { screen: 'settings' };

export const SCREENS: { id: Route['screen']; label: string; href: string }[] = [
  { id: 'home', label: 'Home', href: '#/' },
  { id: 'library', label: 'Library', href: '#/library' },
  { id: 'learn', label: 'Learn', href: '#/learn' },
  { id: 'recap', label: 'Recap', href: '#/recap' },
  { id: 'settings', label: 'Settings', href: '#/settings' },
];

export function parseRoute(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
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
      return r;
    }
    case 'play': {
      if (!parts[1]) return { screen: 'library' };
      const r: Route = { screen: 'play', piece: parts[1] };
      if (q.get('take')) r.take = q.get('take')!;
      if (q.get('section')) r.section = q.get('section')!;
      return r;
    }
    case 'recap':
      return { screen: 'recap' };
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
  return `#/learn/${enc(piece)}` + (q.size ? `?${q}` : '');
}
export function playHref(piece: string, opts: { take?: string; section?: string } = {}): string {
  const q = new URLSearchParams();
  if (opts.take) q.set('take', opts.take);
  if (opts.section) q.set('section', opts.section);
  return `#/play/${enc(piece)}` + (q.size ? `?${q}` : '');
}

export function navigate(href: string) {
  window.location.hash = href.replace(/^#/, '');
}

// -- back ----------------------------------------------------------------------------------------------------
// The app keeps its own trail of hashes visited in this tab, so Back can go to where the person came from
// (history.back) when there is somewhere in the app to go back to, and to the screen's parent otherwise (a
// fresh tab opened on a deep link).
const trail: string[] = [];
function track(hash: string) {
  const h = hash || '#/';
  if (trail.length >= 2 && trail[trail.length - 2] === h) trail.pop(); // went back
  else if (trail[trail.length - 1] !== h) trail.push(h);
}
track(window.location.hash);
window.addEventListener('hashchange', () => track(window.location.hash));

export function previousRoute(): Route | null {
  return trail.length >= 2 ? parseRoute(trail[trail.length - 2]) : null;
}

/** Go back in the app if there is somewhere to go back to, else to `fallback`. */
export function goBack(fallback: string) {
  if (trail.length >= 2) window.history.back();
  else navigate(fallback);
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
