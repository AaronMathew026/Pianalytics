import { Check, ChevronDown, ChevronLeft, ChevronUp, FileQuestion, WifiOff, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NOT_ANSWERING, type ProfileLook, type SectionProgress } from './api';
import { STATUS_LABEL } from './format';
import { contrast } from './prefs';
import { dialogs, goBack, previousRoute, type Route } from './router';

// -- data loading -------------------------------------------------------------------------------------------
/** Load on mount and whenever `deps` change. An answer to an earlier question is dropped. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const asked = useRef(0);
  const reload = useCallback(() => {
    const n = ++asked.current;
    loadRef.current().then(
      (d) => {
        if (n !== asked.current) return;
        setData(d);
        setError(null);
      },
      (e: Error) => n === asked.current && setError(e.message),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  const loaded = useRef(reload);
  useEffect(() => {
    if (loaded.current !== reload) {
      loaded.current = reload;
      setData(null); // something else was asked for: the old answer does not stand in for it
      setError(null);
    }
    reload();
    return () => void asked.current++;
  }, [reload]);
  return { data, error, reload, setData };
}

/** Re-run ``fn`` every ``ms`` while ``active`` is true and the page can be seen. */
export function usePoll(fn: () => void, ms: number, active: boolean) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => document.visibilityState !== 'hidden' && ref.current(), ms);
    return () => window.clearInterval(t);
  }, [ms, active]);
}

/** Run something that saves, and say so if it fails. True if it worked. */
export async function attempt(work: () => Promise<unknown>, failed = 'That did not work'): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (e) {
    toast(e instanceof Error && e.message ? `${failed}: ${e.message}` : failed, true);
    return false;
  }
}

