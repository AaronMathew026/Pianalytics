// Whole looks in one press. They set the same things as the controls below them, so any of it can be changed after.
import type { SavedTheme, Settings } from './api';

export const THEMES: SavedTheme[] = [
  { name: 'Concert hall', theme: 'dark', surface: 'graphite', accent: '#d0a85c', right: '#d9a75a', left: '#6f9fd8', headings: 'serif', corners: 'soft' },
  { name: 'Blue note', theme: 'dark', surface: 'ink', accent: '#6f9fd8', right: '#e3d3b0', left: '#6f9fd8', headings: 'sans', corners: 'round' },
  { name: 'Rosewood', theme: 'dark', surface: 'warm', accent: '#c9805f', right: '#e08a6b', left: '#5fb3b3', headings: 'serif', corners: 'soft' },
  { name: 'After hours', theme: 'dark', surface: 'midnight', accent: '#b9bcc4', right: '#e3d3b0', left: '#9aa3b2', headings: 'sans', corners: 'sharp' },
  { name: 'Nocturne', theme: 'dark', surface: 'ink', accent: '#b08bc4', right: '#e08a6b', left: '#a98fd0', headings: 'serif', corners: 'round' },
  { name: 'Old score', theme: 'light', surface: 'warm', accent: '#c9805f', right: '#d9a75a', left: '#6f9fd8', headings: 'serif', corners: 'soft' },
  { name: 'Morning practice', theme: 'light', surface: 'ink', accent: '#6f9fd8', right: '#d9a75a', left: '#5fb3b3', headings: 'sans', corners: 'round' },
  { name: 'Conservatory', theme: 'light', surface: 'graphite', accent: '#7fa88a', right: '#84b98f', left: '#a98fd0', headings: 'serif', corners: 'sharp' },
];

export const themeOf = (s: Settings, name = ''): SavedTheme => ({
  name,
  theme: s.theme,
  surface: s.appearance.surface,
  accent: s.appearance.accent,
  right: s.stage.right,
  left: s.stage.left,
  headings: s.look.headings,
  corners: s.look.corners,
});
export const same = (a: SavedTheme, b: SavedTheme) => (Object.keys(a) as (keyof SavedTheme)[]).every((k) => k === 'name' || a[k] === b[k]);
export const patchOf = (t: SavedTheme) => ({
  theme: t.theme,
  appearance: { surface: t.surface, accent: t.accent },
  stage: { right: t.right, left: t.left },
  look: { headings: t.headings, corners: t.corners },
});
