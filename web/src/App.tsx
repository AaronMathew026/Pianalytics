import { useEffect, useState } from 'react';
import { api, type Profile } from './api';
import { SCREENS, useRoute } from './router';
import { HomeScreen } from './screens/Home';
import { LessonScreen } from './screens/Lesson';
import { LibraryScreen } from './screens/Library';
import { PieceScreen } from './screens/Piece';
import { UpdateBanner } from './UpdateBanner';
import { PlayScreen } from './screens/Play';
import { RecapScreen } from './screens/Recap';
import { SettingsScreen } from './screens/Settings';
import { ToastHost } from './ui';

export function applyTheme(theme: 'dark' | 'light') {
  document.documentElement.dataset.theme = theme;
}

export function App() {
  const route = useRoute();
  const [profile, setProfile] = useState<Profile | null>(null);
  const refreshProfile = () => api.home().then((h) => setProfile(h.profile), () => undefined);

  useEffect(() => {
    api.settings().then((s) => applyTheme(s.settings.theme), () => undefined);
  }, []);
  useEffect(() => {
    refreshProfile();
  }, [route.screen]);

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/">
          Pianalytics
        </a>
        <nav className="nav" aria-label="Screens">
          {SCREENS.map((s) => (
            <a key={s.id} href={s.href} aria-current={route.screen === s.id || (s.id === 'library' && (route.screen === 'piece' || route.screen === 'play')) ? 'page' : undefined}>
              {s.label}
            </a>
          ))}
        </nav>
        <span className="spacer" />
        {profile && (
          <span className="chip" aria-label="Level and streak">
            Level <b>{profile.level.level}</b>
            <span className="faint">·</span>
            {profile.streak.current > 0 ? (
              <>
                <b>{profile.streak.current}</b> day streak
              </>
            ) : (
              'no streak yet'
            )}
          </span>
        )}
      </header>
      <UpdateBanner />
      <main>
        {route.screen === 'home' && <HomeScreen />}
        {route.screen === 'library' && <LibraryScreen />}
        {route.screen === 'piece' && <PieceScreen key={route.piece} piece={route.piece} tab={route.tab} />}
        {route.screen === 'learn' && <LessonScreen key={`${route.piece ?? ''}:${route.section ?? ''}`} piece={route.piece} section={route.section} step={route.step} />}
        {route.screen === 'play' && <PlayScreen key={route.piece} piece={route.piece} take={route.take} section={route.section} />}
        {route.screen === 'recap' && <RecapScreen />}
        {route.screen === 'settings' && <SettingsScreen onSaved={(s) => applyTheme(s.theme)} />}
      </main>
      <ToastHost />
    </div>
  );
}
