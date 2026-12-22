// The player's own piano, heard for as long as the app is open: on every screen, in lessons and in takes.
// On a computer the notes come from the server through a worker; in the Android app straight from the device.
// The mute button and the sound settings end up here.
import { useSyncExternalStore } from 'react';
import type { Settings } from '../api';
import { IN_APP } from '../platform';
import { currentSettings, onSettings, savedSettings, settingsLoaded } from '../prefs';
import { getPiano, setLatencyHint, type Piano, type PianoStatus } from './piano';

export interface Live {
  /** the piano: there, waited for, or held by another program */
  piano: 'off' | 'waiting' | 'connected' | 'disconnected' | 'busy';
  port: string | null;
  sound: PianoStatus['state'];
  error?: string;
  /** the browser wants a click or a key press first */
  blocked: boolean;
}

let live: Live = { piano: 'off', port: null, sound: 'idle', blocked: false };
const listeners = new Set<() => void>();
function set(x: Partial<Live>) {
  live = { ...live, ...x };
  listeners.forEach((f) => f());
}
export function useLive(): Live {
  return useSyncExternalStore(
    (f) => (listeners.add(f), () => void listeners.delete(f)),
    () => live,
  );
}

interface AndroidShell {
  connectLive?: () => void;
}
const page = window as unknown as { PianalyticsAndroid?: AndroidShell; __pianalyticsLive?: (status: number, d1: number, d2: number) => void };

let sound: Piano | null = null;
let elsewhere = false; // another window of the app has the piano: two would sound it twice
let refresh = () => {};
let applied = '';

function apply(s: Settings) {
  if (!sound) return;
  const m = s.midi;
  sound.setVolume(s.audio.volume);
  sound.setReverb(s.audio.reverb);
  sound.setLiveVolume(m.muted || elsewhere ? 0 : m.volume);
  if (IN_APP) sound.setLiveOptions({ minVelocity: m.min_velocity, debounceMs: m.debounce_ms });
  const has = savedSettings()!.midi; // what the server has by now: it reads the piano, so it is told to look again
  const port = JSON.stringify([has.input_port, has.min_velocity, has.debounce_ms, has.latency_ms]);
  if (applied && port !== applied) refresh();
  applied = port;
}

/** The window used last sounds the piano. */
function claim() {
  if (IN_APP || !navigator.locks) return;
  elsewhere = false;
  const lost = () => {
    elsewhere = true;
    const s = currentSettings();
    if (s) apply(s);
  };
  void navigator.locks.request('pianalytics-piano', { steal: true }, () => new Promise(() => {})).catch(lost);
}

export async function wakeSound() {
  try {
    await sound?.resume();
  } catch {
    /* not yet allowed */
  }
}
export function retrySound() {
  if (sound) void sound.load();
  else void start();
}

let begun = false;
async function start() {
  await settingsLoaded();
  let p: Piano;
  try {
    p = await getPiano();
  } catch {
    return set({ sound: 'error', error: 'This browser cannot play the piano sound' });
  }
  if (begun) return;
  begun = true;
  sound = p;
  const state = () => set({ blocked: p.ctx.state !== 'running' && document.visibilityState === 'visible' });
  p.ctx.addEventListener('statechange', state);
  p.onStatus((s) => (s.state !== live.sound || s.error !== live.error) && set({ sound: s.state, error: s.error }));
  void p.load();
  claim();
  apply(currentSettings()!);
  onSettings(apply);
  void wakeSound();
  window.setTimeout(state, 1000); // a browser that allows sound takes a moment to start it
  const wake = () => void wakeSound();
  for (const e of ['pointerdown', 'keydown'] as const) window.addEventListener(e, wake, { capture: true, passive: true });
  window.addEventListener('focus', () => {
    if (elsewhere) claim();
    apply(currentSettings()!);
    wake();
  });

  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/midi`;
  const heard = (m: { state: Live['piano']; port: string | null }) => set({ piano: m.state, port: m.port });
  if (IN_APP) {
    // Python is in this page and only says how the piano is; the shell calls __pianalyticsLive with every note, or,
    // once it has a port of its own to the audio thread, sends them there
    page.__pianalyticsLive = (status, d1, d2) => p.live(status, d1, d2);
    window.addEventListener('message', (e) => e.data === 'pianalytics-midi' && e.ports[0] && p.connectLive(e.ports[0]));
    page.PianalyticsAndroid?.connectLive?.();
    const open = () => {
      const ws = new WebSocket(url);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (!Array.isArray(m)) heard(m);
      };
      ws.onclose = () => (heard({ state: 'off', port: null }), window.setTimeout(open, 2000));
      refresh = () => ws.readyState === 1 && ws.send('');
    };
    open();
    // in the background the app is not in use: let the device sleep
    document.addEventListener('visibilitychange', () => void (document.visibilityState === 'hidden' ? p.ctx.suspend() : wakeSound()));
  } else {
    const worker = new Worker(new URL('./live-worker.ts', import.meta.url), { type: 'module' });
    const { port1, port2 } = new MessageChannel();
    p.connectLive(port2);
    worker.onmessage = (e) => heard(e.data);
    worker.postMessage({ url, notes: port1 }, [port1]);
    refresh = () => worker.postMessage('refresh');
  }
}

setLatencyHint(async () => ((await settingsLoaded()).midi.buffer === 'steady' ? 'interactive' : 0));

/** Called once, when the app opens. */
export function startLive() {
  void start();
}
