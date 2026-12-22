// Falling-notes renderer: canvas 2D, fixed-timestep loop, no scoring logic. Verdicts arrive as data (from
// the Python aligner over the WebSocket, or from a stored take) and are only drawn here.
//
// Why canvas 2D rather than WebGL: a frame is a few hundred rectangles; with binary-search culling,
// per-colour batches in preallocated typed arrays and the static layers (lanes, keyboard, hit-line glow)
// pre-rendered once, drawing a frame costs well under 1 ms, so WebGL would add context-loss handling and
// shader code for no measurable gain.
import { drawCropped, fit, type Crop } from '../crop';
import { noteName, solfegeName } from '../format';
import { TOUCH } from '../platform';
import { keyboardLayout, lowerBound, pitchRange, visibleRange, type KeyboardLayout, type TimelineNote } from './layout';

// "Conservatory at dusk": the stage is always dark, whatever the page theme.
export const COLORS = {
  ink: '#0f1115',
  laneC: '#12151b',
  octave: 'rgba(242,237,228,0.05)',
  barLine: 'rgba(242,237,228,0.07)',
  beatLine: 'rgba(242,237,228,0.03)',
  barText: 'rgba(242,237,228,0.58)',
  R: '#d9a75a', // right hand; both hands' colours are the person's choice (applyStageLook)
  Rb: '#b38a4a',
  L: '#6f9fd8', // left hand
  Lb: '#5c83b1',
  wrong: '#e2574c', // coral
  timing: '#f2ede4', // ivory outline: early or late
  brass: '#d0a85c', // the hit line: the accent
  ivory: '#efe8da',
  ivoryShade: '#d8cfbd',
  keyGap: '#b8ae9a',
  ebony: '#14161b',
  ebonyTop: '#2a2d35',
};

/** How the person wants every stage to look (Settings: Falling notes). */
export interface StageLook {
  right: string;
  left: string;
  names: 'off' | 'letters' | 'solfege';
  key_names: boolean;
  shape: 'rounded' | 'square' | 'pill';
  lookahead: number;
  beat_lines: boolean;
  accent: string;
  /** false: no bursts and no pulsing */
  motion: boolean;
}
const look = { names: 'off' as StageLook['names'], keyNames: true, radius: 3, lookahead: 3, beatLines: true, motion: true };
let lookVersion = 0;

const mix = (hex: string, k: number) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');

/** Applies to the stages on screen at once, and to every one made later. */
export function applyStageLook(l: StageLook) {
  Object.assign(COLORS, { R: l.right, Rb: mix(l.right, 0.82), L: l.left, Lb: mix(l.left, 0.82), brass: l.accent });
  Object.assign(look, { names: l.names, keyNames: l.key_names, radius: { rounded: 3, square: 0, pill: 99 }[l.shape], lookahead: l.lookahead, beatLines: l.beat_lines, motion: l.motion });
  lookVersion++;
  lookListeners.forEach((f) => f());
}
let backdrop: { picture: ImageBitmap; crop: Crop; dim: number } | null = null;
/** A picture behind the falling notes, on every stage until it is taken away (see backdrop.ts). */
export function setBackdrop(b: typeof backdrop) {
  backdrop = b;
  lookVersion++;
  lookListeners.forEach((f) => f());
}
const lookListeners = new Set<() => void>();
export function onStageLook(f: () => void): () => void {
  lookListeners.add(f);
  return () => void lookListeners.delete(f);
}
export const stageMotion = () => look.motion;

export type Verdict = 'good' | 'early' | 'late' | 'wrong' | 'miss';
const V = { pending: 0, good: 1, early: 2, late: 3, miss: 4 } as const;
export const MISS_SHOWN_AFTER = 0.12; // a miss is known once the 120 ms window closes
const FLASH_S = 0.35;
export const STEP_MS = 1000 / 120; // fixed update rate
const GHOST_ALPHA = 0.25;
const GHOST_DASH = [4, 3];
const NO_DASH: number[] = [];
const BURST_S = 0.45;

export interface PlayedNote {
  pitch: number;
  start: number;
  end: number;
  hand: 'L' | 'R';
  verdict: Verdict;
}

