import { Pause, Play, SkipBack } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PianoStatus } from '../audio/piano';
import { isTyping } from '../learn/input';
import type { Transport } from './transport';

export function fmtClock(s: number): string {
  const t = Math.max(0, s);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
}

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
  /** the length to show, when it is not the transport's */
  length?: number;
  /** ← / → skip 5 seconds, Home restarts (Space is the step's own) */
  keys?: boolean;
}

/**
 * The play bar at the top of the falling notes: to the start, play / pause, and a scrub bar with the time. Used by the player and by every lesson step.
 */
export function PlayBar({ transport, playing, onToggle, onSeek, canSeek = true, seekHint, playLabel = 'Play', pauseLabel = 'Pause', length, keys }: PlayBarProps) {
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
      if (!ref.current.canSeek || isTyping(e.target) || (e.target as HTMLElement).closest('input, [role=radiogroup], [role=tablist]')) return;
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

  const total = length ?? dur;
  const label = playing ? pauseLabel : playLabel;
  const drop = () => void (dragging.current = false);
  return (
    <div className="playbar" role="group" aria-label="Playback">
      <button type="button" className="btn ghost small icon" onClick={() => seek(0)} disabled={!canSeek} title={canSeek ? 'Back to the start (Home)' : seekHint} aria-label="Back to the start">
        <SkipBack />
      </button>
      <button type="button" className="btn small play" onClick={onToggle} title={`${label} (Space)`}>
        {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />} <span className="play-label">{label}</span>
      </button>
      <input
        className="scrub"
        type="range"
        min={0}
        max={Math.max(0.01, total)}
        step={0.01}
        value={Math.max(0, Math.min(now, total))}
        disabled={!canSeek}
        title={canSeek ? undefined : seekHint}
        onPointerDown={() => void (dragging.current = true)}
        onPointerUp={drop}
        onPointerCancel={drop}
        onLostPointerCapture={drop}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label="Position in the music"
        aria-valuetext={`${fmtClock(now)} of ${fmtClock(total)}`}
      />
      <span className="time">
        {fmtClock(now)} / {fmtClock(total)}
      </span>
    </div>
  );
}

/** Says something only while the piano's sound is loading, or when there is none. */
export function AudioStatus({ transport }: { transport: Transport }) {
  const [s, set] = useState<PianoStatus>(transport.pianoStatus);
  useEffect(() => transport.onPianoStatus(set), [transport]);
  if (s.state === 'error')
    return (
      <span className="bad-text">
        No sound: {s.error}{' '}
        <button type="button" className="btn ghost small" onClick={() => void transport.piano?.load()}>
          Try again
        </button>
      </span>
    );
  return s.state === 'loading' ? (
    <span className="tabular">
      Loading the piano sound, {Math.round((100 * s.loaded) / Math.max(1, s.total))}%
    </span>
  ) : null;
}
