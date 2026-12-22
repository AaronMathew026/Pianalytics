// Looking for a new version, wherever the app runs. On Windows the Python server does it (server/pianalytics/updater.py);
// in the Android app the shell does (packaging/android/.../Updater.kt), as window.PianalyticsUpdates. One state for the
// notice under the top bar and for Settings, looked at every second while something is going on.
import { useEffect, useSyncExternalStore } from 'react';
import { api, type UpdateStatus } from './api';
import { IN_APP } from './platform';

interface Shell {
  status(): string;
  check(): void;
  install(): void;
}
const shell = () => (window as { PianalyticsUpdates?: Shell }).PianalyticsUpdates;

let state: UpdateStatus | null = null;
let timer = 0;
const listeners = new Set<() => void>();
function set(u: UpdateStatus) {
  state = u;
  listeners.forEach((f) => f());
}
const working = (u: UpdateStatus | null) => u?.state === 'checking' || u?.state === 'downloading';

async function read(): Promise<UpdateStatus> {
  if (!IN_APP) return (await api.app()).update;
  const s = shell();
  return s ? (JSON.parse(s.status()) as UpdateStatus) : { state: 'unsupported', current: '' };
}
async function look() {
  window.clearTimeout(timer);
  await read().then(set, () => undefined);
  if (!listeners.size || state?.state === 'unsupported') return;
  // often while it works; else now and then, for what the background check finds (its first is seconds after opening)
  timer = window.setTimeout(() => void look(), working(state) ? 1000 : 15_000);
}

export async function checkForUpdate(download = false) {
  if (IN_APP) shell()?.check();
  else set((await api.checkUpdate(download)).update);
  await look();
}
export async function installUpdate() {
  if (IN_APP) shell()?.install();
  else set((await api.installUpdate()).update);
  await look();
}
export function useUpdate(): UpdateStatus | null {
  useEffect(() => {
    void look();
    const seen = () => document.visibilityState === 'visible' && void look();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => state,
  );
}
