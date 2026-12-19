import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Transport } from './transport';

export function fmtClock(s: number): string {
  const t = Math.max(0, s);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
}

const Icon = ({ d }: { d: string }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <path d={d} />
  </svg>
);
const RESTART = 'M3 3h2v10H3zM13 3v10L6 8z';
const BACK = 'M8 3v10L1 8zM15 3v10L8 8z';
const FORWARD = 'M1 3l7 5-7 5zM8 3l7 5-7 5z';

export interface PlayBarProps {
  transport: Transport;
  playing: boolean;
  onToggle: () => void;
  /** where a scrub, a skip or restart goes; the transport's own seek if left out */
  onSeek?: (t: number) => void;
  /** false while scrubbing would spoil something (a scored take is running) */
  canSeek?: boolean;
  seekHint?: string;
  /** what play does, e.g. "Listen" */
  playLabel?: string;
  pauseLabel?: string;
  /** a word on what the bar is showing, at its right end */
  note?: ReactNode;
  /** ← / → skip 5 seconds, Home restarts (Space is the step's own) */
  keys?: boolean;
}

/**
 * The play bar at the top of the falling notes: restart, back 5 s, play / pause, forward 5 s, and a scrub bar
 * with the time. Used by the player and by every lesson step.
 */
export function PlayBar({ transport, playing, onToggle, onSeek, canSeek = true, seekHint, playLabel = 'Play', pauseLabel = 'Pause', note, keys }: PlayBarProps) {
  const [now, setNow] = useState(() => transport.clock.now());
  const [dur, setDur] = useState(() => transport.duration);
  const dragging = useRef(false);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (ts: number) => {
      if (ts - last > 80 && !dragging.current) {
        last = ts;
        setNow(transport.clock.now());
        setDur(transport.duration);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [transport]);

  const seek = (t: number) => {
    const to = Math.max(0, Math.min(transport.duration, t));
    if (onSeek) onSeek(to);
    else transport.seek(to);
    setNow(to);
  };

  const ref = useRef({ seek, canSeek });
  ref.current = { seek, canSeek };
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (!ref.current.canSeek || document.querySelector('dialog[open]') || (e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'ArrowLeft') ref.current.seek(transport.clock.now() - 5);
      else if (e.code === 'ArrowRight') ref.current.seek(transport.clock.now() + 5);
      else if (e.code === 'Home') ref.current.seek(0);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, transport]);

  const hint = canSeek ? undefined : seekHint;
  return (
    <div className="transport playbar" role="group" aria-label="Playback">
      <button type="button" className="btn ghost small icon" onClick={() => seek(0)} disabled={!canSeek} title={hint ?? 'Back to the start (Home)'} aria-label="Back to the start">
        <Icon d={RESTART} />
      </button>
      <button type="button" className="btn ghost small icon" onClick={() => seek(transport.clock.now() - 5)} disabled={!canSeek} title={hint ?? 'Back 5 seconds (←)'} aria-label="Back 5 seconds">
        <Icon d={BACK} />5
      </button>
      <button type="button" className="btn primary play" onClick={onToggle} aria-label={playing ? pauseLabel : playLabel} title={`${playing ? pauseLabel : playLabel} (Space)`}>
        {playing ? `❚❚ ${pauseLabel}` : `▶ ${playLabel}`}
      </button>
      <button type="button" className="btn ghost small icon" onClick={() => seek(transport.clock.now() + 5)} disabled={!canSeek} title={hint ?? 'Forward 5 seconds (→)'} aria-label="Forward 5 seconds">
        5<Icon d={FORWARD} />
      </button>
      <input
        className="scrub"
        type="range"
        min={0}
        max={Math.max(0.01, dur)}
        step={0.01}
        value={Math.min(now, dur)}
        disabled={!canSeek}
        title={hint}
        onPointerDown={() => void (dragging.current = true)}
        onPointerUp={() => void (dragging.current = false)}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label="Position in the music"
      />
      <span className="time">
        {fmtClock(now)} / {fmtClock(dur)}
      </span>
      {note && <span className="playbar-note small">{note}</span>}
    </div>
  );
}