// -- toast --------------------------------------------------------------------------------------------------
type Action = { label: string; run: () => void };
type ToastMsg = { text: string; error?: boolean; action?: Action; id: number };
const listeners = new Set<(t: ToastMsg | null) => void>();
let toastId = 0;
export function toast(text: string, error = false, action?: Action) {
  const msg = { text, error, action, id: ++toastId };
  listeners.forEach((l) => l(msg));
  window.setTimeout(() => msg.id === toastId && listeners.forEach((l) => l(null)), error || action ? 7000 : 3500);
}
export function ToastHost() {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  useEffect(() => {
    listeners.add(setMsg);
    return () => void listeners.delete(setMsg);
  }, []);
  // over an open dialog too: a popover is drawn above it, and what is said is also said inside it, where a screen
  // reader is listening
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (msg) box.current?.showPopover?.();
  }, [msg]);
  const inside = msg && [...document.querySelectorAll('dialog[open]')].pop();
  return (
    <div role="status" aria-live="polite">
      {inside &&
        createPortal(
          <span className="sr-only" role="alert">
            {msg.text}
          </span>,
          inside,
        )}
      {msg && (
        <div className={`toast row${msg.error ? ' error' : ''}`} key={msg.id} ref={box} popover="manual">
          <span>{msg.text}</span>
          {msg.action && (
            <button type="button" className="btn ghost small" onClick={() => (msg.action!.run(), setMsg(null))}>
              {msg.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// -- small pieces -------------------------------------------------------------------------------------------
export function Empty({ icon: Icon, title, children, action }: { icon?: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="panel empty">
      {Icon && <Icon />}
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function LoadError({ error, retry }: { error: string; retry: () => void }) {
  const offline = error === NOT_ANSWERING;
  const again = useRef(retry);
  again.current = retry;
  // comes back by itself once the app is running again
  useEffect(() => {
    if (!offline) return;
    const t = window.setInterval(() => again.current(), 4000);
    return () => window.clearInterval(t);
  }, [offline]);
  if (error === 'no such piece')
    return (
      <Empty icon={FileQuestion} title="That piece is not in your library" action={<a className="btn primary" href="#/library">Open the Library</a>}>
        It may have been deleted, or added on another device that has not synced yet.
      </Empty>
    );
  return (
    <Empty icon={WifiOff} title={offline ? 'Pianalytics is not running' : 'This could not be loaded'} action={<button className="btn" onClick={retry}>Try again</button>}>
      {offline ? 'The page is open but the app behind it has stopped. Start Pianalytics again, then try once more.' : error}
    </Empty>
  );
}

/** A page that is still loading: quiet for a moment, then says so. */
export function Loading() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setLate(true), 600);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="page muted" aria-busy="true">
      {late && <p role="status">Loading</p>}
    </div>
  );
}

export function PageHead({ title, children, actions }: { title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="grow">
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="row wrap">{actions}</div>}
    </div>
  );
}

export function Switch({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; id?: string }) {
  return (
    <label className="switch">
      <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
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

/** Things that can be shown or not, and put in order. */
export function Order<T extends string>({ label, items, value, onChange }: { label: string; items: [T, string][]; value: T[]; onChange: (v: T[]) => void }) {
  const names = new Map(items);
  const shown = value.filter((v) => names.has(v));
  const rows = [...shown, ...items.map(([v]) => v).filter((v) => !shown.includes(v))];
  const move = (i: number, by: number) => {
    const next = [...shown];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <ul className="order" aria-label={label}>
      {rows.map((v, i) => {
        const on = i < shown.length, name = names.get(v)!;
        return (
          <li key={v}>
            <Switch checked={on} onChange={(x) => onChange(x ? [...shown, v] : shown.filter((s) => s !== v))} label={<span className="grow">{name}</span>} />
            <button type="button" className="btn ghost small icon" aria-label={`${name}: move up`} disabled={!on || i === 0} onClick={() => move(i, -1)}>
              <ChevronUp />
            </button>
            <button type="button" className="btn ghost small icon" aria-label={`${name}: move down`} disabled={!on || i >= shown.length - 1} onClick={() => move(i, 1)}>
              <ChevronDown />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** How full a key is at a tempo rung: a section just begun at 50% is not half done. */
const rungFill = (rung: number) => 12 + ((Math.max(50, rung) - 50) / 50) * 70;
/** A piece's progress as piano keys: one white key per section, as wide as its bars, coloured by status. */
export function SectionStrip({ sections, tall }: { sections: SectionProgress[]; tall?: boolean }) {
  const done = sections.filter((s) => s.status === 'mastered' || s.status === 'retained').length;
  return (
    <div className={`keys-strip${tall ? ' tall' : ''}${sections.length > 60 ? ' many' : ''}`} role="img" aria-label={`${done} of ${sections.length} sections mastered`}>
      {sections.map((s) => (
        <i
          key={s.id}
          className={s.status}
          style={{ flex: s.last_bar - s.first_bar + 1, '--rung': `${rungFill(s.rung)}%` } as React.CSSProperties}
          title={`Section ${s.id.slice(1)}, bars ${s.first_bar}–${s.last_bar}: ${STATUS_LABEL[s.status].toLowerCase()}${s.status === 'learning' ? ` at ${s.rung}%` : ''}`}
        />
      ))}
    </div>
  );
}

export function Difficulty({ n, of = 5 }: { n: number; of?: number }) {
  return (
    <span className="dots" role="img" aria-label={`Difficulty ${n} of ${of}`}>
      {Array.from({ length: of }, (_, i) => (
        <i key={i} className={i < n ? 'on' : ''} />
      ))}
    </span>
  );
}

export function StepMark({ done, n }: { done: boolean; n: ReactNode }) {
  return <span className="step-mark">{done ? <Check aria-label="done" /> : n}</span>;
}

/** ``look``: the shape, ring and mark the person chose (their own avatar only). */
export function Avatar({ name, image, size, look = {} }: { name: string; image?: string | null; size?: number; look?: ProfileLook }) {
  const ring = look.ring && look.ring !== 'none' ? { '--ring': look.ring_colour ?? 'var(--accent)' } : {};
  const mark = !image && look.mark_colour ? { background: look.mark_colour, color: contrast(look.mark_colour, '#141517') >= 4.5 ? '#141517' : '#ffffff' } : {};
  return (
    <span className={`avatar ${look.shape ?? 'circle'} ring-${look.ring ?? 'none'}`} style={{ ...(size ? { width: size, height: size } : {}), ...ring, ...mark } as React.CSSProperties} aria-hidden="true">
      {image ? <img src={image} alt="" /> : look.mark || (Array.from(name.trim())[0] ?? '♪').toUpperCase()}
    </span>
  );
}

export function Bar({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <div className="xpbar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
      <span style={{ width: `${v * 100}%` }} />
    </div>
  );
}

// -- navigation ---------------------------------------------------------------------------------------------
const BACK_LABEL: Record<Route['screen'], string> = {
  home: 'Today',
  library: 'Library',
  piece: 'Course',
  learn: 'Lesson',
  play: 'Player',
  skills: 'Exercises',
  progress: 'Progress',
  community: 'Community',
  profile: 'Profile',
  settings: 'Settings',
};

/** To where the person came from in this tab, else to the screen's parent. */
export function BackButton({ fallback, fallbackLabel }: { fallback: string; fallbackLabel: string }) {
  const prev = previousRoute();
  return (
    <button type="button" className="back" onClick={() => goBack(fallback)} title="Back (Alt+←)">
      <ChevronLeft aria-hidden="true" />
      {prev ? BACK_LABEL[prev.screen] : fallbackLabel}
    </button>
  );
}

/** A modal dialog on the native <dialog> element: focus is trapped and given back, Escape closes it. */
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOn = useRef<EventTarget | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const heading = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (!open) return;
    const back = () => closeRef.current();
    dialogs.push(back);
    return () => void dialogs.splice(dialogs.indexOf(back), 1);
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`modal${wide ? ' wide' : ''}`}
      aria-labelledby={heading}
      onCancel={(e) => {
        if (e.target !== ref.current) return; // a file picker inside was cancelled
        e.preventDefault(); // the owner decides (it may be busy)
        onClose();
      }}
      onClose={() => {
        // the browser closes it itself on a second Escape: agree, or put it back if the owner is busy
        if (!openRef.current) return;
        onClose();
        window.setTimeout(() => openRef.current && ref.current && !ref.current.open && ref.current.showModal());
      }}
      onPointerDown={(e) => void (pressedOn.current = e.target)}
      onClick={(e) => e.target === ref.current && pressedOn.current === ref.current && onClose()}
    >
      {open && (
        <div className="modal-body">
          <div className="modal-head">
            <h2 id={heading}>{title}</h2>
            <button type="button" className="btn ghost small icon" onClick={onClose} aria-label="Close">
              <X />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Asks before something that cannot be undone. */
export function Confirm({ open, title, children, action, onConfirm, onClose }: { open: boolean; title: string; children: ReactNode; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <p className="muted">{children}</p>
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn danger" onClick={onConfirm}>
          {action}
        </button>
      </div>
    </Modal>
  );
}

/** A button that opens a short list of actions. */
export function Menu({ label, icon: Icon, children }: { label: string; icon: LucideIcon; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('.menu-list > *')?.focus();
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('.menu-list > *') ?? [])];
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') {
        setOpen(false);
        ref.current?.querySelector('button')?.focus();
      } else if (e.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
      else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length]?.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref} onBlur={(e) => open && e.relatedTarget && !ref.current?.contains(e.relatedTarget) && setOpen(false)}>
      <button type="button" className="btn ghost small icon" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon />
      </button>
      {open && (
        <div
          className="menu-list"
          onClickCapture={() => ref.current?.querySelector('button')?.focus()} // a dialog it opens gives the focus back to here
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** Keyboard hint, e.g. <Kbd>Enter</Kbd>. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
