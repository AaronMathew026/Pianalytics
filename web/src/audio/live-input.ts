// Raw MIDI from the piano in, engine events out: runs on the audio thread, right before the sound is made.
// Notes that come through the server are already clean. On Android they come straight from the device, so the two
// settings for worn or touchy keys are applied here as well.
import type { PianoEvent } from './engine';

export interface LiveOptions {
  minVelocity: number;
  /** a second strike of a key this soon is contact bounce */
  debounceMs: number;
}

export class LiveInput {
  options: LiveOptions = { minVelocity: 1, debounceMs: 0 };
  private struck = new Map<number, number>(); // pitch -> frame of its last strike
  private pedal = false;

  constructor(private sampleRate: number) {}

  message(status: number, d1: number, d2: number, frame: number): PianoEvent | null {
    const kind = status & 0xf0;
    if (kind === 0x90 && d2 > 0) {
      if (d2 < this.options.minVelocity) return null;
      const last = this.struck.get(d1);
      if (last !== undefined && frame - last < (this.options.debounceMs / 1000) * this.sampleRate) return null;
      this.struck.set(d1, frame);
      return { type: 'on', note: d1, velocity: d2, frame };
    }
    if (kind === 0x90 || kind === 0x80) return { type: 'off', note: d1, frame };
    if (kind === 0xb0 && d1 === 64) {
      const down = d2 >= 64;
      if (down === this.pedal) return null; // half-pedalling pianos send a stream of values
      this.pedal = down;
      return { type: 'pedal', down, frame };
    }
    if (kind === 0xb0 && (d1 === 120 || d1 === 123)) {
      this.pedal = false;
      return { type: 'allOff', frame };
    }
    return null;
  }
}