type BatchKey = 'R' | 'Rb' | 'L' | 'Lb' | 'tR' | 'tL' | 'pR' | 'pL' | 'xR' | 'xL' | 'wrong' | 'gR' | 'gL';
const BATCH_KEYS: BatchKey[] = ['R', 'Rb', 'L', 'Lb', 'tR', 'tL', 'pR', 'pL', 'xR', 'xL', 'wrong', 'gR', 'gL'];
interface Batch {
  n: number;
  r: Float32Array;
}

function pushRect(b: Batch, x: number, y: number, w: number, h: number) {
  if (b.n * 4 + 4 > b.r.length) {
    const r = new Float32Array(b.r.length * 2);
    r.set(b.r);
    b.r = r;
  }
  const o = b.n * 4;
  b.r[o] = x;
  b.r[o + 1] = y;
  b.r[o + 2] = w;
  b.r[o + 3] = h;
  b.n++;
}

function tracePath(ctx: CanvasRenderingContext2D, b: Batch, round: boolean) {
  ctx.beginPath();
  const r = b.r;
  const radius = look.radius;
  for (let i = 0, o = 0; i < b.n; i++, o += 4) {
    if (round && radius) ctx.roundRect(r[o], r[o + 1], r[o + 2], r[o + 3], Math.min(radius, r[o + 2] / 2, r[o + 3] / 2));
    else ctx.rect(r[o], r[o + 1], r[o + 2], r[o + 3]);
  }
}

const name = (pitch: number) => (look.names === 'solfege' ? solfegeName(pitch) : noteName(pitch));

/** Playback clock in timeline seconds, driven by performance.now(); anchored to the audio clock when
 * the piano is playing, so what is seen is what is heard. */
export class Clock {
  rate = 1;
  playing = false;
  private t = 0;
  private wall = 0;
  listeners = new Set<(t: number, backwards: boolean) => void>();
  now(): number {
    return this.playing ? this.t + ((performance.now() - this.wall) / 1000) * this.rate : this.t;
  }
  play() {
    if (!this.playing) {
      this.wall = performance.now();
      this.playing = true;
    }
  }
  pause() {
    if (this.playing) {
      this.t = this.now();
      this.playing = false;
    }
  }
  seek(t: number) {
    const back = t < this.now();
    this.t = t;
    this.wall = performance.now();
    for (const f of this.listeners) f(t, back);
  }
  /** Make now() == t at wall time `wallMs` (performance.now() units), and run. */
  anchor(t: number, wallMs: number) {
    this.t = t;
    this.wall = wallMs;
    this.playing = true;
  }
}

export type StageMode = 'target' | 'overlay';

