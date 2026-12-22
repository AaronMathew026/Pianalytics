import { describe, expect, it } from 'vitest';
import { PianoEngine, trimmed } from './engine';
import { LiveInput } from './live-input';

const RATE = 48000;

describe('the piano, straight from the device', () => {
  it('reads notes, offs and the pedal', () => {
    const i = new LiveInput(RATE);
    expect(i.message(0x91, 60, 90, 5)).toEqual({ type: 'on', note: 60, velocity: 90, frame: 5 });
    expect(i.message(0x91, 60, 0, 6)).toEqual({ type: 'off', note: 60, frame: 6 }); // velocity 0 is an off
    expect(i.message(0x80, 60, 64, 7)).toEqual({ type: 'off', note: 60, frame: 7 });
    expect(i.message(0xb0, 64, 100, 8)).toEqual({ type: 'pedal', down: true, frame: 8 });
    expect(i.message(0xb0, 64, 110, 9)).toBeNull(); // still down
    expect(i.message(0xb0, 64, 0, 10)).toEqual({ type: 'pedal', down: false, frame: 10 });
    expect(i.message(0xb0, 123, 0, 11)).toEqual({ type: 'allOff', frame: 11 });
    expect(i.message(0xe0, 0, 64, 12)).toBeNull(); // pitch bend, clock and the rest
  });
  it('leaves out brushed and bouncing keys when asked to', () => {
    const i = new LiveInput(RATE);
    i.options = { minVelocity: 10, debounceMs: 30 };
    expect(i.message(0x90, 60, 9, 0)).toBeNull();
    expect(i.message(0x90, 60, 80, 0)).not.toBeNull();
    expect(i.message(0x90, 60, 80, 0.02 * RATE)).toBeNull();
    expect(i.message(0x90, 61, 80, 0.02 * RATE)).not.toBeNull();
    expect(i.message(0x90, 60, 80, 0.04 * RATE)).not.toBeNull();
  });
});

describe('two engines, one set of samples', () => {
  const tone = Int16Array.from({ length: 3 * RATE }, (_, i) => 8000 * Math.sin(i / 20));
  it('keeps the player sounding when the piece stops, each with its own pedal', () => {
    const piece = new PianoEngine(RATE), own = new PianoEngine(RATE, 64, piece);
    piece.addSample({ midi: 60, layer: 8, lo: 0, hi: 127, data: tone }); // added after the second engine was made
    const l = new Float32Array(128), r = new Float32Array(128);
    piece.schedule({ type: 'on', note: 60, velocity: 80, frame: 0 }, 0);
    own.schedule({ type: 'on', note: 64, velocity: 80, frame: 0 }, 0);
    own.schedule({ type: 'pedal', down: true, frame: 1 }, 0);
    own.schedule({ type: 'off', note: 64, frame: 2 }, 0);
    piece.schedule({ type: 'allOff', frame: 3 }, 0);
    for (let f = 0; f < RATE; f += 128) (piece.render(l, r, f), own.render(l, r, f));
    expect(piece.stats.voices).toBe(0);
    expect(own.stats.voices).toBe(1); // held by its pedal
  });
});

describe('trimmed', () => {
  it('starts a millisecond before the hammer, without a click', () => {
    const d = new Int16Array(RATE);
    for (let i = 0; i < d.length; i++) d[i] = i < 960 ? 20 : 10000 * Math.sin((i - 960) / 8); // 20 ms of room noise first
    const t = trimmed(d, RATE);
    expect(d.length - t.length).toBeGreaterThan(960 - 60);
    expect(d.length - t.length).toBeLessThan(960);
    expect(t[0]).toBe(0);
  });
  it('leaves a sample alone that starts at once', () => {
    const d = Int16Array.from({ length: 1000 }, () => 9000);
    expect(trimmed(d, RATE)).toBe(d);
  });
});
