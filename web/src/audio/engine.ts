// The sampler's DSP, free of any Web Audio API so it can be unit-tested in Node. The AudioWorklet
// (piano-worklet.ts) wraps it; nothing here allocates per sample or per render quantum once voices exist.
//
// * velocity layers: each sample covers a velocity range and sounds like its top velocity; below that,
//   loudness scales by (v/top)^1.6;
// * pitch: the nearest sampled note, resampled by 2^(semitones/12) with linear interpolation;
// * sustain pedal: released keys keep ringing while the pedal is down; dampers stop at E6 (MIDI 88), as on
//   a grand, so the top octave and a half rings on;
// * polyphony: at most `maxVoices` sounding voices; past that the quietest released voice (else the
//   quietest held one) is faded out over 5 ms, so stealing never clicks; re-striking a key fades its
//   previous voice over 60 ms;
// * events are sample-accurate: each one carries an absolute frame and takes effect at that frame.

export interface Sample {
  midi: number;
  layer: number;
  lo: number; // velocity range covered
  hi: number;
  data: Int16Array; // mono, at the engine's sample rate
}

export type PianoEvent =
  | { type: 'on'; note: number; velocity: number; frame: number }
  | { type: 'off'; note: number; frame: number }
  | { type: 'pedal'; down: boolean; frame: number }
  | { type: 'allOff'; frame: number };

const enum State {
  Held,
  Sustained, // key up, pedal down
  Released, // damper on: decaying
  Killing, // being stolen or masked: fast fade
}

interface Voice {
  note: number;
  data: Int16Array;
  pos: number;
  step: number;
  gain: number;
  env: number;
  coef: number; // per-sample envelope multiplier (1 while held)
  state: State;
  keyDown: boolean;
  left: number;
  right: number;
  serial: number;
}

export const HIGHEST_DAMPED = 88; // E6
const RELEASE_S = 0.14;
const MASK_S = 0.06;
const STEAL_S = 0.005;
const SILENT = 1e-4;
const INV16 = 1 / 32768;

export interface EngineStats {
  voices: number;
  peakVoices: number;
  started: number;
  stolen: number;
  noSample: number;
  lateEvents: number; // events that arrived after their frame: played at once, but late
}

export class PianoEngine {
  readonly sampleRate: number;
  readonly maxVoices: number;
  private bank: { samples: Map<number, Sample[]>; notes: number[] }; // midi -> samples sorted by lo
  private voices: Voice[] = [];
  private queue: PianoEvent[] = []; // sorted by frame
  private pedalDown = false;
  private serial = 0;
  outputGain = 0.32;
  stats: EngineStats = { voices: 0, peakVoices: 0, started: 0, stolen: 0, noSample: 0, lateEvents: 0 };
  private releaseCoef: number;
  private maskCoef: number;
  private stealCoef: number;

  /** `sharing`: another engine whose samples this one plays too. */
  constructor(sampleRate: number, maxVoices = 64, sharing?: PianoEngine) {
    this.sampleRate = sampleRate;
    this.bank = sharing?.bank ?? { samples: new Map(), notes: [] };
    this.maxVoices = maxVoices;
    const coef = (s: number) => Math.exp(-1 / (s * sampleRate));
    this.releaseCoef = coef(RELEASE_S);
    this.maskCoef = coef(MASK_S);
    this.stealCoef = coef(STEAL_S);
  }

  addSample(s: Sample): void {
    const { samples } = this.bank;
    const list = samples.get(s.midi) ?? [];
    list.push({ ...s, data: trimmed(s.data, this.sampleRate) });
    list.sort((a, b) => a.lo - b.lo);
    samples.set(s.midi, list);
    this.bank.notes = [...samples.keys()].sort((a, b) => a - b);
  }

  get sampleCount(): number {
    let n = 0;
    for (const l of this.bank.samples.values()) n += l.length;
    return n;
  }

