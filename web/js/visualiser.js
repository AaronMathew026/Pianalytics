// Falling-notes renderer. Canvas 2D, fixed-timestep loop, no scoring logic: verdicts arrive as data
// (from the Python aligner over the WebSocket, or from a stored take) and are only drawn here.

import { keyboardLayout, lowerBound, pitchRange, visibleRange } from './layout.js';

// Right hand blue, left hand orange: distinguishable for red-green colour blindness and leaves red free
// to mean "wrong". Notes on black keys use a darker shade, as Synthesia does.
export const COLORS = {
  bg: '#0f1218', lane: '#151a22', laneBlack: '#12161d', barLine: 'rgba(255,255,255,0.07)', barText: 'rgba(255,255,255,0.32)',
  hit: '#e9eef7', R: '#4ea8f7', Rb: '#2f7fd0', L: '#f6a04d', Lb: '#cf7a2a', wrong: '#ff3b3b', timing: '#ffd34d',
  ghost: 'rgba(200,210,230,0.55)', white: '#f4f4f2', whiteEdge: '#b9bcc4', black: '#1b1d22',
};

const VERDICT = { pending: 0, good: 1, early: 2, late: 3, miss: 4 };
export const STATE = VERDICT;
const MISS_SHOWN_AFTER = 0.12; // a miss is known once the 120 ms window closes
const FLASH_S = 0.35;
const STEP_MS = 1000 / 120; // fixed update rate
const BATCH_KEYS = ['R', 'Rb', 'L', 'Lb', 'Rt', 'Lt', 'wrong', 'gR', 'gL'];
const GHOST_DASH = [4, 3], NO_DASH = [];

function pushRect(b, x, y, w, h) {
  if (b.n * 4 + 4 > b.r.length) { const r = new Float32Array(b.r.length * 2); r.set(b.r); b.r = r; }
  const o = b.n * 4; b.r[o] = x; b.r[o + 1] = y; b.r[o + 2] = w; b.r[o + 3] = h; b.n++;
}
function tracePath(ctx, b) {
  ctx.beginPath();
  const r = b.r;
  for (let i = 0, o = 0; i < b.n; i++, o += 4) ctx.rect(r[o], r[o + 1], r[o + 2], r[o + 3]);
}

/** Playback clock in timeline seconds. Driven by performance.now() so it never drifts from wall time. */
export class Clock {
  constructor() { this.rate = 1; this.playing = false; this._t = 0; this._wall = 0; this.listeners = new Set(); }
  now() { return this.playing ? this._t + ((performance.now() - this._wall) / 1000) * this.rate : this._t; }
  play() { if (!this.playing) { this._wall = performance.now(); this.playing = true; } }
  pause() { if (this.playing) { this._t = this.now(); this.playing = false; } }
  seek(t) { const back = t < this.now(); this._t = t; this._wall = performance.now(); for (const f of this.listeners) f(t, back); }
  setRate(r) { const t = this.now(); this.rate = r; this._t = t; this._wall = performance.now(); }
  /** Live mode: make now() == t at wall time `wall` (performance.now() units). */
  anchor(t, wall) { this._t = t; this._wall = wall; this.playing = true; }
}

/** One falling-notes view on one canvas. mode "target" draws the score; mode "played" draws a performance. */
export class Pane {
  constructor(canvas, { mode = 'target', label = '' } = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d', { alpha: false }); this.mode = mode; this.label = label;
    this.notes = []; this.starts = new Float64Array(0); this.maxDur = 0; this.bars = []; this.barTimes = [];
    this.state = new Uint8Array(0); this.stateTime = new Float64Array(0); this.idIndex = new Map();
    this.flashes = []; // {pitch, t}
    this.pressed = new Map(); // live: pitch -> {verdict, hand}
    this.lookahead = 3.0; // seconds of music visible above the hit line
    this.range = [48, 83];
    this.dpr = 1; this.w = 0; this.h = 0;
    this._bgDirty = true;
  }

