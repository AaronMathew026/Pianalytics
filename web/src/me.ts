// The person's name, picture, level and streak: shown in the sidebar and changed from several screens.
import { useSyncExternalStore } from 'react';
import { api, type Profile } from './api';
import { IN_APP } from './platform';

let profile: Profile | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());
export function setProfile(p: Profile) {
  profile = p;
  if (IN_APP) (['avatar', 'banner'] as const).forEach((k) => void loadPicture(p, k));
  tell();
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
type Kind = 'avatar' | 'banner';
const address = (p: Profile, kind: Kind) => `/api/profile/${kind}?v=${p.person[kind]!.slice(0, 12)}`;
// Inside the Android app the server is in the page, and only fetch() reaches it: pictures are fetched, then shown.
const fetched = new Map<string, string>();
async function loadPicture(p: Profile, kind: Kind) {
  if (!p.person[kind] || fetched.has(address(p, kind))) return;
  const r = await fetch(address(p, kind)).catch(() => null);
  if (!r?.ok) return;
  fetched.set(address(p, kind), URL.createObjectURL(await r.blob()));
  if (profile) profile = { ...profile }; // a new object: what shows it only draws again when it changes
  tell();
}
/** Where to show a picture from: its hash makes a new one load at once. */
export function imageUrl(p: Profile | null, kind: Kind): string | null {
  if (!p?.person[kind]) return null;
  return IN_APP ? (fetched.get(address(p, kind)) ?? null) : address(p, kind);
}
