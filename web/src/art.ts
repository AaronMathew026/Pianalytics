// Drawn covers and banners: quiet patterns from the piano's world, in the person's colours.
import type { ArtKind } from './api';

export const ART_LABEL: Record<ArtKind, string> = {
  notes: 'Its notes',
  keys: 'Keyboard',
  strings: 'Strings',
  waves: 'Sound waves',
  staff: 'Staves',
  initial: 'Initial',
  plain: 'Plain',
};
export const COVER_COLOURS: [string, string][] = [['#d0a85c', 'Brass'], ['#c9805f', 'Copper'], ['#7fa88a', 'Sage'], ['#6f9fd8', 'Blue'], ['#b08bc4', 'Heather'], ['#b9bcc4', 'Silver']];

const css = (name: string, or: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || or;
/** Between the stage's dark and the colour. */
export const shade = (hex: string, k: number) => {
  const base = [15, 17, 21];
  return `rgb(${[1, 3, 5].map((i, n) => Math.round(base[n] + (parseInt(hex.slice(i, i + 2), 16) - base[n]) * k)).join(',')})`;
};
const seedOf = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 2147483647, 7) || 7;

export function drawArt(x: CanvasRenderingContext2D, w: number, h: number, kind: ArtKind | 'roll', colour: string | null, of = '') {
  const gold = colour ?? css('--stage-accent', '#d0a85c');
  const right = colour ?? css('--right', '#d9a75a'), left = colour ? shade(colour, 0.55) : css('--left', '#6f9fd8');
  let seed = seedOf(of);
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  x.globalAlpha = 1;
  x.fillStyle = kind === 'plain' || kind === 'initial' ? shade(gold, colour ? 0.32 : 0.12) : '#17191e';
  x.fillRect(0, 0, w, h);
  if (kind === 'keys') {
    const k = Math.max(14, Math.min(26, w / 16)), n = Math.ceil(w / k), lit = new Set(Array.from({ length: Math.max(3, n / 7) }, () => Math.floor(rnd() * n)));
    for (let i = 0; i < n; i++) {
      x.fillStyle = lit.has(i) ? gold : '#23262d';
      x.fillRect(i * k + 1, h * 0.35, k - 2, h);
    }
    x.fillStyle = '#0f1115';
    for (let i = 0; i < n; i++) if (![2, 6].includes(i % 7)) x.fillRect((i + 0.7) * k, h * 0.35, k * 0.6, h * 0.4);
  } else if (kind === 'roll') {
    for (let i = 0; i < w / 14; i++) {
      x.globalAlpha = 0.35 + rnd() * 0.6;
      x.fillStyle = i % 3 ? right : left;
      x.beginPath();
      x.roundRect(i * 14 + rnd() * 6, h * (0.12 + 0.7 * (0.5 + 0.5 * Math.sin(i / 5 + (i % 3 ? 0 : 2.4)))) - 3, 10 + rnd() * 34, 6, 3);
      x.fill();
    }
  } else if (kind === 'strings') {
    const bend = 0.3 + rnd() * 0.3;
    for (let i = 0; i < 28; i++) {
      x.globalAlpha = 0.2 + (i / 28) * 0.6;
      x.strokeStyle = gold;
      x.lineWidth = 0.6 + (28 - i) * 0.07;
      x.beginPath();
      x.moveTo(0, (i / 28) * h * 1.2);
      x.quadraticCurveTo(w * bend, h * (1.1 - i / 34), w, h * 1.3 - (i / 28) * h * 0.9);
      x.stroke();
    }
  } else if (kind === 'waves') {
    const a = 2 + rnd() * 3, b = 5 + rnd() * 5, p = rnd() * 6;
    for (let l = 0; l < 14; l++) {
      const k = Math.cos((l / 13 - 0.5) * Math.PI);
      x.globalAlpha = 0.15 + 0.7 * k;
      x.strokeStyle = l % 2 ? right : left;
      x.lineWidth = 1.2;
      x.beginPath();
      for (let i = 0; i <= w; i += 4) {
        const t = i / w, env = Math.sin(t * Math.PI) ** 1.5;
        const y = h / 2 + env * h * 0.4 * (l / 6.5 - 1) * (0.65 * Math.sin(t * a * 6.28 + p) + 0.35 * Math.sin(t * b * 6.28));
        if (i) x.lineTo(i, y);
        else x.moveTo(i, y);
      }
      x.stroke();
    }
  } else if (kind === 'staff') {
    const gap = Math.max(5, h / 14), top = h / 2 - gap * 2;
    x.strokeStyle = shade(gold, 0.4);
    x.lineWidth = 1;
    for (let l = 0; l < 5; l++) {
      x.beginPath();
      x.moveTo(0, Math.round(top + l * gap) + 0.5);
      x.lineTo(w, Math.round(top + l * gap) + 0.5);
      x.stroke();
    }
    let at = 4;
    for (let cx = gap * 3; cx < w - gap; cx += gap * (2.6 + Math.floor(rnd() * 3))) {
      at = Math.max(-2, Math.min(10, at + Math.round(rnd() * 5 - 2.5)));
      const y = top + (at * gap) / 2, up = at > 4;
      x.fillStyle = x.strokeStyle = rnd() > 0.25 ? right : left;
      x.beginPath();
      x.ellipse(cx, y, gap * 0.62, gap * 0.44, -0.35, 0, 7);
      x.fill();
      x.lineWidth = Math.max(1, gap / 8);
      x.beginPath();
      x.moveTo(cx + (up ? 1 : -1) * gap * 0.56, y);
      x.lineTo(cx + (up ? 1 : -1) * gap * 0.56, y - (up ? 1 : -1) * gap * 3.2);
      x.stroke();
    }
  }
  x.globalAlpha = 1;
}
