import { describe, expect, it } from 'vitest';
import { HIGHEST_DAMPED, PianoEngine, softClip, type Sample } from './engine';
import { NoteScheduler, type TimedNote } from './scheduler';

const RATE = 12000; // small rate keeps the long tests fast; the maths does not depend on it
const BLOCK = 128;

function constSample(midi: number, lo: number, hi: number, seconds = 4, value = 8000): Sample {
  return { midi, layer: hi, lo, hi, data: new Int16Array(Math.round(seconds * RATE)).fill(value) };
}

/** An engine with every third note from A0 to C8 sampled in two layers. */
function engine(maxVoices = 64): PianoEngine {
  const e = new PianoEngine(RATE, maxVoices);
  for (let m = 21; m <= 108; m += 3) {
    e.addSample(constSample(m, 1, 64, 4, 4000));
    e.addSample(constSample(m, 65, 127, 4, 12000));
  }
  return e;
}

function renderFrames(e: PianoEngine, from: number, frames: number): { l: Float32Array; r: Float32Array } {
  const l = new Float32Array(frames), r = new Float32Array(frames);
  for (let off = 0; off < frames; off += BLOCK) {
    const bl = new Float32Array(BLOCK), br = new Float32Array(BLOCK);
    e.render(bl, br, from + off);
    l.set(bl.subarray(0, Math.min(BLOCK, frames - off)), off);
    r.set(br.subarray(0, Math.min(BLOCK, frames - off)), off);
  }
  return { l, r };
}

describe('sampler engine', () => {
  it('starts a note on its exact frame, inside a render block', () => {
    const e = engine();
    e.schedule({ type: 'on', note: 60, velocity: 100, frame: 1000 }, 0);
    const { l } = renderFrames(e, 0, 2048);
    expect(l.findIndex((x) => x !== 0)).toBe(1000);
    expect(e.stats.started).toBe(1);
    expect(e.stats.lateEvents).toBe(0);
  });

  it('counts an event that arrives after its frame as late but still plays it', () => {
    const e = engine();
    e.schedule({ type: 'on', note: 60, velocity: 100, frame: 10 }, 500);
    const { l } = renderFrames(e, 512, 256);
    expect(l[0]).not.toBe(0);
    expect(e.stats.lateEvents).toBe(1);
  });

  it('picks the velocity layer and scales within it', () => {
    const e = engine();
    const peak = (vel: number) => {
      const x = engine();
      x.schedule({ type: 'on', note: 60, velocity: vel, frame: 0 }, 0);
      return Math.max(...renderFrames(x, 0, 256).l);
    };
    expect(peak(127)).toBeGreaterThan(peak(64) * 2); // loud layer at full, soft layer at its top
    expect(peak(64)).toBeGreaterThan(peak(20));
    expect(e).toBeTruthy();
  });

  it('never sounds more than the polyphony limit, stealing without dropping new notes', () => {
    const e = engine(64);
    for (let i = 0; i < 100; i++) e.schedule({ type: 'on', note: 21 + (i % 88), velocity: 80, frame: i * 4 }, 0);
    renderFrames(e, 0, RATE); // a second: every steal has finished its 5 ms fade
    expect(e.stats.started).toBe(100);
    // notes 65-88 each steal the oldest held voice (pitches 21-44); notes 89-100 re-strike 21-32, whose voices
    // were already stolen, so they steal too: 24 + 12
    expect(e.stats.stolen).toBe(36);
    expect(e.stats.voices).toBeLessThanOrEqual(64);
  });

  it('holds released notes while the sustain pedal is down', () => {
    const e = engine();
    e.schedule({ type: 'pedal', down: true, frame: 0 }, 0);
    e.schedule({ type: 'on', note: 60, velocity: 90, frame: 0 }, 0);
    e.schedule({ type: 'off', note: 60, frame: 100 }, 0);
    renderFrames(e, 0, RATE);
    expect(e.stats.voices).toBe(1); // still ringing a second later
    e.schedule({ type: 'pedal', down: false, frame: RATE }, RATE);
    renderFrames(e, RATE, RATE * 2); // release takes ~1.3 s to fall below -80 dB
    expect(e.stats.voices).toBe(0);
  });

  it('releases on key up without the pedal, except above the dampers', () => {
    const e = engine();
    e.schedule({ type: 'on', note: 60, velocity: 90, frame: 0 }, 0);
    e.schedule({ type: 'on', note: HIGHEST_DAMPED + 3, velocity: 90, frame: 0 }, 0);
    e.schedule({ type: 'off', note: 60, frame: 100 }, 0);
    e.schedule({ type: 'off', note: HIGHEST_DAMPED + 3, frame: 100 }, 0);
    renderFrames(e, 0, RATE * 2);
    expect(e.stats.voices).toBe(1); // the undamped one rings on (until its sample ends)
  });

  it('re-striking a key masks the old voice instead of stacking', () => {
    const e = engine();
    for (let i = 0; i < 10; i++) e.schedule({ type: 'on', note: 64, velocity: 90, frame: i * 600 }, 0);
    renderFrames(e, 0, RATE * 2); // the last masked voice needs ~0.55 s (60 ms time constant) to go silent
    expect(e.stats.started).toBe(10);
    expect(e.stats.voices).toBe(1);
  });

  it('soft-clips only above 0.8', () => {
    expect(softClip(0.5)).toBe(0.5);
    expect(softClip(-0.8)).toBe(-0.8);
    expect(softClip(5)).toBeLessThanOrEqual(1);
    expect(softClip(-5)).toBeGreaterThanOrEqual(-1);
  });
});