  /** Queue an event; one whose frame has passed is applied at the start of the next render. */
  schedule(ev: PianoEvent, currentFrame: number): void {
    if (ev.frame < currentFrame) this.stats.lateEvents++;
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1].frame > ev.frame) i--;
    this.queue.splice(i, 0, ev);
  }

  /** Drop every queued event (seek or pause), without touching sounding voices. */
  clearQueue(): void {
    this.queue.length = 0;
  }

  /** Render one block into left/right starting at absolute frame `startFrame`. */
  render(left: Float32Array, right: Float32Array, startFrame: number): void {
    left.fill(0);
    right.fill(0);
    const n = left.length;
    let off = 0;
    while (off < n) {
      let end = n;
      if (this.queue.length) {
        const at = this.queue[0].frame - startFrame;
        if (at <= off) {
          this.apply(this.queue.shift()!);
          continue;
        }
        if (at < n) end = at;
      }
      this.mix(left, right, off, end);
      off = end;
    }
    const g = this.outputGain;
    for (let i = 0; i < n; i++) {
      left[i] = softClip(left[i] * g);
      right[i] = softClip(right[i] * g);
    }
    this.stats.voices = this.voices.length;
  }

  private apply(ev: PianoEvent): void {
    switch (ev.type) {
      case 'on':
        this.noteOn(ev.note, ev.velocity);
        break;
      case 'off':
        this.noteOff(ev.note);
        break;
      case 'pedal':
        this.pedal(ev.down);
        break;
      case 'allOff':
        for (const v of this.voices) this.kill(v, this.maskCoef);
        this.pedalDown = false;
        break;
    }
  }

  private pickSample(note: number, velocity: number): Sample | undefined {
    const { notes, samples } = this.bank;
    if (!notes.length) return undefined;
    let best = notes[0];
    for (const m of notes) if (Math.abs(m - note) < Math.abs(best - note) || (Math.abs(m - note) === Math.abs(best - note) && m > best)) best = m;
    const layers = samples.get(best)!;
    return layers.find((s) => velocity >= s.lo && velocity <= s.hi) ?? layers.reduce((a, b) => (Math.abs(b.hi - velocity) < Math.abs(a.hi - velocity) ? b : a));
  }

  private noteOn(note: number, velocity: number): void {
    const s = this.pickSample(note, velocity);
    if (!s) {
      this.stats.noSample++;
      return;
    }
    for (const v of this.voices) if (v.note === note && v.state !== State.Killing) this.kill(v, this.maskCoef);
    let sounding = 0;
    for (const v of this.voices) if (v.state !== State.Killing) sounding++;
    if (sounding >= this.maxVoices) {
      let victim: Voice | undefined;
      for (const v of this.voices) {
        if (v.state === State.Killing) continue;
        const loud = v.env * v.gain * (v.state === State.Held ? 4 : 1); // prefer released voices
        if (!victim || loud < victim.env * victim.gain * (victim.state === State.Held ? 4 : 1)) victim = v;
      }
      if (victim) {
        this.kill(victim, this.stealCoef);
        this.stats.stolen++;
      }
    }
    const vel = Math.max(1, Math.min(127, velocity));
    // the sample already sounds like its layer's loudest velocity; scale down within the layer
    const gain = Math.min(1.5, Math.pow(vel / s.hi, 1.6));
    const pan = Math.max(-1, Math.min(1, (note - 64) / 44)) * 0.35;
    const angle = ((pan + 1) * Math.PI) / 4;
    this.voices.push({
      note, data: s.data, pos: 0, step: Math.pow(2, (note - s.midi) / 12), gain, env: 1, coef: 1, state: State.Held,
      keyDown: true, left: Math.cos(angle) * Math.SQRT2, right: Math.sin(angle) * Math.SQRT2, serial: this.serial++,
    });
    this.stats.started++;
    const n = this.voices.length;
    if (n > this.stats.peakVoices) this.stats.peakVoices = n;
  }

  private noteOff(note: number): void {
    for (const v of this.voices) {
      if (v.note !== note || !v.keyDown || v.state === State.Killing) continue;
      v.keyDown = false;
      if (this.pedalDown) v.state = State.Sustained;
      else this.release(v);
    }
  }

  private pedal(down: boolean): void {
    this.pedalDown = down;
    if (!down) for (const v of this.voices) if (v.state === State.Sustained) this.release(v);
  }

  private release(v: Voice): void {
    if (v.note > HIGHEST_DAMPED) return; // no damper: rings until the sample ends
    v.state = State.Released;
    v.coef = this.releaseCoef;
  }

  private kill(v: Voice, coef: number): void {
    v.state = State.Killing;
    v.coef = Math.min(v.coef, coef);
  }

  private mix(left: Float32Array, right: Float32Array, from: number, to: number): void {
    const voices = this.voices;
    let keep = 0;
    for (let k = 0; k < voices.length; k++) {
      const v = voices[k];
      const d = v.data;
      const last = d.length - 1;
      let pos = v.pos;
      let env = v.env;
      const step = v.step, coef = v.coef, gl = v.gain * v.left, gr = v.gain * v.right;
      let alive = true;
      for (let i = from; i < to; i++) {
        const idx = pos | 0;
        if (idx >= last || env < SILENT) {
          alive = false;
          break;
        }
        const frac = pos - idx;
        const s = (d[idx] + (d[idx + 1] - d[idx]) * frac) * INV16 * env;
        left[i] += s * gl;
        right[i] += s * gr;
        pos += step;
        env *= coef;
      }
      v.pos = pos;
      v.env = env;
      if (alive) voices[keep++] = v;
    }
    voices.length = keep;
  }
}

const ONSET = 0.05; // of the attack's peak
const LEAD_S = 0.001;
/** The recording from a millisecond before the hammer is heard. What comes before is a few milliseconds of room, 25 on
 * some notes, that would only delay the sound. A short ramp keeps the cut silent. */
export function trimmed(data: Int16Array, sampleRate: number): Int16Array {
  const n = Math.min(data.length, Math.round(sampleRate * 0.4));
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(data[i]));
  let at = 0;
  while (at < n && Math.abs(data[at]) < peak * ONSET) at++;
  const lead = Math.round(sampleRate * LEAD_S);
  if (at <= lead || at >= n) return data;
  const out = data.slice(at - lead);
  for (let i = 0; i < lead; i++) out[i] = Math.round((out[i] * i) / lead);
  return out;
}

/** Transparent below 0.8, smoothly limited to +-1 above. */
export function softClip(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.8) return x;
  const y = 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2);
  return x < 0 ? -y : y;
}
