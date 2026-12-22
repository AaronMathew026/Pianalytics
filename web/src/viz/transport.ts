// Ties the clock, the render loop, the stage and the piano together for one Learn screen. Not React: the
// component owns one Transport and calls into it; the transport never re-renders anything per frame.
import { getPiano, type Piano, type PianoStatus } from '../audio/piano';
import { NoteScheduler, type TimedNote } from '../audio/scheduler';
import { Clock, Loop, Stage } from './visualiser';

const START_DELAY = 0.12; // seconds between pressing play and the first sound: room for the first batch

export interface Click {
  time: number;
  accent: boolean;
}

/** A short, dry tick at an audio-clock time; the first beat of the bar is higher. */
export function playClick(ctx: AudioContext, at: number, accent: boolean, volume: number) {
  const when = Math.max(ctx.currentTime, at);
  const osc = new OscillatorNode(ctx, { type: 'triangle', frequency: accent ? 1760 : 1175 });
  const gain = new GainNode(ctx, { gain: 0 });
  gain.gain.setValueAtTime(volume * (accent ? 0.5 : 0.32), when);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

export class Transport {
  readonly clock = new Clock();
  readonly loop = new Loop(this.clock);
  readonly stage: Stage;
  piano: Piano | null = null;
  pianoStatus: PianoStatus = { state: 'idle', loaded: 0, total: 0 };
  audioError: string | null = null;
  private scheduler: NoteScheduler | null = null;
  private audioStart = 0; // audio-clock time of piece time `pieceStart`
  private pieceStart = 0;
  private sounding = false;
  duration = 0;
  muted = false;
  private endListeners = new Set<() => void>();
  private statusListeners = new Set<(s: PianoStatus) => void>();
  private unsub: (() => void) | null = null;
  private run = 0; // a play that is overtaken by a pause or a seek while the audio starts must not start
  private last = 0;
  private clicks: Click[] = [];
  private nextClick = 0;
  private clickVolume = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.stage = this.loop.add(new Stage(canvas));
    this.loop.onUpdate((t) => this.update(t));
    this.loop.start();
  }

  /** Create the piano and start fetching samples; visuals work whether or not this succeeds. */
  async initAudio(volume: number, reverb: number): Promise<void> {
    try {
      const piano = await getPiano();
      this.piano = piano;
      piano.setVolume(volume);
      piano.setReverb(reverb);
      this.unsub = piano.onStatus((s) => {
        this.pianoStatus = s;
        this.statusListeners.forEach((f) => f(s));
      });
      void piano.load();
    } catch (e) {
      this.audioError = e instanceof Error ? e.message : String(e);
      this.statusListeners.forEach((f) => f({ state: 'error', loaded: 0, total: 0, error: this.audioError! }));
    }
  }

  onPianoStatus(f: (s: PianoStatus) => void): () => void {
    this.statusListeners.add(f);
    f(this.pianoStatus);
    return () => this.statusListeners.delete(f);
  }
  onEnd(f: () => void): () => void {
    this.endListeners.add(f);
    return () => this.endListeners.delete(f);
  }

  /** What the piano plays while the clock runs (the target, or a take). */
  setAudioNotes(notes: TimedNote[]) {
    this.scheduler = new NoteScheduler(notes, 0.25);
    this.scheduler.reset(this.clock.now());
    if (this.clock.playing) this.restartAudio();
  }

  get playing(): boolean {
    return this.clock.playing;
  }

  async play(): Promise<void> {
    if (this.clock.playing) return;
    const run = ++this.run;
    if (this.clock.now() >= this.duration) this.clock.seek(0);
    const t0 = this.clock.now();
    if (this.piano && !this.muted) {
      await this.piano.resume();
      if (run !== this.run) return;
      this.audioStart = this.piano.ctx.currentTime + START_DELAY;
      this.pieceStart = t0;
      this.scheduler?.reset(t0);
      this.sounding = true;
      this.clock.anchor(t0, this.piano.perfTimeOf(this.audioStart)); // the picture follows the sound
    } else {
      this.sounding = false;
      this.clock.play();
    }
  }

  pause() {
    this.run++;
    if (!this.clock.playing) return;
    this.clock.pause();
    this.silence();
  }

  seek(t: number) {
    const was = this.clock.playing;
    this.run++;
    this.clock.pause();
    this.silence();
    this.clock.seek(Math.max(0, Math.min(this.duration, t)));
    if (was) void this.play();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (m) this.silence();
    else if (this.clock.playing) this.restartAudio();
  }

  private restartAudio() {
    const was = this.clock.playing;
    if (!was) return;
    this.clock.pause();
    this.silence();
    void this.play();
  }

  private silence() {
    this.sounding = false;
    this.piano?.allOff();
  }

  /** 120 Hz fixed step: feed the piano ahead of the playhead and stop at the end. Never blocks. */
  private update(t: number) {
    if (!this.clock.playing) return;
    // after a stretch with no frames (a hidden page) what was missed is skipped, not played all at once
    if (Math.abs(t - this.last) > 0.3) {
      if (this.sounding) this.scheduler?.reset(t);
      this.nextClick = this.clicks.findIndex((c) => c.time >= t - 0.1); // the first click may be a frame or two old: it plays at once
      if (this.nextClick < 0) this.nextClick = this.clicks.length;
    }
    this.last = t;
    if (this.piano && this.clickVolume > 0)
      while (this.nextClick < this.clicks.length && this.clicks[this.nextClick].time < t + 0.15) {
        const c = this.clicks[this.nextClick++];
        playClick(this.piano.ctx, this.piano.audioTimeAt(performance.now() + (c.time - t) * 1000), c.accent, this.clickVolume);
      }
    if (this.sounding && this.scheduler && this.piano) {
      const piano = this.piano, a0 = this.audioStart, p0 = this.pieceStart;
      const batch: object[] = [];
      this.scheduler.pump(t, (pt) => a0 + (pt - p0), (ev) => batch.push(ev));
      piano.send(batch);
    }
    if (t >= this.duration) {
      this.clock.pause();
      this.clock.seek(this.duration);
      this.sounding = false;
      this.endListeners.forEach((f) => f());
    }
  }

  /** Metronome clicks on the timeline; none for silence. */
  setClicks(clicks: Click[], volume: number) {
    this.clicks = clicks;
    this.clickVolume = volume;
    this.last = -Infinity; // find the place again
  }

  dispose() {
    this.run++;
    this.loop.stop();
    this.silence();
    this.unsub?.();
    this.endListeners.clear();
    this.statusListeners.clear();
  }
}
