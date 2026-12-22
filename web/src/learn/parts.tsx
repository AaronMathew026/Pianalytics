// What every step of a lesson shares: the passage on the timeline, listening to it, the step's keys, the slots of
// the studio it draws into, and the input picker.
import { Keyboard, Hand, Bot, Piano as PianoIcon, RefreshCw, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, type GuideSection, type MidiPorts, type Piece, type ScoreJson, type Settings, type TakeResult, type Thresholds } from '../api';
import type { TimedNote } from '../audio/scheduler';
import { TOUCH } from '../platform';
import { barsToTimeline, isBlack, pitchRange, toTimeline, type ScoreNote, type TimelineNote } from '../viz/layout';
import type { Transport } from '../viz/transport';
import { isTyping, SOURCE_LABEL, type ComputerKeys, type PlaySocket, type Source } from './input';
import type { Hands } from './steps';

export interface Slots {
  head: HTMLElement | null;
  bottom: HTMLElement | null;
  status: HTMLElement | null;
  overlay: HTMLElement | null;
  bar: HTMLElement | null;
}
export type NoteSink = (kind: 'on' | 'off', pitch: number, velocity: number) => void;
export type StepResult = { kind: 'notes'; wrong: number; clean: number; total: number } | { kind: 'time'; result: TakeResult; passed: boolean; tempo: number; hands: Hands };

export interface MidiState {
  state: 'off' | 'waiting' | 'connected' | 'disconnected' | 'busy' | 'error';
  port?: string;
  message?: string;
}
export interface Ctx {
  piece: Piece;
  score: ScoreJson;
  section: GuideSection;
  transport: Transport;
  socket: PlaySocket;
  keys: ComputerKeys;
  source: Source;
  port: string | null;
  midi: MidiState;
  settings: Settings;
  thresholds: Thresholds;
  slots: Slots;
  setSink: (f: NoteSink | null) => void;
  sound: NoteSink;
  /** a take is running: the input cannot be changed now */
  setBusy: (b: boolean) => void;
  /** say something to a screen reader */
  say: (text: string) => void;
}

export function Portal({ el, children }: { el: HTMLElement | null; children: ReactNode }) {
  return el ? createPortal(children, el) : null;
}

// -- the passage ------------------------------------------------------------------------------------------------
export interface View {
  notes: TimelineNote[];
  bars: { number: number; time: number; beats?: number; end: number }[];
  duration: number;
  /** where the last bar stops */
  end: number;
  range: [number, number];
  leadIn: number;
}
/** White keys narrower than this are hard to hit with a finger. */
const FINGER = 36;

export function passageView(score: ScoreJson, section: GuideSection, first: number, last: number, tempo: number, hands: 'both' | 'L' | 'R', leadIn: number): View {
  const start = score.bars[first - 1]?.start ?? 0;
  const p = { firstBar: first, lastBar: last, tempoPercent: tempo, hands, leadIn, start };
  const notes = toTimeline(score.notes as ScoreNote[], p);
  const bars = barsToTimeline(score.bars, p);
  const lastBar = score.bars[Math.min(last, score.bars.length) - 1];
  const end = lastBar ? leadIn + ((lastBar.end - start) * 100) / tempo : leadIn;
  // the whole section's keys, so the keyboard does not jump between steps; on a narrow screen only this passage's
  const inSection = score.notes.filter((n) => n.bar >= section.first_bar && n.bar <= section.last_bar).map((n) => n.pitch);
  let range = pitchRange(inSection);
  const whites = ((range[1] - range[0] + 1) * 7) / 12;
  if (window.innerWidth / whites < FINGER) range = pitchRange(notes.map((n) => n.pitch), 12);
  return { notes, bars, duration: end + 0.6, end, range, leadIn };
}

/** The few keys around the hand, as many as are wide enough for a finger; null when all of them fit. */
export function handRange(pitches: number[], full: [number, number], width: number, now: [number, number]): [number, number] {
  const fit = Math.max(7, Math.floor(width / FINGER));
  let whites = 0;
  for (let p = full[0]; p <= full[1]; p++) if (!isBlack(p)) whites++;
  if (whites <= fit || !pitches.length) return full;
  const lo = Math.min(...pitches), hi = Math.max(...pitches);
  if (now[0] <= lo - 1 && now[1] >= hi + 1 && now[1] - now[0] < full[1] - full[0]) return now; // stay put while the hand is in view
  let a = lo, b = hi;
  if (isBlack(a)) a--;
  if (isBlack(b)) b++;
  let n = 0;
  for (let p = a; p <= b; p++) if (!isBlack(p)) n++;
  for (let up = true; n < fit; up = !up) {
    if (up) {
      b += isBlack(b + 1) ? 2 : 1;
    } else a -= isBlack(a - 1) ? 2 : 1;
    n++;
  }
  return [a, b];
}

// -- listening ---------------------------------------------------------------------------------------------------
/**
 * Listening to a passage: play from where the bar is, pause and carry on, scrub. ``after`` runs when listening
 * ends (played to the end, or stopped), to put the step back as it was.
 */