/** One falling-notes view on one canvas. */
export class Stage {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  mode: StageMode = 'target';
  label = '';
  lookahead = look.lookahead; // seconds of music visible above the hit line
  private seenLook = -1;
  private notes: TimelineNote[] = [];
  private starts = new Float64Array(0);
  private maxDur = 0;
  private played: PlayedNote[] = [];
  private playedStarts = new Float64Array(0);
  private playedMaxDur = 0;
  private bars: { number: number; time: number; beats?: number; end?: number }[] = [];
  private barTimes: number[] = [];
  private state = new Uint8Array(0); // live verdicts per target note
  private stateTime = new Float64Array(0);
  private idIndex = new Map<number, number>();
  private verdictOf = new Map<number, Verdict>(); // overlay: target note id -> verdict from the take
  private flashes: { pitch: number; t: number }[] = [];
  private bursts: { pitch: number; hand: 'L' | 'R'; at: number }[] = []; // right notes, by wall clock
  readonly pressed = new Map<number, { verdict: Verdict | 'pending'; hand: 'L' | 'R' }>();
  /** Note by note: the keys to play now, lit softly in their hand's colour and named. */
  readonly targets = new Map<number, 'L' | 'R'>();
  /** What to write on a key to play now instead of its name: the computer keyboard's letter. */
  keyText: ((pitch: number) => string | undefined) | null = null;
  /** In time: the keys a passage uses, which carry their letter all along. */
  capKeys: number[] = [];
  /** Write note names on the falling notes (note-by-note learning). */
  noteNames = false;
  private range: [number, number] = [48, 83];
  private dpr = 1;
  private w = 0;
  private h = 0;
  private kbH = 0;
  private hitY = 0;
  private pps = 0;
  private kb!: KeyboardLayout;
  private bg!: HTMLCanvasElement;
  private fg!: HTMLCanvasElement;
  private dirty = true;
  private batches = Object.fromEntries(BATCH_KEYS.map((k) => [k, { n: 0, r: new Float32Array(4 * 512) }])) as Record<BatchKey, Batch>;
  private sounding = new Map<number, string>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
  }

  /** Target notes, sorted by start, on the timeline. */
  setNotes(notes: TimelineNote[], bars: { number: number; time: number; beats?: number; end?: number }[] = [], range?: [number, number]) {
    this.targets.clear();
    this.notes = notes;
    this.starts = Float64Array.from(notes, (n) => n.start);
    this.maxDur = notes.reduce((m, n) => Math.max(m, n.end - n.start), 0);
    this.bars = bars;
    this.barTimes = bars.map((b) => b.time);
    this.state = new Uint8Array(notes.length);
    this.stateTime = new Float64Array(notes.length);
    this.idIndex = new Map(notes.map((n, i) => [n.id, i]));
    this.range = range ?? pitchRange(notes.map((n) => n.pitch));
    this.flashes = [];
    this.pressed.clear();
    this.dirty = true;
  }

  /** Show other keys, keeping the notes: a phone shows the few around the hand. */
  setRange(range: [number, number]) {
    if (range[0] === this.range[0] && range[1] === this.range[1]) return;
    this.range = range;
    this.dirty = true;
  }

  /** Overlay mode: a take's played notes, and each target note's verdict (miss or matched). */
  setTake(played: PlayedNote[], targetVerdicts: Map<number, Verdict>) {
    this.played = played.slice().sort((a, b) => a.start - b.start);
    this.playedStarts = Float64Array.from(this.played, (n) => n.start);
    this.playedMaxDur = this.played.reduce((m, n) => Math.max(m, n.end - n.start), 0);
    this.verdictOf = targetVerdicts;
    const pitches = [...this.notes.map((n) => n.pitch), ...this.played.map((n) => n.pitch)];
    this.range = pitchRange(pitches);
    this.dirty = true;
  }

  // live mode: verdicts and presses as they happen
  resetStates() {
    this.state.fill(0);
    this.flashes = [];
    this.pressed.clear();
  }
  setState(noteId: number, verdict: Verdict, t: number) {
    const i = this.idIndex.get(noteId);
    if (i !== undefined && verdict !== 'wrong') {
      this.state[i] = V[verdict];
      if (verdict !== 'miss') this.burst(this.notes[i].pitch, this.notes[i].hand);
      this.stateTime[i] = t;
    }
  }
  /** A right note: a light that rises off the hit line and fades. */
  burst(pitch: number, hand: 'L' | 'R') {
    if (look.motion && this.bursts.length < 24) this.bursts.push({ pitch, hand, at: performance.now() });
  }
  flash(pitch: number, t: number) {
    this.flashes.push({ pitch, t });
  }

  /** The key under a point in client coordinates (for clicking the drawn keyboard), or null. A finger (`slop` in
   * pixels) that lands just beside a key to play now is taken to mean it. */
  pitchAt(clientX: number, clientY: number, slop = 0): number | null {
    const p = this.keyAt(clientX, clientY);
    if (p === null || !slop || this.targets.has(p)) return p;
    const x = clientX - this.canvas.getBoundingClientRect().left;
    for (const t of this.targets.keys()) if (!this.pressed.has(t) && x > this.kb.x[t] - slop && x < this.kb.x[t] + this.kb.w[t] + slop) return t;
    return p;
  }
  private keyAt(clientX: number, clientY: number): number | null {
    const kb = this.kb;
    if (!kb) return null;
    const r = this.canvas.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    if (y < this.hitY || y > this.h) return null;
    const inBlackZone = y < this.hitY + this.kbH * 0.62;
    let white: number | null = null;
    for (let p = kb.lo; p <= kb.hi; p++) {
      if (x < kb.x[p] || x >= kb.x[p] + kb.w[p]) continue;
      if (kb.black[p]) {
        if (inBlackZone) return p;
      } else white = p;
    }
    return white;
  }

  /** The drawn pitch range, lowest and highest key. */
  get keyRange(): [number, number] {
    return this.range;
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // 4K screens do not need 4x fill
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (cw === 0 || ch === 0) return;
    if (cw !== this.w || ch !== this.h || dpr !== this.dpr) {
      this.w = cw;
      this.h = ch;
      this.dpr = dpr;
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
      this.dirty = true;
    }
  }

  private layer(): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const c = document.createElement('canvas');
    c.width = Math.round(this.w * this.dpr);
    c.height = Math.round(this.h * this.dpr);
    const x = c.getContext('2d')!;
    x.scale(this.dpr, this.dpr);
    return [c, x];
  }

  /** Static layers, drawn once per size change: lanes, white keys (bg); black keys, hit line (fg). */
  private buildStatic() {
    const { w, h } = this;
    // keys to be played with fingers are drawn longer, where there is room
    this.kbH = Math.round(TOUCH && h > 360 ? Math.min(190, h * 0.26) : Math.min(120, Math.max(56, h * 0.16)));
    this.hitY = h - this.kbH;
    this.pps = this.hitY / this.lookahead;
    this.kb = keyboardLayout(this.range[0], this.range[1], w);
    const { lo, hi, x, w: kw, black } = this.kb;
    const hitY = this.hitY, kbH = this.kbH;

    const [bg, b] = this.layer();
    b.fillStyle = COLORS.ink;
    b.fillRect(0, 0, w, h);
    if (backdrop) {
      b.save();
      b.beginPath();
      b.rect(0, 0, w, hitY);
      b.clip();
      drawCropped(b, backdrop.picture, { width: w, height: hitY }, fit(backdrop.crop, backdrop.picture, { width: w, height: hitY }));
      b.globalAlpha = backdrop.dim;
      b.fillStyle = COLORS.ink;
      b.fillRect(0, 0, w, hitY);
      b.restore();
    }
    for (let p = lo; p <= hi; p++) {
      if (p % 12 === 0) {
        b.globalAlpha = backdrop ? 0.35 : 1; // the picture shows through
        b.fillStyle = COLORS.laneC;
        b.fillRect(x[p], 0, kw[p], hitY);
        b.globalAlpha = 1;
        b.fillStyle = COLORS.octave;
        b.fillRect(Math.round(x[p]), 0, 1, hitY);
      }
    }
    // white keys: ivory with a soft shade towards the front edge
    const shade = b.createLinearGradient(0, hitY, 0, h);
    shade.addColorStop(0, COLORS.ivoryShade);
    shade.addColorStop(0.12, COLORS.ivory);
    shade.addColorStop(0.9, COLORS.ivory);
    shade.addColorStop(1, COLORS.ivoryShade);
    for (let p = lo; p <= hi; p++) {
      if (black[p]) continue;
      b.fillStyle = shade;
      b.fillRect(x[p], hitY, kw[p], kbH);
      b.fillStyle = COLORS.keyGap;
      b.fillRect(Math.round(x[p] + kw[p]) - 1, hitY, 1, kbH);
    }
    b.fillStyle = 'rgba(15,17,21,0.64)';
    b.font = '500 10px Inter, system-ui, sans-serif';
    b.textAlign = 'center';
    if (look.keyNames) for (let p = lo; p <= hi; p++) if (p % 12 === 0) b.fillText(look.names === 'solfege' ? solfegeName(p) : `C${p / 12 - 1}`, x[p] + kw[p] / 2, h - 6);

    const [fg, f] = this.layer();
    const ebony = f.createLinearGradient(0, hitY, 0, hitY + kbH * 0.62);
    ebony.addColorStop(0, COLORS.ebony);
    ebony.addColorStop(0.85, COLORS.ebony);
    ebony.addColorStop(1, COLORS.ebonyTop);
    for (let p = lo; p <= hi; p++) {
      if (!black[p]) continue;
      f.fillStyle = ebony;
      f.fillRect(x[p], hitY, kw[p], kbH * 0.62);
    }
    // the hit line
    f.fillStyle = COLORS.brass;
    f.fillRect(0, hitY - 1, w, 2);
    this.bg = bg;
    this.fg = fg;
    this.dirty = false;
  }

  render(now: number) {
    this.resize();
    if (!this.w) return;
    if (this.seenLook !== lookVersion) {
      this.seenLook = lookVersion;
      this.lookahead = look.lookahead;
      this.dirty = true;
    }
    if (this.dirty) this.buildStatic();
    const { ctx, dpr, w, hitY, pps, kb } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // bar lines and numbers
    const b0 = lowerBound(this.barTimes, now - 0.01), b1 = lowerBound(this.barTimes, now + this.lookahead);
    ctx.font = '500 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    for (let i = b0; i < b1; i++) {
      const y = Math.round(hitY - (this.barTimes[i] - now) * pps);
      ctx.fillStyle = COLORS.barLine;
      ctx.fillRect(0, y, w, 1);
      ctx.fillStyle = COLORS.barText;
      ctx.fillText(String(this.bars[i].number), 6, y - 4);
    }
    if (look.beatLines) {
      ctx.fillStyle = COLORS.beatLine;
      for (let i = Math.max(0, b0 - 1); i < b1; i++) {
        const { time, beats } = this.bars[i], end = this.bars[i].end ?? this.bars[i + 1]?.time ?? time;
        for (let k = 1; beats && k < beats; k++) {
          const t = time + ((end - time) * k) / beats;
          if (t > now) ctx.fillRect(0, Math.round(hitY - (t - now) * pps), w, 1);
        }
      }
    }

    for (const k of BATCH_KEYS) this.batches[k].n = 0;
    const sounding = this.sounding;
    sounding.clear();
    const ghostSpan = (this.kbH + 40) / pps;
    const overlay = this.mode === 'overlay';

    // target notes
    const names = this.noteNames || look.names !== 'off';
    const labels = this.labels;
    labels.length = 0;
    const [i0, i1] = visibleRange(this.starts, now, ghostSpan, this.lookahead, this.maxDur);
    for (let i = i0; i < i1; i++) {
      const n = this.notes[i];
      if (n.end < now - ghostSpan) continue;
      const x = kb.x[n.pitch], nw = kb.w[n.pitch];
      if (nw === 0) continue;
      const yTop = hitY - (n.end - now) * pps, yBot = hitY - (n.start - now) * pps;
      const missed = overlay
        ? this.verdictOf.get(n.id) === 'miss' && now >= n.start + MISS_SHOWN_AFTER
        : this.state[i] === V.miss && now >= this.stateTime[i] + MISS_SHOWN_AFTER;
      if (missed) {
        pushRect(this.batches[n.hand === 'R' ? 'gR' : 'gL'], x + 1.5, yTop, nw - 3, Math.max(3, yBot - yTop));
        continue;
      }
      if (yTop < hitY) {
        const key: BatchKey = overlay ? (n.hand === 'R' ? 'tR' : 'tL') : ((n.hand + (kb.black[n.pitch] ? 'b' : '')) as BatchKey);
        pushRect(this.batches[key], x + 1, yTop, nw - 2, Math.max(3, Math.min(yBot, hitY) - yTop));
        if (names && nw >= 14 && Math.min(yBot, hitY) - yTop >= 15) labels.push(n.pitch, x + nw / 2, Math.min(yBot, hitY) - 4);
      }
      if (!overlay && n.start <= now && n.end > now) sounding.set(n.pitch, n.hand);
    }

    // played notes (overlay): narrower and solid, coloured by verdict
    if (overlay && this.played.length) {
      const [j0, j1] = visibleRange(this.playedStarts, now, 0, this.lookahead, this.playedMaxDur);
      for (let j = j0; j < j1; j++) {
        const n = this.played[j];
        const nw = kb.w[n.pitch];
        if (nw === 0) continue;
        const yTop = hitY - (n.end - now) * pps, yBot = hitY - (n.start - now) * pps;
        if (yTop >= hitY) continue;
        const inset = nw * 0.22;
        const key: BatchKey = n.verdict === 'wrong' ? 'wrong' : n.verdict === 'good' ? (n.hand === 'R' ? 'pR' : 'pL') : n.hand === 'R' ? 'xR' : 'xL';
        pushRect(this.batches[key], kb.x[n.pitch] + inset, yTop, nw - 2 * inset, Math.max(3, Math.min(yBot, hitY) - yTop));
        if (n.start <= now && n.end > now) sounding.set(n.pitch, n.verdict === 'wrong' ? 'wrong' : n.hand);
        if (n.verdict === 'wrong' && now - n.start >= 0 && now - n.start < FLASH_S) this.drawFlashLater(n.pitch, n.start);
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, hitY);
    ctx.clip();
    for (const key of ['tR', 'tL'] as BatchKey[]) {
      const b = this.batches[key];
      if (!b.n) continue;
      tracePath(ctx, b, true);
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = COLORS[key[1] as 'R' | 'L'];
      ctx.fill();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = COLORS[key[1] as 'R' | 'L'];
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    for (const key of ['R', 'Rb', 'L', 'Lb', 'pR', 'pL', 'xR', 'xL', 'wrong'] as BatchKey[]) {
      const b = this.batches[key];
      if (!b.n) continue;
      tracePath(ctx, b, true);
      if (key === 'xR' || key === 'xL') {
        ctx.fillStyle = COLORS[key[1] as 'R' | 'L'];
        ctx.fill();
        ctx.strokeStyle = COLORS.timing;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.fillStyle = key === 'pR' ? COLORS.R : key === 'pL' ? COLORS.L : COLORS[key as 'R' | 'Rb' | 'L' | 'Lb' | 'wrong'];
        ctx.fill();
      }
    }
    if (labels.length) {
      ctx.font = '600 9px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0f1115';
      for (let k = 0; k < labels.length; k += 3) ctx.fillText(name(labels[k]), labels[k + 1], labels[k + 2]);
    }
    ctx.restore();

    // note by note: the keys to play now
    for (const [pitch, hand] of this.targets) if (!kb.black[pitch]) this.targetKey(pitch, hand);

    // keys lit by sounding notes and live presses: white keys under the black-key layer, black keys over it
    for (const [pitch, hand] of sounding) if (!kb.black[pitch]) this.lightKey(pitch, this.keyColor(hand));
    for (const [pitch, v] of this.pressed) if (!kb.black[pitch]) this.lightKey(pitch, v.verdict === 'wrong' ? COLORS.wrong : COLORS[v.hand]);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.fg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const [pitch, hand] of sounding) if (kb.black[pitch]) this.lightKey(pitch, this.keyColor(hand));
    for (const [pitch, v] of this.pressed) if (kb.black[pitch]) this.lightKey(pitch, v.verdict === 'wrong' ? COLORS.wrong : COLORS[v.hand]);
    for (const [pitch, hand] of this.targets) if (kb.black[pitch]) this.targetKey(pitch, hand);
    for (const [pitch] of this.targets) this.keyLabel(pitch);
    if (this.keyText) for (const pitch of this.capKeys) if (!this.targets.has(pitch)) this.keyCap(pitch);

    // ghosts of missed notes fall through the hit line and over the keys, at 25%
    for (const key of ['gR', 'gL'] as BatchKey[]) {
      const b = this.batches[key];
      if (!b.n) continue;
      const c = COLORS[key[1] as 'R' | 'L'];
      tracePath(ctx, b, false);
      ctx.globalAlpha = GHOST_ALPHA;
      ctx.fillStyle = c;
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.setLineDash(GHOST_DASH);
      ctx.strokeStyle = c;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash(NO_DASH);
      ctx.globalAlpha = 1;
    }

    this.drawFlashes(now);
    this.drawBursts();

    if (this.label) {
      ctx.font = '600 12px Inter, system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(242,237,228,0.6)';
      ctx.fillText(this.label, w - 10, 18);
    }
  }

  private frameFlashes: { pitch: number; t: number }[] = []; // overlay: rebuilt every frame
  private drawFlashLater(pitch: number, t: number) {
    this.frameFlashes.push({ pitch, t });
  }

  /** Wrong notes: a coral flash at the hit line, fading over 350 ms. */
  private drawFlashes(now: number) {
    let keep = 0;
    for (const f of this.flashes) {
      const age = now - f.t;
      if (age > FLASH_S) continue; // expired: drop
      this.flashes[keep++] = f;
      if (age >= 0) this.drawFlash(f.pitch, age);
    }
    this.flashes.length = keep;
    for (const f of this.frameFlashes) this.drawFlash(f.pitch, now - f.t);
    this.frameFlashes.length = 0;
  }

  private drawBursts() {
    const { ctx, kb, hitY } = this;
    const t = performance.now();
    this.bursts = this.bursts.filter((b) => t - b.at < BURST_S * 1000);
    for (const b of this.bursts) {
      const p = (t - b.at) / (BURST_S * 1000);
      const w = kb.w[b.pitch];
      if (!w) continue;
      const rise = 44 * (1 - Math.pow(1 - p, 3));
      ctx.globalAlpha = 0.7 * (1 - p) * (1 - p);
      ctx.fillStyle = COLORS[b.hand];
      ctx.fillRect(kb.x[b.pitch] + 1, hitY - rise, w - 2, rise);
    }
    ctx.globalAlpha = 1;
  }

  private drawFlash(pitch: number, age: number) {
    const { ctx, kb, hitY, kbH } = this;
    const a = 1 - age / FLASH_S;
    const x = kb.x[pitch], fw = kb.w[pitch] || kb.whiteW;
    ctx.globalAlpha = a;
    ctx.fillStyle = COLORS.wrong;
    ctx.fillRect(x - 2, hitY - 12, fw + 4, 12);
    ctx.fillRect(x, hitY, fw, kbH * (kb.black[pitch] ? 0.62 : 1));
    ctx.globalAlpha = a * 0.3;
    ctx.fillRect(x - 10, hitY - 36, fw + 20, 36);
    ctx.globalAlpha = 1;
  }

  private labels: number[] = []; // note names to draw this frame: pitch, x, y triples

  /** A key to play now: a soft fill and a glow above the hit line, pulsing gently. */
  private targetKey(pitch: number, hand: 'L' | 'R') {
    const { ctx, kb, hitY, kbH } = this;
    if (!kb.w[pitch] || this.pressed.has(pitch)) return;
    const black = kb.black[pitch] === 1;
    const pulse = look.motion ? 0.5 + 0.5 * Math.sin(performance.now() / 260) : 1;
    ctx.fillStyle = COLORS[hand];
    ctx.globalAlpha = 0.18 + 0.12 * pulse;
    ctx.fillRect(kb.x[pitch] - 2, hitY - 30, kb.w[pitch] + 4, 30);
    ctx.globalAlpha = black ? 0.75 : 0.45 + 0.15 * pulse;
    ctx.fillRect(kb.x[pitch] + 1, hitY + 2, kb.w[pitch] - 2, (black ? kbH * 0.62 : kbH) - 3);
    ctx.globalAlpha = 1;
    this.keyEdge(pitch);
  }

  /** An outline, so a lit key stands out from ivory in any colour. */
  private keyEdge(pitch: number) {
    const { ctx, kb, hitY, kbH } = this;
    ctx.strokeStyle = COLORS.ebony;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(kb.x[pitch] + 1.75, hitY + 2.75, kb.w[pitch] - 3.5, (kb.black[pitch] ? kbH * 0.62 : kbH) - 5);
  }

  /** Wrong is said with a cross as well as a colour. */
  private keyCross(pitch: number) {
    const { ctx, kb, hitY, kbH } = this;
    const r = Math.min(7, kb.w[pitch] * 0.28), x = kb.x[pitch] + kb.w[pitch] / 2, y = hitY + (kb.black[pitch] ? kbH * 0.62 : kbH) - r - 10;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r);
    ctx.lineTo(x - r, y + r);
    ctx.stroke();
  }

  private keyLabel(pitch: number) {
    const { ctx, kb, hitY, kbH } = this;
    if (!kb.w[pitch]) return;
    const black = kb.black[pitch] === 1;
    ctx.font = '600 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = black ? '#f2ede4' : '#0f1115';
    const x = kb.x[pitch] + kb.w[pitch] / 2, y = hitY + (black ? kbH * 0.62 - 8 : kbH - 20);
    ctx.fillText(name(pitch), x, y);
    this.keyCap(pitch);
  }

  /** The computer key that plays it: a keycap above the name, so the two letters cannot be mixed up. */
  private keyCap(pitch: number) {
    const { ctx, kb, hitY, kbH } = this;
    const letter = this.keyText?.(pitch);
    if (!letter || !kb.w[pitch]) return;
    const black = kb.black[pitch] === 1;
    const x = kb.x[pitch] + kb.w[pitch] / 2, y = hitY + (black ? kbH * 0.62 - 8 : kbH - 20);
    ctx.textAlign = 'center';
    ctx.fillStyle = black ? '#f2ede4' : '#0f1115';
    const s = Math.min(20, kb.w[pitch] - 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.beginPath();
    ctx.roundRect?.(x - s / 2, y - 14 - s, s, s, 4);
    ctx.stroke();
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.fillText(letter, x, y - 14 - s / 2 + 4);
  }

  private keyColor(hand: string) {
    return hand === 'wrong' ? COLORS.wrong : hand === 'L' ? COLORS.L : COLORS.R;
  }

  private lightKey(pitch: number, color: string) {
    const { ctx, kb, hitY, kbH } = this;
    if (!kb.w[pitch]) return;
    const black = kb.black[pitch] === 1;
    ctx.fillStyle = color;
    ctx.globalAlpha = black ? 0.95 : 0.8;
    ctx.fillRect(kb.x[pitch] + 1, hitY + 2, kb.w[pitch] - 2, (black ? kbH * 0.62 : kbH) - 3);
    ctx.globalAlpha = 1;
    this.keyEdge(pitch);
    if (color === COLORS.wrong) this.keyCross(pitch);
  }
}

