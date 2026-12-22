// A passage drawn as a quiet piano roll: the picture on Today and on every piece in the Library.
import { useEffect, useRef, useState } from 'react';
import { api, type Roll } from './api';
import { COLORS, onStageLook, stageMotion } from './viz/visualiser';

const cache = new Map<string, Promise<Roll>>();
function load(piece: string, first: number, last: number): Promise<Roll> {
  const key = `${piece}:${first}-${last}`;
  let p = cache.get(key);
  if (!p) {
    p = api.roll(piece, first, last);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return p;
}

/** ``moving``: the music drifts by, slowly, while it is on screen (still when motion is turned down). */
export function PianoRoll({ piece, first = 1, last = 0, moving, seconds = 14 }: { piece: string; first?: number; last?: number; moving?: boolean; seconds?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [roll, setRoll] = useState<Roll | null>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const io = new IntersectionObserver((es) => setSeen(es.some((e) => e.isIntersecting)), { rootMargin: '200px' });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, []);
  const wanted = seen || roll !== null;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    load(piece, first, last).then(
      (r) => live && setRoll(r),
      () => undefined,
    );
    return () => void (live = false);
  }, [piece, first, last, wanted]);

  useEffect(() => {
    const c = ref.current!;
    if (!roll?.notes.length || !seen) return;
    const ctx = c.getContext('2d')!;
    const pitches = roll.notes.map((n) => n[2]);
    const lo = Math.min(...pitches) - 2, hi = Math.max(...pitches) + 2;
    const span = moving ? Math.min(seconds, Math.max(6, roll.duration)) : roll.duration;
    let raf = 0;
    const t0 = performance.now();
    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = c.clientWidth, h = c.clientHeight;
      if (!w || !h) return;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const loop = roll.duration + 2;
      const at = moving && stageMotion() ? ((performance.now() - t0) / 1000) * 0.5 % loop : 0;
      const rowH = Math.max(2, Math.min(9, (h * 0.86) / (hi - lo + 1)));
      const top = (h - rowH * (hi - lo + 1)) / 2;
      for (const pass of moving ? [0, 1] : [0])
        for (const [s, e, p, right] of roll.notes) {
          const x = ((s + pass * loop - at) / span) * w;
          const nw = Math.max(2, ((e - s) / span) * w - 1.5);
          if (x + nw < 0 || x > w) continue;
          ctx.globalAlpha = moving ? 0.92 : 0.85;
          ctx.fillStyle = right ? COLORS.R : COLORS.L;
          ctx.beginPath();
          ctx.roundRect(x, top + (hi - p) * rowH, nw, Math.max(2, rowH - 1), Math.min(2, rowH / 3));
          ctx.fill();
        }
      ctx.globalAlpha = 1;
    };
    const frame = () => {
      draw();
      if (moving && stageMotion()) raf = requestAnimationFrame(frame);
    };
    frame();
    const again = () => {
      cancelAnimationFrame(raf);
      frame();
    };
    const ro = new ResizeObserver(again);
    ro.observe(c);
    const off = onStageLook(again);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      off();
    };
  }, [roll, seen, moving, seconds]);
  return <canvas ref={ref} aria-hidden="true" />;
}