  /** notes: [{id, pitch, start, end, hand, bar, verdict?}] sorted by start, in timeline seconds. */
  setNotes(notes, bars = [], range = null) {
    this.notes = notes;
    this.starts = Float64Array.from(notes, (n) => n.start);
    this.maxDur = notes.reduce((m, n) => Math.max(m, n.end - n.start), 0);
    this.bars = bars; this.barTimes = bars.map((b) => b.time);
    this.state = new Uint8Array(notes.length); this.stateTime = new Float64Array(notes.length);
    this.idIndex = new Map(notes.map((n, i) => [n.id, i]));
    this.range = range || pitchRange(notes.map((n) => n.pitch));
    this.flashes = []; this.pressed.clear();
    this._bgDirty = true;
  }

  resetStates() { this.state.fill(0); this.flashes = []; this.pressed.clear(); }

  setState(noteId, verdict, t) {
    const i = this.idIndex.get(noteId);
    if (i !== undefined) { this.state[i] = VERDICT[verdict] ?? 0; this.stateTime[i] = t; }
  }

  flash(pitch, t) { this.flashes.push({ pitch, t }); }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // cap DPR: 4K screens do not need 4x fill
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (cw === 0 || ch === 0) return;
    if (cw !== this.w || ch !== this.h || dpr !== this.dpr) {
      this.w = cw; this.h = ch; this.dpr = dpr;
      this.canvas.width = Math.round(cw * dpr); this.canvas.height = Math.round(ch * dpr);
      this._bgDirty = true;
    }
  }

  _buildStatic() {
    const { w, h, dpr } = this;
    this.kbH = Math.round(Math.min(130, Math.max(60, h * 0.17)));
    this.hitY = h - this.kbH;
    this.pps = this.hitY / this.lookahead;
    this.kb = keyboardLayout(this.range[0], this.range[1], w);
    const mk = () => { const c = document.createElement('canvas'); c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); const x = c.getContext('2d'); x.scale(dpr, dpr); return [c, x]; };
    // background: lanes + white keys
    const [bg, b] = mk();
    b.fillStyle = COLORS.bg; b.fillRect(0, 0, w, h);
    const { lo, hi, x, w: kw, black } = this.kb;
    for (let p = lo; p <= hi; p++) {
      if (black[p]) continue;
      b.fillStyle = (p % 12 === 0) ? '#18202b' : COLORS.lane;
      b.fillRect(x[p] + 0.5, 0, kw[p] - 1, this.hitY);
      b.fillStyle = COLORS.white; b.fillRect(x[p] + 0.5, this.hitY, kw[p] - 1, this.kbH);
      b.fillStyle = COLORS.whiteEdge; b.fillRect(x[p] + kw[p] - 1, this.hitY, 1, this.kbH);
    }
    b.fillStyle = 'rgba(0,0,0,0.25)';
    for (let p = lo; p <= hi; p++) if (black[p]) b.fillRect(x[p], 0, kw[p], this.hitY);
    b.fillStyle = 'rgba(0,0,0,0.55)'; b.font = '10px system-ui, sans-serif'; b.textAlign = 'center';
    for (let p = lo; p <= hi; p++) if (p % 12 === 0) b.fillText(`C${p / 12 - 1}`, x[p] + kw[p] / 2, h - 6);
    // black keys on their own transparent layer, drawn over white-key highlights
    const [bk, k] = mk();
    for (let p = lo; p <= hi; p++) if (black[p]) { k.fillStyle = COLORS.black; k.fillRect(x[p], this.hitY, kw[p], this.kbH * 0.62); }
    this.bg = bg; this.blackLayer = bk; this._bgDirty = false;
  }

  render(now) {
    this.resize();
    if (!this.w) return;
    if (this._bgDirty) this._buildStatic();
    const { ctx, dpr, w, h, hitY, pps, kb, notes, starts, state, stateTime } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // bar lines
    ctx.fillStyle = COLORS.barLine;
    const b0 = lowerBound(this.barTimes, now - 0.01), b1 = lowerBound(this.barTimes, now + this.lookahead);
    ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'left';
    for (let i = b0; i < b1; i++) {
      const y = hitY - (this.barTimes[i] - now) * pps;
      ctx.fillStyle = COLORS.barLine; ctx.fillRect(0, y, w, 1);
      ctx.fillStyle = COLORS.barText; ctx.fillText(String(this.bars[i].number), 4, y - 3);
    }

    // notes, batched into one path per style; above the hit line only (clipped), ghosts drawn after
    const ghostSpan = (this.kbH + 40) / pps;
    const [i0, i1] = visibleRange(starts, now, ghostSpan, this.lookahead, this.maxDur);
    // per-style rectangle batches in preallocated typed arrays: no per-frame garbage
    const batches = this._batches || (this._batches = Object.fromEntries(BATCH_KEYS.map((k) => [k, { n: 0, r: new Float32Array(4 * 1024) }])));
    for (const k of BATCH_KEYS) batches[k].n = 0;
    const P = (key) => batches[key];
    const sounding = this._sounding || (this._sounding = new Map());
    sounding.clear();
    const played = this.mode === 'played';
    for (let i = i0; i < i1; i++) {
      const n = notes[i];
      if (n.end < now - ghostSpan) continue;
      const x = kb.x[n.pitch], nw = kb.w[n.pitch];
      if (nw === 0) continue;
      const yTop = hitY - (n.end - now) * pps, yBot = hitY - (n.start - now) * pps;
      const isBlackKey = kb.black[n.pitch] === 1;
      let style;
      if (played) {
        style = n.verdict === 'wrong' ? 'wrong' : (n.verdict === 'early' || n.verdict === 'late') ? `${n.hand}t` : (isBlackKey ? `${n.hand}b` : n.hand);
      } else {
        const missKnown = state[i] === VERDICT.miss && now >= stateTime[i] + MISS_SHOWN_AFTER;
        style = missKnown ? `g${n.hand}` : (isBlackKey ? `${n.hand}b` : n.hand);
      }
      const ghost = style === 'gR' || style === 'gL';
      if (ghost) {
        pushRect(P(style), x + 1.5, yTop, nw - 3, Math.max(3, yBot - yTop));
      } else if (yTop < hitY) {
        const bot = Math.min(yBot, hitY);
        pushRect(P(style), x + 1, yTop, nw - 2, Math.max(3, bot - yTop));
      }
      if (n.start <= now && n.end > now && !ghost) sounding.set(n.pitch, style);
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, hitY); ctx.clip();
    for (const key of ['R', 'Rb', 'L', 'Lb', 'Rt', 'Lt', 'wrong']) {
      const b = batches[key]; if (!b.n) continue;
      tracePath(ctx, b);
      if (key === 'Rt' || key === 'Lt') {
        ctx.globalAlpha = 0.6; ctx.fillStyle = COLORS[key[0]]; ctx.fill(); ctx.globalAlpha = 1;
        ctx.strokeStyle = COLORS.timing; ctx.lineWidth = 2; ctx.stroke();
      } else { ctx.fillStyle = COLORS[key]; ctx.fill(); }
    }
    ctx.restore();

    // key highlights: sounding target notes (or played notes) light their keys, then live presses
    for (const [pitch, style] of sounding) this._lightKey(pitch, this._keyColor(style), false);
    for (const [pitch, v] of this.pressed) this._lightKey(pitch, v.verdict === 'wrong' ? COLORS.wrong : COLORS[v.hand] || COLORS.R, false);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.blackLayer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const [pitch, style] of sounding) if (kb.black[pitch]) this._lightKey(pitch, this._keyColor(style), true);
    for (const [pitch, v] of this.pressed) if (kb.black[pitch]) this._lightKey(pitch, v.verdict === 'wrong' ? COLORS.wrong : COLORS[v.hand] || COLORS.R, true);

    // ghosts pass through the hit line and over the keyboard
    for (const key of ['gR', 'gL']) {
      const b = batches[key]; if (!b.n) continue;
      tracePath(ctx, b);
      ctx.globalAlpha = 0.28; ctx.fillStyle = COLORS[key[1]]; ctx.fill(); ctx.globalAlpha = 1;
      ctx.setLineDash(GHOST_DASH); ctx.strokeStyle = COLORS[key[1]]; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash(NO_DASH);
    }

    // hit line
    ctx.fillStyle = COLORS.hit; ctx.fillRect(0, hitY - 1, w, 2);

    // wrong-note flashes at the hit line
    if (this.flashes.length) {
      let keep = 0;
      for (const f of this.flashes) {
        const age = now - f.t;
        if (age < 0) { this.flashes[keep++] = f; continue; }
        if (age > FLASH_S) continue;
        this.flashes[keep++] = f;
        const a = 1 - age / FLASH_S;
        const x = kb.x[f.pitch], fw = kb.w[f.pitch] || kb.whiteW;
        ctx.globalAlpha = a;
        ctx.fillStyle = COLORS.wrong;
        ctx.fillRect(x - 3, hitY - 14, fw + 6, 14);
        ctx.fillRect(x, hitY, fw, this.kbH * (kb.black[f.pitch] ? 0.62 : 1));
        ctx.globalAlpha = a * 0.35;
        ctx.fillRect(x - 10, hitY - 40, fw + 20, 40);
        ctx.globalAlpha = 1;
      }
      this.flashes.length = keep;
    }

    if (this.label) {
      ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillText(this.label, w - 8, 16);
    }
  }

  _keyColor(style) { return style === 'wrong' ? COLORS.wrong : COLORS[style[0]] || COLORS.R; }

  _lightKey(pitch, color, blackPass) {
    const { ctx, kb, hitY, kbH } = this;
    if (!kb.w[pitch] || (kb.black[pitch] === 1) !== blackPass) return;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(kb.x[pitch] + 1, hitY + 1, kb.w[pitch] - 2, (blackPass ? kbH * 0.62 : kbH) - 2);
    ctx.globalAlpha = 1;
  }
}

