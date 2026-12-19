/** True inside the Android app, where the server runs in the page (packaging/android/web/shim.js marks it). */
export const IN_APP = typeof window !== 'undefined' && '__pianalyticsReady' in window;
