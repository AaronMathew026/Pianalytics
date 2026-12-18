import { useEffect, useState } from 'react';

// Hash routes, so the Python server serves one index.html and needs no fallback rules.
export type Route =
  | { screen: 'home' }
  | { screen: 'library'; piece?: string }
  | { screen: 'learn'; piece?: string; section?: string }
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
      return parts[1] ? { screen: 'library', piece: parts[1] } : { screen: 'library' };
    case 'learn': {
      const r: Route = { screen: 'learn' };
      if (parts[1]) r.piece = parts[1];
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

export function learnHref(piece: string, section?: string): string {
  return `#/learn/${encodeURIComponent(piece)}` + (section ? `?section=${encodeURIComponent(section)}` : '');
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
