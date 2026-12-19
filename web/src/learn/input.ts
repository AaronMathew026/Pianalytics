// What the learner plays, from wherever it comes from:
//  - the USB MIDI piano, read by the Python server (mido/rtmidi) and streamed over /ws/play: as raw notes
//    while listening (note by note), or as aligner verdicts during a take (in time);
//  - the virtual keyboard: the computer keys (A–; white, W E T Y U O P black, Z/X octave) or clicks on the
//    drawn keys, read here and, during a take, sent to the server to be judged;
//  - the simulated pianist: plays the notes for you (server-side in a take, here in note by note).
import { IN_APP } from '../platform';
import type { TakeResult } from '../api';

export type Source = 'virtual' | 'simulator' | 'midi';
export const SOURCE_LABEL: Record<Source, string> = { virtual: IN_APP ? 'On-screen keys' : 'Computer keyboard', midi: 'USB MIDI piano', simulator: 'Simulated pianist' };

export interface Judgement {
  type: 'judgement';
  verdict: 'good' | 'early' | 'late' | 'wrong' | 'miss';
  pitch: number;
  time: number;
  expected_id: number | null;
  hand: 'L' | 'R' | null;
  velocity?: number;
}
export interface Started {
  type: 'started';
  end_time: number;
  starts_in?: number;
  source: Source;
  port?: string;
}

export interface SocketHandlers {
  input?: (kind: 'on' | 'off', pitch: number, velocity: number) => void;
  listening?: (source: Source, port?: string) => void;
  started?: (m: Started) => void;
  judgement?: (m: Judgement) => void;
  noteOff?: (pitch: number) => void;
  result?: (m: TakeResult) => void;
  /** a take was paused at take time `time` */
  paused?: (time: number) => void;
  /** a paused take carries on from take time `time` (a second before where it stopped) */
  resumed?: (time: number) => void;
  error?: (message: string, context?: string) => void;
  closed?: () => void;
}

/** One WebSocket to /ws/play for the lesson. Handlers are swapped as steps change. */
export class PlaySocket {
  private ws: WebSocket | null = null;
  private opening: Promise<WebSocket> | null = null;
  handlers: SocketHandlers = {};
  private disposed = false;

  private connect(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve, reject) => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/play`);
      ws.onopen = () => {
        this.ws = ws;
        this.opening = null;
        resolve(ws);
      };
      ws.onerror = () => {
        this.opening = null;
        reject(new Error('could not reach the Pianalytics server'));
      };
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        if (!this.disposed) this.handlers.closed?.();
      };
      ws.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    });
    return this.opening;
  }

  private onMessage(m: { type: string } & Record<string, unknown>) {
    const h = this.handlers;
    switch (m.type) {
      case 'input':
        h.input?.(m.kind as 'on' | 'off', m.pitch as number, m.velocity as number);
        break;
      case 'listening':
        h.listening?.(m.source as Source, m.port as string | undefined);
        break;
      case 'started':
        h.started?.(m as unknown as Started);
        break;
      case 'judgement':
        h.judgement?.(m as unknown as Judgement);
        break;
      case 'note_off':
        h.noteOff?.(m.pitch as number);
        break;
      case 'result':
        h.result?.(m as unknown as TakeResult);
        break;
      case 'paused':
        h.paused?.(m.time as number);
        break;
      case 'resumed':
        h.resumed?.(m.time as number);
        break;
      case 'error':
        h.error?.(m.message as string, m.context as string | undefined);
        break;
    }
  }

  private async send(msg: object) {
    try {
      (await this.connect()).send(JSON.stringify(msg));
    } catch (e) {
      this.handlers.error?.(e instanceof Error ? e.message : String(e), 'connection');
    }
  }

  listen(source: Source, port: string | null) {
    void this.send({ type: 'listen', source, port });
  }
  unlisten() {
    if (this.ws) void this.send({ type: 'unlisten' });
  }
  start(p: { piece_id: string; first_bar: number; last_bar: number; tempo_percent: number; hands: string; source: Source; port: string | null; lead_in: number; session_step: string }) {
    void this.send({ type: 'start', ...p });
  }
  stop() {
    if (this.ws) void this.send({ type: 'stop' });
  }
  /** Pause the running take: its clock stops and notes are ignored until resume. */
  pause() {
    if (this.ws) void this.send({ type: 'pause' });
  }
  resume() {
    if (this.ws) void this.send({ type: 'resume' });
  }
  /** A virtual-keyboard note during a take (the server judges it). */
  note(kind: 'on' | 'off', pitch: number, velocity = 80) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'note', kind, pitch, velocity }));
  }
  dispose() {
    this.disposed = true;
    this.ws?.close();
    this.ws = null;
  }
}

// computer keyboard -> semitones above the octave's C: white keys on A S D F..., black keys on W E T Y U...
const KEYMAP: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
  KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17,
};
export const KEYS_SPAN = 17;

/** The computer keyboard as a small piano. Off unless enabled. */
export class ComputerKeys {
  octave = 60; // the C under A
  enabled = false;
  private held = new Set<string>();
  onNote: (kind: 'on' | 'off', pitch: number, velocity: number) => void = () => {};
  onOctave: (octave: number) => void = () => {};

  constructor() {
    window.addEventListener('keydown', this.down);
    window.addEventListener('keyup', this.up);
    window.addEventListener('blur', this.releaseAll);
  }

  private down = (e: KeyboardEvent) => {
    if (!this.enabled || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable], dialog')) return;
    if (e.code === 'KeyZ' || e.code === 'KeyX') {
      this.setOctave(this.octave + (e.code === 'KeyZ' ? -12 : 12));
      e.preventDefault();
      return;
    }
    const off = KEYMAP[e.code];
    if (off === undefined || this.held.has(e.code)) return;
    e.preventDefault();
    this.held.add(e.code);
    this.onNote('on', this.octave + off, 80);
  };

  private up = (e: KeyboardEvent) => {
    const off = KEYMAP[e.code];
    if (off === undefined || !this.held.delete(e.code)) return;
    this.onNote('off', this.octave + off, 0);
  };

  private releaseAll = () => {
    for (const code of this.held) this.onNote('off', this.octave + KEYMAP[code], 0);
    this.held.clear();
  };

  setOctave(c: number) {
    this.releaseAll();
    this.octave = Math.max(24, Math.min(96, Math.round(c / 12) * 12));
    this.onOctave(this.octave);
  }

  /** Put the keys over a passage: the C at or below the lowest note, if the span fits; else around the middle. */
  fitTo(pitches: number[]) {
    if (!pitches.length) return;
    const lo = Math.min(...pitches), hi = Math.max(...pitches);
    const c = Math.floor(lo / 12) * 12;
    this.setOctave(hi - c <= KEYS_SPAN ? c : Math.floor(((lo + hi) / 2 - 6) / 12) * 12);
  }

  dispose() {
    this.releaseAll();
    window.removeEventListener('keydown', this.down);
    window.removeEventListener('keyup', this.up);
    window.removeEventListener('blur', this.releaseAll);
  }
}
