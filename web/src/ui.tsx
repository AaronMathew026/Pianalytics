import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SectionProgress } from './api';
import { STATUS_LABEL } from './format';

// -- data loading -------------------------------------------------------------------------------------------
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(() => {
    loadRef.current().then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

/** Re-run ``fn`` every ``ms`` while ``active`` is true. */
export function usePoll(fn: () => void, ms: number, active: boolean) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => ref.current(), ms);
    return () => window.clearInterval(t);
  }, [ms, active]);
}

// -- toast --------------------------------------------------------------------------------------------------
type ToastMsg = { text: string; error?: boolean; id: number };
const listeners = new Set<(t: ToastMsg | null) => void>();
let toastId = 0;
export function toast(text: string, error = false) {
  const msg = { text, error, id: ++toastId };
  listeners.forEach((l) => l(msg));
  window.setTimeout(() => listeners.forEach((l) => l(null)), error ? 6000 : 3200);
}
export function ToastHost() {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  useEffect(() => {
    const l = (t: ToastMsg | null) => setMsg((cur) => (t === null && cur && cur.id !== toastId ? cur : t));
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return msg ? (
    <div className={`toast${msg.error ? ' error' : ''}`} role="status" aria-live="polite">
      {msg.text}
    </div>
  ) : null;
}

// -- small pieces -------------------------------------------------------------------------------------------
export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="panel empty">
      <div className="staff" aria-hidden="true" />
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="panel empty">
      <h2>Could not reach the Pianalytics server</h2>
      <p>{error}. Is it running? Start it with run.sh or run.ps1.</p>
      <button className="btn" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

export function Switch({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; id?: string }) {
  return (
    <label className="switch">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden="true" />
      {label}
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Per-section progress: one segment per section, as wide as its bars, coloured by status. */
export function SectionStrip({ sections, tall }: { sections: SectionProgress[]; tall?: boolean }) {
  return (
    <div className={`strip${tall ? ' tall' : ''}`} role="img" aria-label={sections.map((s) => `${s.id} ${s.status}`).join(', ')}>
      {sections.map((s) => (
        <i key={s.id} className={s.status} style={{ flex: s.last_bar - s.first_bar + 1 }} title={`${s.id} · bars ${s.first_bar}–${s.last_bar} · ${STATUS_LABEL[s.status]}`} />
      ))}
    </div>
  );
}

export function StatusBadge({ s }: { s: SectionProgress }) {
  const tone = s.status === 'mastered' || s.status === 'retained' ? 'sage' : s.status === 'learning' ? 'brass' : '';
  return <span className={`badge ${tone}`}>{s.status === 'learning' ? `Learning · ${s.rung}%` : STATUS_LABEL[s.status]}</span>;
}

export function Difficulty({ n }: { n: number }) {
  return (
    <span aria-label={`difficulty ${n} of 5`} style={{ letterSpacing: 2, fontSize: 10 }}>
      <span style={{ color: 'var(--brass)' }}>{'●'.repeat(n)}</span>
      <span style={{ color: 'var(--hairline)' }}>{'●'.repeat(5 - n)}</span>
    </span>
  );
}
