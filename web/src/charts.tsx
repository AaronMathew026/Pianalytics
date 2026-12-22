// The two pictures on Progress: a year of days, and how accurate the playing has been. Each has a table to read instead.
import { useEffect, useRef, useState } from 'react';
import type { Day, Progress } from './api';
import { asLocal, fmtDay, fmtMinutes, fmtPercent, localDay, plural } from './format';

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, set] = useState(0);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => set(e.contentRect.width));
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}
interface Tip {
  x: number;
  y: number;
  text: string;
}

const CELL = 12, STEP = 15;
/** Minutes practised, one square a day, weeks as columns. As many weeks as fit, the latest at the right. */
export function Calendar({ days, today }: { days: Day[]; today: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const [focus, setFocus] = useState(today);
  const by = new Map(days.map((d) => [d.day, d]));
  const weeks = Math.max(8, Math.min(53, Math.floor((width - 28) / STEP)));
  const end = asLocal(today);
  const start = new Date(end);
  start.setDate(end.getDate() - ((end.getDay() + 6) % 7) - (weeks - 1) * 7);
  const cells = Array.from({ length: weeks * 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return { day: localDay(d), date: d, x: 28 + Math.floor(i / 7) * STEP, y: 20 + (i % 7) * STEP };
  }).filter((c) => c.day <= today);
  const level = (d?: Day) => (!d || (!d.seconds && !d.sessions) ? 0 : d.seconds < 300 ? 1 : d.seconds < 900 ? 2 : d.seconds < 1800 ? 3 : 4);
  const text = (day: string) => ((d) => `${fmtDay(day)}: ${d?.seconds ? fmtMinutes(d.seconds) : d?.sessions ? 'under a minute' : 'no practice'}`)(by.get(day));
  const months = cells.filter((c, i) => i % 7 === 0 && c.date.getDate() <= 7);
  const move = (from: string, by_: number) => {
    const d = asLocal(from);
    d.setDate(d.getDate() + by_);
    const to = localDay(d);
    if (!cells.some((c) => c.day === to)) return;
    setFocus(to);
    ref.current?.querySelector<SVGElement>(`[data-day="${to}"]`)?.focus();
  };
  return (
    <div className="chart calendar" ref={ref} onPointerLeave={() => setTip(null)}>
      {width > 0 && (
        <svg width={28 + weeks * STEP} height={20 + 7 * STEP} style={{ width: 28 + weeks * STEP }} role="grid" aria-label="Practice by day">
          {months.map((c) => (
            <text key={c.day} x={c.x} y={10}>
              {c.date.toLocaleDateString('en-GB', { month: 'short' })}
            </text>
          ))}
          {['Mon', '', 'Wed', '', 'Fri', '', ''].map((d, i) => d && <text key={i} x={0} y={20 + i * STEP + 10}>{d}</text>)}
          {cells.map((c) => (
            <rect
              key={c.day}
              data-day={c.day}
              x={c.x}
              y={c.y}
              width={CELL}
              height={CELL}
              rx={3}
              className={`day l${level(by.get(c.day))}`}
              role="gridcell"
              aria-label={text(c.day)}
              tabIndex={c.day === focus ? 0 : -1}
              onPointerEnter={() => setTip({ x: c.x + CELL / 2, y: c.y, text: text(c.day) })}
              onFocus={() => setTip({ x: c.x + CELL / 2, y: c.y, text: text(c.day) })}
              onBlur={() => setTip(null)}
              onKeyDown={(e) => {
                const by_ = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[e.key];
                if (by_) (e.preventDefault(), move(c.day, by_));
              }}
            />
          ))}
        </svg>
      )}
      {tip && (
        <div className="tooltip" style={{ left: Math.max(70, Math.min(width - 70, tip.x)), top: tip.y, transform: tip.y < 36 ? 'translate(-50%, 22px)' : undefined }}>
          {tip.text}
        </div>
      )}
    </div>
  );
}
export function CalendarKey() {
  return (
    <span className="small faint row" style={{ gap: 4 }}>
      Less
      <svg width={5 * STEP} height={CELL} aria-hidden="true">
        {[0, 1, 2, 3, 4].map((l) => (
          <rect key={l} x={l * STEP} width={CELL} height={CELL} rx={3} className={`day l${l}`} />
        ))}
      </svg>
      More
    </span>
  );
}

/** Notes hit, day by day: one line, 0 to 100% cut to where the data is. */
export function AccuracyChart({ points }: { points: Progress['accuracy'] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const H = 180, L = 36, R = 44, T = 12, B = 24;
  const low = Math.max(0, Math.min(0.8, Math.floor(Math.min(...points.map((p) => p.accuracy)) * 10) / 10));
  const time = (day: string) => asLocal(day).getTime();
  const t0 = time(points[0].day), t1 = Math.max(t0 + 1, time(points[points.length - 1].day));
  const x = (day: string) => L + ((time(day) - t0) / (t1 - t0)) * (width - L - R);
  const y = (v: number) => T + (1 - (v - low) / (1 - low)) * (H - T - B);
  const last = points[points.length - 1];
  const near = (px: number) => points.reduce((best, p, i) => (Math.abs(x(p.day) - px) < Math.abs(x(points[best].day) - px) ? i : best), 0);
  const p = at === null ? null : points[at];
  return (
    <div
      className="chart"
      ref={ref}
      tabIndex={0}
      role="img"
      aria-label={`Notes hit, ${fmtDay(points[0].day)} to ${fmtDay(last.day)}: from ${fmtPercent(points[0].accuracy)} to ${fmtPercent(last.accuracy)}. Left and right arrows move through the days.`}
      onPointerMove={(e) => setAt(near(e.clientX - ref.current!.getBoundingClientRect().left))}
      onPointerLeave={() => setAt(null)}
      onBlur={() => setAt(null)}
      onKeyDown={(e) => {
        const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (by) (e.preventDefault(), setAt((i) => Math.max(0, Math.min(points.length - 1, (i ?? points.length - 1) + (i === null ? 0 : by)))));
      }}
    >
      {width > 0 && (
        <svg height={H}>
          {[low, (low + 1) / 2, 1].map((v) => (
            <g key={v}>
              <line x1={L} x2={width - R} y1={y(v)} y2={y(v)} className="gridline" />
              <text x={0} y={y(v) + 4}>
                {fmtPercent(v)}
              </text>
            </g>
          ))}
          <text x={L} y={H - 4}>
            {fmtDay(points[0].day)}
          </text>
          <text x={width - R} y={H - 4} textAnchor="end">
            {fmtDay(last.day)}
          </text>
          <polyline points={points.map((q) => `${x(q.day)},${y(q.accuracy)}`).join(' ')} className="line" />
          <circle cx={x(last.day)} cy={y(last.accuracy)} r={4} className="end" />
          <text x={x(last.day) + 8} y={y(last.accuracy) + 4} className="value">
            {fmtPercent(last.accuracy)}
          </text>
          {p && (
            <>
              <line x1={x(p.day)} x2={x(p.day)} y1={T} y2={H - B} className="cross" />
              <circle cx={x(p.day)} cy={y(p.accuracy)} r={5} className="end" />
            </>
          )}
        </svg>
      )}
      {p && (
        <div className="tooltip" role="status" style={{ left: Math.max(80, Math.min(width - 80, x(p.day))), top: y(p.accuracy) }}>
          {fmtDay(p.day)}: {fmtPercent(p.accuracy)} in {plural(p.takes, 'take')}
        </div>
      )}
    </div>
  );
}
