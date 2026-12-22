// The person's name, picture, level and streak: shown in the sidebar and changed from several screens.
import { useSyncExternalStore } from 'react';
import { api, type Profile } from './api';

let profile: Profile | null = null;
const listeners = new Set<() => void>();
export function setProfile(p: Profile) {
  profile = p;
  listeners.forEach((f) => f());
}
export const refreshProfile = () => api.profile().then(setProfile, () => undefined);
export function useProfile(): Profile | null {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => profile,
  );
}
/** The address of a picture: its hash makes a new one load at once. */
export const imageUrl = (p: Profile | null, kind: 'avatar' | 'banner') => (p?.person[kind] ? `/api/profile/${kind}?v=${p.person[kind]!.slice(0, 12)}` : null);
