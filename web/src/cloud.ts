// Signed in or not, and keeping in step with the Pianalytics Server: on opening the app, after practising, every
// few minutes, and when the app comes back into view.
import { useEffect, useSyncExternalStore } from 'react';
import { api, type CloudStatus } from './api';
import { dataChanged } from './fresh';
import { refreshProfile } from './me';
import { loadSettings } from './prefs';

let status: CloudStatus | null = null;
const listeners = new Set<() => void>();
export function setCloud(s: CloudStatus) {
  status = s;
  listeners.forEach((f) => f());
}
export function useCloud(): CloudStatus | null {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => status,
  );
}

let running: Promise<void> | null = null;
/** Sync now if signed in. One at a time; problems are kept in the status, not thrown. */
export function syncNow(): Promise<void> {
  if (!status?.signed_in) return Promise.resolve();
  running ??= (async () => {
    setCloud({ ...status!, syncing: true });
    try {
      const s = await api.cloud.sync();
      setCloud(s);
      if (s.received) {
        await Promise.all([refreshProfile(), loadSettings()]);
        dataChanged();
      }
    } catch {
      await api.cloud.status().then(setCloud, () => undefined);
    } finally {
      running = null;
    }
  })();
  return running;
}

export function useCloudSync() {
  useEffect(() => {
    let last = Date.now();
    const sync = () => {
      last = Date.now();
      void syncNow();
    };
    api.cloud.status().then((s) => (setCloud(s), sync()), () => undefined);
    const every = window.setInterval(() => document.visibilityState !== 'hidden' && sync(), 5 * 60_000);
    const seen = () => document.visibilityState === 'visible' && Date.now() - last > 60_000 && sync();
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.clearInterval(every);
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);
}
