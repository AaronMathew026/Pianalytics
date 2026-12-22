// The person's name, picture, level and streak: shown in the sidebar and changed from several screens.
import { useSyncExternalStore } from 'react';
import { api, type Profile, type ProfileLook } from './api';
import { usePicture } from './pictures';

let profile: Profile | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());
export function setProfile(p: Profile) {
  profile = p;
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
/** Where to show the photo or banner from: its hash makes a new one load at once. */
export function useImage(p: Profile | null, kind: 'avatar' | 'banner'): string | null {
  return usePicture(p?.person[kind] ? `/api/profile/${kind}?v=${p.person[kind]!.slice(0, 12)}` : null);
}
/** Change some of the profile's look; the rest stays. */
export async function saveLook(patch: Partial<ProfileLook>) {
  if (!profile) return;
  const before = profile, custom = { ...profile.person.custom, ...patch };
  setProfile({ ...profile, person: { ...profile.person, custom } }); // shown at once
  try {
    setProfile(await api.patchProfile({ custom }));
  } catch (e) {
    setProfile(before);
    throw e;
  }
}