/** Fixed-timestep loop: update() runs at a constant 120 Hz, render() once per animation frame. Rendering
 * reads the clock directly, so motion is exact at any display rate. */
export class Loop {
  readonly clock: Clock;
  stages: Stage[] = [];
  private updaters: ((t: number, dt: number) => void)[] = [];
  private running = false;
  private acc = 0;
  private last = 0;
  frames = 0;
  // whole-run histograms: frame interval in 1 ms bins (0..100), draw time in 0.1 ms bins (0..20 ms)
  frameHist = new Uint32Array(101);
  drawHist = new Uint32Array(201);
  private recent = new Float32Array(240);

  constructor(clock: Clock) {
    this.clock = clock;
  }
  resetHistograms() {
    this.frameHist.fill(0);
    this.drawHist.fill(0);
  }
  add(s: Stage) {
    this.stages.push(s);
    return s;
  }
  onUpdate(fn: (t: number, dt: number) => void): () => void {
    this.updaters.push(fn);
    return () => (this.updaters = this.updaters.filter((f) => f !== fn));
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const frame = (ts: number) => {
      if (!this.running) return;
      const dt = Math.min(250, ts - this.last);
      this.last = ts;
      this.acc += dt;
      while (this.acc >= STEP_MS) {
        const t = this.clock.now();
        for (const f of this.updaters) f(t, STEP_MS / 1000);
        this.acc -= STEP_MS;
      }
      const t0 = performance.now();
      const now = this.clock.now();
      for (const s of this.stages) s.render(now);
      const draw = performance.now() - t0;
      this.recent[this.frames % this.recent.length] = dt;
      this.frames++;
      this.frameHist[Math.min(100, Math.round(dt))]++;
      this.drawHist[Math.min(200, Math.round(draw * 10))]++;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  stop() {
    this.running = false;
  }
  /** Mean fps over the last few seconds of frames. */
  fps(): number {
    const n = Math.min(this.frames, this.recent.length);
    if (!n) return 0;
    let s = 0;
    for (let i = 0; i < n; i++) s += this.recent[i];
    return (1000 * n) / s;
  }
}
