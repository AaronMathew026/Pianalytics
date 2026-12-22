/** True inside the Android app, where the server runs in the page (packaging/android/web/shim.js marks it). */
export const IN_APP = typeof window !== 'undefined' && '__pianalyticsReady' in window;
/** Fingers only: no computer keyboard to name, nothing to drop files from. */
export const TOUCH = IN_APP || (typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse) and (hover: none)').matches);