describe('scheduler', () => {
  const notes: TimedNote[] = [
    { start: 0.0, end: 0.5, pitch: 60, velocity: 80 },
    { start: 0.25, end: 0.3, pitch: 64, velocity: 70 },
    { start: 1.0, end: 2.0, pitch: 67, velocity: 90 },
  ];

  it('sends each note once, when it enters the lookahead window', () => {
    const s = new NoteScheduler(notes, 0.3);
    const sent: { type: string; note: number; when: number }[] = [];
    const toWhen = (t: number) => 10 + t;
    s.pump(0, toWhen, (e) => sent.push(e));
    expect(sent.map((e) => `${e.type}${e.note}@${e.when}`)).toEqual(['on60@10', 'off60@10.5', 'on64@10.25', 'off64@10.3']);
    s.pump(0.2, toWhen, (e) => sent.push(e));
    expect(sent.length).toBe(4);
    s.pump(0.8, toWhen, (e) => sent.push(e));
    expect(sent.slice(4).map((e) => e.note)).toEqual([67, 67]);
    expect(s.done).toBe(true);
  });

  it('restarts from a seek without replaying notes already begun', () => {
    const s = new NoteScheduler(notes, 0.3);
    s.reset(0.1);
    const sent: number[] = [];
    s.pump(0.1, (t) => t, (e) => e.type === 'on' && sent.push(e.note));
    expect(sent).toEqual([64]);
  });
});

describe('no dropped notes over a 5-minute piece', () => {
  it('plays every note of a dense piece fed in irregular 16-40 ms render-loop steps', () => {
    // 3000 notes over 300 s, both hands, chords and runs; deterministic pseudo-random
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const piece: TimedNote[] = [];
    for (let i = 0; i < 3000; i++) {
      const start = (i / 3000) * 300 + rnd() * 0.05;
      piece.push({ start, end: start + 0.05 + rnd() * 1.5, pitch: 21 + Math.floor(rnd() * 88), velocity: 20 + Math.floor(rnd() * 107) });
    }
    const e = engine(64);
    const s = new NoteScheduler(piece, 0.3);
    const startAt = 0.1; // audio time of piece time 0
    let frame = 0;
    let pieceNow = 0;
    const l = new Float32Array(BLOCK), r = new Float32Array(BLOCK);
    while (pieceNow < 302) {
      s.pump(pieceNow, (t) => startAt + t, (ev) => e.schedule({ ...ev, frame: Math.round(ev.when * RATE) } as never, frame));
      const step = 0.016 + rnd() * 0.024; // an uneven render loop
      const until = Math.round((startAt + pieceNow + step) * RATE);
      while (frame < until) {
        e.render(l, r, frame);
        frame += BLOCK;
      }
      pieceNow += step;
    }
    expect(e.stats.started).toBe(3000);
    expect(e.stats.lateEvents).toBe(0);
    expect(e.stats.noSample).toBe(0);
    expect(e.stats.peakVoices).toBeLessThanOrEqual(64 + 64); // sounding <= 64, plus voices fading out
  });
});