export function useListen(transport: Transport, after: () => void) {
  const [state, setState] = useState<'off' | 'playing' | 'paused'>('off');
  const stateRef = useRef(state);
  const change = (s: 'off' | 'playing' | 'paused') => setState((stateRef.current = s));
  const afterRef = useRef(after);
  afterRef.current = after;
  useEffect(
    () =>
      transport.onEnd(() => {
        if (stateRef.current === 'off') return;
        change('off');
        afterRef.current();
      }),
    [transport],
  );
  const pause = () => {
    if (stateRef.current !== 'playing') return;
    transport.pause();
    change('paused');
  };
  const pauseRef = useRef(pause);
  pauseRef.current = pause;
  useEffect(() => {
    const hide = () => document.visibilityState === 'hidden' && pauseRef.current();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      if (stateRef.current !== 'off') transport.pause();
    };
  }, [transport]);
  /** From `from` (the bar's place; the start if at the end). */
  const start = async (view: View, from = 0) => {
    transport.setAudioNotes(view.notes as TimedNote[]);
    transport.duration = view.duration;
    transport.seek(from >= view.duration - 0.05 ? 0 : Math.max(0, from));
    change('playing');
    await transport.play();
  };
  const resume = async () => {
    if (stateRef.current !== 'paused') return;
    change('playing');
    await transport.play();
  };
  const stop = () => {
    if (stateRef.current === 'off') return;
    change('off');
    transport.pause();
    afterRef.current();
  };
  const toggle = (view: View) => {
    if (stateRef.current === 'playing') pause();
    else if (stateRef.current === 'paused') void resume();
    else void start(view, transport.clock.now());
  };
  return { listening: state !== 'off', playing: state === 'playing', state, start, pause, resume, stop, toggle };
}

/** Enter and Space for a step's two main actions. A focused button keeps its own; holding a key counts once. */
export function useStepKeys(onEnter: (() => void) | null, onSpace: (() => void) | null) {
  const ref = useRef({ onEnter, onSpace });
  ref.current = { onEnter, onSpace };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || (e.target as HTMLElement).closest('button, a, input, summary')) return;
      const f = e.key === 'Enter' ? ref.current.onEnter : e.code === 'Space' ? ref.current.onSpace : null;
      if (!f) return;
      e.preventDefault();
      if (!e.repeat) f();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** In the studio the keyboard is an instrument: a control used with the mouse gives the focus back at once. */
export function useStudioFocus() {
  useEffect(() => {
    const release = (el: Element | null, what: string) => el instanceof HTMLElement && el.matches(what) && !el.closest('dialog, form') && el.blur();
    const up = () => window.setTimeout(() => release(document.activeElement, 'button, a, input[type=checkbox], input[type=range]'));
    const change = (e: Event) => release(e.target as Element, 'select');
    window.addEventListener('pointerup', up);
    window.addEventListener('change', change);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('change', change);
    };
  }, []);
}

// -- what the learner plays on -------------------------------------------------------------------------------------
const SOURCE_ICON: Record<Source, LucideIcon> = { midi: PianoIcon, virtual: TOUCH ? Hand : Keyboard, simulator: Bot };

export function midiText(m: MidiState): string {
  switch (m.state) {
    case 'connected':
      return m.port ?? 'Piano connected';
    case 'waiting':
      return 'Waiting for your piano: switch it on and plug it in';
    case 'disconnected':
      return 'The piano was unplugged';
    case 'busy':
      return 'Another program is using the piano: close it to play here';
    case 'error':
      return m.message ?? 'The piano could not be opened';
    default:
      return '';
  }
}

export function InputPicker({ source, port, midi, disabled, onChange }: { source: Source; port: string | null; midi: MidiState; disabled?: boolean; onChange: (s: Source, p: string | null) => void }) {
  const [ports, setPorts] = useState<MidiPorts | null>(null);
  const load = () => void api.midiPorts().then(setPorts, () => undefined);
  useEffect(() => {
    if (source === 'midi') load(); // again when a piano comes or goes
  }, [source, midi.state]);
  const Icon = SOURCE_ICON[source];
  const live = source === 'midi' && midi.state === 'connected';
  const bad = source === 'midi' && ['waiting', 'disconnected', 'busy', 'error'].includes(midi.state);
  return (
    <div className="input-picker" title={disabled ? 'Stop the take to change the input' : source === 'midi' ? midiText(midi) : undefined}>
      <Icon aria-hidden="true" className={live ? 'good-text' : bad ? 'bad-text' : 'muted'} />
      <select className="input small" aria-label="What you play on" disabled={disabled} value={source} onChange={(e) => onChange(e.target.value as Source, port)}>
        {(Object.keys(SOURCE_LABEL) as Source[]).map((s) => (
          <option key={s} value={s}>
            {SOURCE_LABEL[s]}
          </option>
        ))}
      </select>
      {source === 'midi' && ports && ports.ports.length > 1 && (
        <select className="input small" aria-label="Which piano" disabled={disabled} value={port ?? ''} onChange={(e) => onChange('midi', e.target.value || null)}>
          <option value="">{ports.suggested ? `Automatic: ${ports.suggested}` : 'Automatic'}</option>
          {ports.ports.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}
      {bad && (
        <button type="button" className="btn ghost small icon" aria-label="Look for the piano again" onClick={() => (load(), onChange('midi', port))}>
          <RefreshCw />
        </button>
      )}
    </div>
  );
}
