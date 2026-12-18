// AudioWorklet processor: runs PianoEngine on the audio thread. Messages come from piano.ts.
import { PianoEngine, type PianoEvent } from './engine';

declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

type Msg =
  | { type: 'sample'; midi: number; layer: number; lo: number; hi: number; data: Int16Array }
  | { type: 'on'; note: number; velocity: number; when?: number }
  | { type: 'off'; note: number; when?: number }
  | { type: 'pedal'; down: boolean; when?: number }
  | { type: 'allOff' }
  | { type: 'clear' }
  | { type: 'gain'; value: number }
  | { type: 'stats' };

class PianoProcessor extends AudioWorkletProcessor {
  private engine = new PianoEngine(sampleRate, 64);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<Msg | Msg[]>) => {
      for (const m of Array.isArray(e.data) ? e.data : [e.data]) this.handle(m);
    };
  }

  private frameOf(when: number | undefined): number {
    return when === undefined ? currentFrame : Math.round(when * sampleRate);
  }

  private handle(m: Msg): void {
    switch (m.type) {
      case 'sample':
        this.engine.addSample({ midi: m.midi, layer: m.layer, lo: m.lo, hi: m.hi, data: m.data });
        this.port.postMessage({ type: 'loaded', count: this.engine.sampleCount });
        break;
      case 'on':
      case 'off':
      case 'pedal': {
        const ev = { ...m, frame: this.frameOf(m.when) } as PianoEvent & { when?: number };
        delete ev.when;
        this.engine.schedule(ev, currentFrame);
        break;
      }
      case 'allOff':
        this.engine.clearQueue();
        this.engine.schedule({ type: 'allOff', frame: currentFrame }, currentFrame);
        break;
      case 'clear':
        this.engine.clearQueue();
        break;
      case 'gain':
        this.engine.outputGain = m.value;
        break;
      case 'stats':
        this.port.postMessage({ type: 'stats', stats: { ...this.engine.stats } });
        break;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out[0];
    const right = out[1] ?? out[0];
    this.engine.render(left, right, currentFrame);
    return true;
  }
}

registerProcessor('pianalytics-piano', PianoProcessor);