/** Fixed-timestep loop: update() runs at a constant 120 Hz (event application, effects), render() once
 * per animation frame. Rendering reads the clock directly, so motion is exact at any display rate. */
export class Loop {
  constructor(clock) {
    this.clock = clock; this.panes = []; this.updaters = []; this.running = false;
    this._acc = 0; this._last = 0;
    this.frameMs = new Float32Array(600); this.drawMs = new Float32Array(600); this.frames = 0;
    // whole-run histograms: frame interval in 1 ms bins (0..100), draw time in 0.1 ms bins (0..20 ms)
    this.frameHist = new Uint32Array(101); this.drawHist = new Uint32Array(201);
  }
  resetHistograms() { this.frameHist.fill(0); this.drawHist.fill(0); }
  add(pane) { this.panes.push(pane); return pane; }
  onUpdate(fn) { this.updaters.push(fn); }
  start() {
    if (this.running) return;
    this.running = true; this._last = performance.now();
    const frame = (ts) => {
      if (!this.running) return;
      const dt = Math.min(250, ts - this._last); this._last = ts;
      this._acc += dt;
      while (this._acc >= STEP_MS) { const t = this.clock.now(); for (const f of this.updaters) f(t, STEP_MS / 1000); this._acc -= STEP_MS; }
      const t0 = performance.now();
      const now = this.clock.now();
      for (const p of this.panes) p.render(now);
      const i = this.frames % 600, draw = performance.now() - t0;
      this.frameMs[i] = dt; this.drawMs[i] = draw; this.frames++;
      this.frameHist[Math.min(100, Math.round(dt))]++; this.drawHist[Math.min(200, Math.round(draw * 10))]++;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  stop() { this.running = false; }
  stats() {
    const n = Math.min(this.frames, 600);
    const fm = Array.from(this.frameMs.slice(0, n)).sort((a, b) => a - b);
    const dm = Array.from(this.drawMs.slice(0, n)).sort((a, b) => a - b);
    const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))] : 0);
    const mean = fm.length ? fm.reduce((s, x) => s + x, 0) / fm.length : 0;
    return { frames: this.frames, fps: mean ? 1000 / mean : 0, frame_p50: q(fm, 0.5), frame_p95: q(fm, 0.95), frame_max: fm[fm.length - 1] || 0,
      draw_p50: q(dm, 0.5), draw_p95: q(dm, 0.95), draw_max: dm[dm.length - 1] || 0 };
  }
}

/** Replays timed verdict events (from a stored take) into panes as the clock passes them. Seeking
 * backwards rebuilds states from the start, so scrubbing works in both directions. */
export class TakePlayer {
  constructor(clock, events, apply, reset) {
    this.events = events.slice().sort((a, b) => a.t - b.t); this.apply = apply; this.reset = reset; this.i = 0;
    clock.listeners.add((t, back) => { if (back) { this.reset(); this.i = 0; } this.update(t); });
  }
  update(now) { while (this.i < this.events.length && this.events[this.i].t <= now) this.apply(this.events[this.i++]); }
}
