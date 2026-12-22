// A piano to practise on away from a piece: the USB piano, the computer keyboard and the keys on screen, all at once.
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getPiano, type Piano as Sound, type PianoStatus } from '../audio/piano';
import { noteName } from '../format';
import { ComputerKeys, KEY_LETTER, KEYS_SPAN, PlaySocket } from '../learn/input';
import { IN_APP, TOUCH } from '../platform';
import { useSettings } from '../prefs';
import { isBlack } from '../viz/layout';

export type NoteHandler = (pitch: number, velocity: number, at: number) => void;
export interface Keys {
  held: Set<number>;
  /** the C under the computer keyboard's A */
  octave: number;
  port: string | null;
  status: PianoStatus | null;
  pedal: boolean;
  press: (pitch: number, velocity?: number) => void;
  release: (pitch: number) => void;
  /** play these for the learner, each `gap` ms after the last */
  demo: (steps: number[][], gap?: number, hold?: number) => Promise<void>;
  stopDemo: () => void;
  setOctave: (c: number) => void;
  sound: Sound | null;
}

export function useKeys(on: { note?: NoteHandler; off?: (pitch: number, at: number) => void }): Keys {
  const settings = useSettings()?.settings;
  const [held, setHeld] = useState<Set<number>>(new Set());
  const [octave, setOct] = useState(60);
  const [port, setPort] = useState<string | null>(null);
  const [pedal, setPedal] = useState(false);
  const [status, setStatus] = useState<PianoStatus | null>(null);
  const [sound, setSound] = useState<Sound | null>(null);
  const handlers = useRef(on);
  handlers.current = on;
  const live = useRef({ sound: null as Sound | null, hear: true });
  live.current = { sound, hear: settings?.audio.play_input ?? true };
  const computer = useRef<ComputerKeys | null>(null);
  const timers = useRef<number[]>([]);

  const act = useMemo(() => {
    const note = (kind: 'on' | 'off', pitch: number, velocity: number, hear: boolean) => {
      const at = performance.now(), piano = live.current.sound;
      if (kind === 'on') {
        if (hear) void piano?.resume().then(() => piano.noteOn(pitch, velocity));
        handlers.current.note?.(pitch, velocity, at);
      } else {
        piano?.noteOff(pitch);
        handlers.current.off?.(pitch, at);
      }
      setHeld((h) => {
        const n = new Set(h);
        if (kind === 'on') n.add(pitch);
        else n.delete(pitch);
        return n;
      });
    };
    const stopDemo = () => {
      timers.current.splice(0).forEach((t) => window.clearTimeout(t));
      live.current.sound?.allOff();
    };
    return {
      note,
      stopDemo,
      press: (pitch: number, velocity = 80) => note('on', pitch, velocity, true),
      release: (pitch: number) => note('off', pitch, 0, true),
      demo: async (steps: number[][], gap = 600, hold = gap * 0.95) => {
        const piano = live.current.sound;
        if (!piano) return;
        stopDemo();
        await piano.resume();
        const t0 = piano.ctx.currentTime + 0.05;
        steps.forEach((s, i) => s.forEach((p) => (piano.noteOn(p, 78, t0 + (i * gap) / 1000), piano.noteOff(p, t0 + (i * gap + hold) / 1000))));
        await new Promise<void>((done) => timers.current.push(window.setTimeout(done, (steps.length - 1) * gap + hold)));
      },
    };
  }, []);

  useEffect(() => {
    let gone = false, off = () => {};
    getPiano().then(
      (p) => {
        if (gone) return;
        setSound(p);
        off = p.onStatus(setStatus);
        void p.load();
      },
      () => !gone && setStatus({ state: 'error', loaded: 0, total: 0, error: 'this browser cannot play sound' }),
    );
    const socket = new PlaySocket();
    socket.handlers = {
      listening: (_, p) => setPort(p ?? null),
      midi: (state, p) => {
        setPort(state === 'connected' ? (p ?? 'your piano') : null);
        if (state !== 'connected') setHeld(new Set());
      },
      input: (kind, pitch, velocity) => act.note(kind, pitch, velocity, live.current.hear),
      pedal: (down) => (setPedal(down), live.current.sound?.pedal(down)),
    };
    socket.listen('midi', null);
    const k = (computer.current = new ComputerKeys());
    k.enabled = !IN_APP;
    k.onNote = (kind, pitch, velocity) => act.note(kind, pitch, velocity, true);
    k.onOctave = setOct;
    return () => {
      gone = true;
      off();
      act.stopDemo();
      live.current.sound?.pedal(false);
      socket.dispose();
      k.dispose();
    };
  }, [act]);
  useEffect(() => {
    if (!settings || !sound) return;
    sound.setVolume(settings.audio.volume);
    sound.setReverb(settings.audio.reverb);
  }, [sound, settings]);
  return { held, octave, port, status, pedal, sound, press: act.press, release: act.release, demo: act.demo, stopDemo: act.stopDemo, setOctave: (c) => computer.current?.setOctave(c) };
}

