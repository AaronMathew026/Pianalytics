// The person's settings, held once for the whole app. A change shows at once and is saved a moment later, so
// nothing needs a Save button; if saving fails the change is taken back and said so.
import { useSyncExternalStore } from 'react';
import { api, type Settings, type SettingsPatch, type SettingsPayload } from './api';
import { toast } from './ui';
import { applyStageLook } from './viz/visualiser';

let payload: SettingsPayload | null = null;
const listeners = new Set<() => void>();
let ready: (s: Settings) => void = () => {};
const loaded = new Promise<Settings>((f) => (ready = f));
/** Resolves once the settings are here. */
export const settingsLoaded = () => loaded;
export const currentSettings = () => payload?.settings ?? null;
/** What the server has confirmed, without changes still on their way. */
export const savedSettings = () => saved?.settings ?? null;
/** Called with every change, for what is not a component. */
export const onSettings = (f: (s: Settings) => void) => void listeners.add(() => payload && f(payload.settings));
let pending: Record<string, unknown> = {};
let timer = 0;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return patch as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = isObject(v) && isObject(out[k]) ? merge(out[k], v) : v;
  return out as T;
}

function set(p: SettingsPayload) {
  payload = p;
  ready(p.settings);
  applyAppearance(p.settings);
  listeners.forEach((f) => f());
}

let saved: SettingsPayload | null = null; // what the server last confirmed
let sending: Record<string, unknown> = {}; // on its way
let saving: Promise<void> | null = null;

/** Show the server's settings with the changes it does not have yet on top. */
const show = () => saved && set({ ...saved, settings: merge(merge(saved.settings, sending), pending) });

export async function loadSettings() {
  saved = await api.settings();
  show();
}

export function updateSettings(patch: SettingsPatch) {
  if (!saved) return;
  pending = merge(pending, patch);
  show();
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void saveSettings(), 250);
}

/** Send what is waiting now (also called when the page is hidden). One request at a time, so answers cannot cross. */
export function saveSettings(): Promise<void> {
  window.clearTimeout(timer);
  return (saving ??= flush().finally(() => (saving = null)));
}

async function flush() {
  while (Object.keys(pending).length) {
    sending = pending;
    pending = {};
    try {
      saved = await api.patchSettings(sending as SettingsPatch);
    } catch (e) {
      toast(`Not saved: ${e instanceof Error ? e.message : 'unknown error'}`, true);
    }
    sending = {};
    show(); // after a failure: back to what the server has
  }
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && void saveSettings());

export function useSettings(): SettingsPayload | null {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => payload,
  );
}

// -- colours ------------------------------------------------------------------------------------------------
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
function luminance(h: string) {
  const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const tint = (c: string, on: string, k = 0.14) => hex(rgb(on).map((v, i) => v + (rgb(c)[i] - v) * k));
/** The colour, moved towards black or white until it can be read (4.5 to 1) on every one of `on`, and on its own
    pale tint over the first two. */
export function readable(colour: string, ...on: string[]): string {
  const to = luminance(on[0]) > 0.4 ? 0 : 255;
  const fits = (c: string) => on.every((o) => contrast(c, o) >= 4.5) && (on.length < 2 || on.slice(0, 2).every((o) => contrast(c, tint(c, o)) >= 4.5));
  for (let k = 0; k <= 1; k += 0.04) {
    const c = hex(rgb(colour).map((v) => v + (to - v) * k));
    if (fits(c)) return c;
  }
  return to ? '#ffffff' : '#000000';
}

/** Page, panel and raised backgrounds, as in tokens.css: what text in the accent colour has to be read on. */
export const SURFACES = {
  dark: {
    graphite: ['#141517', '#1b1c1f', '#242529'],
    warm: ['#171512', '#1f1c19', '#292521'],
    ink: ['#0f1115', '#171a21', '#1f232c'],
    midnight: ['#000000', '#0f1011', '#1a1b1d'],
  },
  light: {
    graphite: ['#f4f4f2', '#ffffff', '#ececea'],
    warm: ['#f5f0e7', '#fdfaf4', '#ede6da'],
    ink: ['#eff2f6', '#ffffff', '#e6eaf0'],
    midnight: ['#ffffff', '#ffffff', '#f0f0f0'],
  },
};
const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)');

export function applyAppearance(s: Settings) {
  const root = document.documentElement;
  const theme = s.theme === 'system' ? (systemDark?.matches ? 'dark' : 'light') : s.theme;
  const a = s.appearance;
  Object.assign(root.dataset, { theme, surface: a.surface, density: a.density, motion: a.motion, headings: s.look.headings, corners: s.look.corners });
  const accent = readable(a.accent, ...SURFACES[theme][a.surface]);
  const onStage = readable(a.accent, '#17191e'); // the stage is dark in every theme
  const vars: Record<string, string> = {
    '--accent': accent,
    '--on-accent': contrast(accent, '#141517') >= 4.5 ? '#141517' : '#ffffff',
    '--stage-accent': onStage,
    '--on-stage-accent': contrast(onStage, '#141517') >= 4.5 ? '#141517' : '#ffffff',
    '--right': s.stage.right,
    '--left': s.stage.left,
    '--text-scale': String(a.text_size),
  };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  applyStageLook({ ...s.stage, accent: onStage, motion: a.motion === 'full' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
}
systemDark?.addEventListener('change', () => payload && applyAppearance(payload.settings));
