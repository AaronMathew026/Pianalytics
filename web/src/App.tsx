import { ChartNoAxesColumn, House, LibraryBig, Piano, Settings as Gear, UsersRound, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { startLive } from './audio/live';
import { useCloud, useCloudSync } from './cloud';
import { AddFilesHost } from './course/AddFiles';
import { ErrorBoundary } from './ErrorBoundary';
import { plural } from './format';
import { PianoSound } from './PianoSound';
import { imageUrl, refreshProfile, useProfile } from './me';
import { loadSettings } from './prefs';
import { placeScroll, useRoute, type Route } from './router';
import { useSession } from './session';
import { HomeScreen } from './screens/Home';
import { LessonScreen } from './screens/Lesson';
import { LibraryScreen } from './screens/Library';
import { PieceScreen } from './screens/Piece';
import { PlayScreen } from './screens/Play';
import { SkillsScreen } from './screens/Skills';
import { Avatar, Loading, ToastHost } from './ui';
import { UpdateBanner } from './UpdateBanner';

const ProgressScreen = lazy(() => import('./screens/Progress'));
const CommunityScreen = lazy(() => import('./screens/Community'));
const ProfileScreen = lazy(() => import('./screens/Profile'));
const SettingsScreen = lazy(() => import('./screens/Settings'));

const TITLE: Record<Route['screen'], string> = {
  home: 'Today',
  library: 'Library',
  piece: 'Course',
  learn: 'Lesson',
  play: 'Player',
  skills: 'Exercises',
  progress: 'Progress',
  community: 'Community',
  profile: 'Profile',
  settings: 'Settings',
};
const NAV: { id: Route['screen']; href: string; icon: LucideIcon; also?: Route['screen'][] }[] = [
  { id: 'home', href: '#/', icon: House },
  { id: 'library', href: '#/library', icon: LibraryBig, also: ['piece'] },
  { id: 'skills', href: '#/skills', icon: Piano },
  { id: 'progress', href: '#/progress', icon: ChartNoAxesColumn },
];

/** Lessons, the player and the practice tools take the whole window. */
const immersive = (r: Route) => r.screen === 'learn' || r.screen === 'play' || (r.screen === 'skills' && !!r.tool);

export function App() {
  const route = useRoute();
  const profile = useProfile();
  const cloud = useCloud();
  const session = useSession();
  const main = useRef<HTMLElement>(null);
  useCloudSync();
  useEffect(startLive, []);
  useEffect(() => {
    let t = 0, wait = 1000;
    const load = () => void loadSettings().catch(() => (t = window.setTimeout(load, (wait = Math.min(15_000, wait * 2)))));
    load();
    return () => window.clearTimeout(t);
  }, []);

  const first = useRef(true);
  const place = `${route.screen}:${'piece' in route ? route.piece : ''}:${'tool' in route ? route.tool : ''}`;
  useEffect(() => {
    void refreshProfile();
    document.title = route.screen === 'home' ? 'Pianalytics' : `${TITLE[route.screen]} – Pianalytics`;
    if (first.current) first.current = false;
    else {
      // a new screen starts at its top, for the eye and for a screen reader
      placeScroll();
      main.current?.focus({ preventScroll: true });
    }
  }, [place, route.screen]);

  const nav = cloud?.signed_in ? [...NAV, { id: 'community' as const, href: '#/community', icon: UsersRound }] : NAV;
  const current = (n: { id: string; also?: string[] }) => (route.screen === n.id || n.also?.includes(route.screen) ? ('page' as const) : undefined);
  const full = immersive(route);
  const name = profile?.person.name || 'Your profile';
  return (
    <div className={`shell${full ? ' immersive' : ''}`}>
      {!full && (
        <aside className="sidebar">
          <a className="brand" href="#/">
            <Mark />
            Pianalytics
          </a>
          <nav className="nav" aria-label="Main">
            {nav.map((n) => (
              <a key={n.id} href={n.href} aria-current={current(n)}>
                <n.icon aria-hidden="true" />
                {TITLE[n.id]}
              </a>
            ))}
          </nav>
          <div className="grow" />
          <nav className="nav" aria-label="You">
            <a href="#/settings" aria-current={current({ id: 'settings' })}>
              <Gear aria-hidden="true" />
              Settings
            </a>
          </nav>
          <a className="person" href="#/profile" aria-current={current({ id: 'profile' })}>
            <Avatar name={profile?.person.name ?? ''} image={imageUrl(profile, 'avatar')} />
            <span className="grow">
              <span className="truncate" style={{ display: 'block' }}>
                {name}
              </span>
              {profile && profile.level.xp > 0 && (
                <small>
                  Level {profile.level.level}
                  {profile.streak.current > 0 && `, ${plural(profile.streak.current, 'day')} in a row`}
                </small>
              )}
            </span>
          </a>
        </aside>
      )}
      <main ref={main} tabIndex={-1} style={{ outline: 'none', boxShadow: 'none', minWidth: 0, height: full ? '100%' : undefined }}>
        {!full && (
          <header className="topbar">
            <a className="brand" href="#/">
              <Mark />
              Pianalytics
            </a>
            <PianoSound />
          </header>
        )}
        {!full && <UpdateBanner />}
        <ErrorBoundary key={place}>
        <Suspense fallback={<Loading />}>
          {route.screen === 'home' && <HomeScreen />}
          {route.screen === 'library' && <LibraryScreen />}
          {route.screen === 'piece' && <PieceScreen key={route.piece} piece={route.piece} tab={route.tab} />}
          {route.screen === 'learn' && (
            <LessonScreen
              key={`${route.piece ?? ''}:${route.section ?? ''}:${route.drill ? JSON.stringify(route.drill) : ''}:${session?.at ?? ''}`}
              piece={route.piece}
              section={route.section}
              step={route.step}
              drill={route.drill}
            />
          )}
          {route.screen === 'play' && <PlayScreen key={route.piece} piece={route.piece} take={route.take} section={route.section} />}
          {route.screen === 'skills' && <SkillsScreen key={route.tool ?? ''} tool={route.tool} />}
          {route.screen === 'progress' && <ProgressScreen />}
          {route.screen === 'community' && <CommunityScreen />}
          {route.screen === 'profile' && <ProfileScreen />}
          {route.screen === 'settings' && <SettingsScreen />}
        </Suspense>
        </ErrorBoundary>
      </main>
      {!full && (
        <nav className="tabbar" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.id} href={n.href} aria-current={current(n)}>
              <n.icon aria-hidden="true" />
              {TITLE[n.id]}
            </a>
          ))}
          <a href="#/profile" aria-current={['profile', 'settings', 'community'].includes(route.screen) ? 'page' : undefined}>
            <Avatar name={profile?.person.name ?? ''} image={imageUrl(profile, 'avatar')} size={22} />
            You
          </a>
        </nav>
      )}
      <AddFilesHost quiet={full} />
      <ToastHost />
    </div>
  );
}

/** Three white keys and two black: the app's mark. */
function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="currentColor" aria-hidden="true">
      <path d="M1 3h3.6v9.5h1.9V20H1zM8.3 12.5h1V3h3.4v9.5h1V20H8.300zM15.500 12.5h1.900V3H21v17h-5.500zM5.900 3h2.300v8.200H5.900zM13.800 3h2.300v8.200h-2.300z" />
    </svg>
  );
}