/** The drawn keyboard. A finger can slide along it, and several can play at once. */
export function Keyboard({ keys, low, high, hint, wrong, fingers, onShift }: { keys: Keys; low: number; high: number; hint?: Set<number>; wrong?: number | null; fingers?: Map<number, number>; onShift?: (by: number) => void }) {
  const look = useSettings()?.settings.stage;
  const names = look?.key_names ?? true, letters = look?.key_letters ?? true;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const touches = useRef(new Map<number, number>());
  const all = Array.from({ length: high - low + 1 }, (_, i) => low + i);
  const white = width / Math.max(1, all.filter((p) => !isBlack(p)).length);
  const at = (e: React.PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-pitch]');
    return el && box.current?.contains(el) ? Number(el.dataset.pitch) : null;
  };
  const move = (id: number, pitch: number | null) => {
    const was = touches.current.get(id);
    if (was === pitch || (was === undefined && pitch === null)) return;
    if (was !== undefined) keys.release(was);
    if (pitch !== null) {
      keys.press(pitch);
      touches.current.set(id, pitch);
    } else touches.current.delete(id);
  };
  const end = (e: React.PointerEvent) => move(e.pointerId, null);
  return (
    <div className="keyboard">
      {onShift && (
        <button type="button" className="btn ghost icon" onClick={() => onShift(-12)} disabled={low <= 24} aria-label="An octave lower">
          <ChevronLeft />
        </button>
      )}
      <div
        ref={box}
        className="piano"
        role="group"
        aria-label="Piano keys"
        style={{ '--bw': `${Math.min(26, white * 0.62)}px` } as React.CSSProperties}
        onPointerDown={(e) => {
          e.preventDefault();
          const p = at(e);
          if (p === null) return;
          box.current!.setPointerCapture(e.pointerId);
          move(e.pointerId, p);
        }}
        onPointerMove={(e) => touches.current.has(e.pointerId) && move(e.pointerId, at(e) ?? touches.current.get(e.pointerId)!)}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
      >
        {all.map((p) => {
          const off = p - keys.octave, letter = letters && !TOUCH && !keys.port && off >= 0 && off <= KEYS_SPAN ? KEY_LETTER[off] : null;
          const finger = fingers?.get(p);
          return (
            <button
              key={p}
              type="button"
              tabIndex={-1}
              data-pitch={p}
              aria-label={noteName(p)}
              onClick={(e) => {
                if (e.detail) return; // a real click was played on pointerdown; this is a screen reader's
                keys.press(p);
                window.setTimeout(() => keys.release(p), 300);
              }}
              className={`${isBlack(p) ? 'b' : 'w'}${wrong === p ? ' wrong' : keys.held.has(p) ? ' on' : hint?.has(p) ? ' hint' : ''}`}
            >
              {finger ? <span className="finger">{finger}</span> : null}
              {letter && white > 18 && !finger && <kbd className="cap">{letter}</kbd>}
              {!isBlack(p) && white > 18 && <span className="name">{names || p % 12 === 0 ? noteName(p) : ''}</span>}
            </button>
          );
        })}
      </div>
      {onShift && (
        <button type="button" className="btn ghost icon" onClick={() => onShift(12)} disabled={high >= 96} aria-label="An octave higher">
          <ChevronRight />
        </button>
      )}
    </div>
  );
}

/** From a C to a C around the notes that are needed, wide enough for the window. */
export function span(pitches: number[], width: number): [number, number] {
  const lo = Math.min(60, ...pitches), hi = Math.max(60, ...pitches);
  let a = Math.floor((pitches.length ? Math.min(...pitches) : lo) / 12) * 12, b = Math.max(a + 12, Math.ceil((pitches.length ? Math.max(...pitches) : hi) / 12) * 12);
  const room = Math.max(1, Math.floor(width / 330));
  while ((b - a) / 12 < room && (a > 24 || b < 96)) {
    if (b < 96) b += 12;
    if ((b - a) / 12 < room && a > 24) a -= 12;
  }
  return [a, b];
}
