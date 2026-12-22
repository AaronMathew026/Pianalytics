// AudioWorklet processor: runs two PianoEngines on the audio thread, one for the piece (output 0) and one for the
// player's own notes (output 1), so pausing a piece never cuts what is being played and each has its own pedal and
// volume. They share the samples. Messages come from piano.ts, and the player's notes also over ports of their own,
// which the page's main thread has no part in.
import { PianoEngine, type PianoEvent } from './engine';
import { LiveInput, type LiveOptions } from './live-input';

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
  | { type: 'live'; midi: [number, number, number] }
  | { type: 'livePort'; port: MessagePort }
  | { type: 'liveOptions'; options: LiveOptions }
  | { type: 'allOff' }
  | { type: 'clear' }
  | { type: 'gain'; value: number }
  | { type: 'stats' };

class PianoProcessor extends AudioWorkletProcessor {
  private engine = new PianoEngine(sampleRate, 64);
  private live = new PianoEngine(sampleRate, 64, this.engine);
  private input = new LiveInput(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<Msg | Msg[]>) => {
      for (const m of Array.isArray(e.data) ? e.data : [e.data]) this.handle(m);
    };
  }

  private frameOf(when: number | undefined): number {
    return when === undefined ? currentFrame : Math.round(when * sampleRate);
  }

  private play(status: number, d1: number, d2: number): void {
    const ev = this.input.message(status, d1, d2, currentFrame);
    if (ev) this.live.schedule(ev, currentFrame);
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
      case 'live':
        this.play(...m.midi);
        break;
      case 'livePort': {
        // from a worker: [status, data1, data2]. From the Android shell, which can only send text: "144,60,90", and
        // "ping", answered so that it knows the notes arrive here and need not go through the page
        const port = m.port;
        port.onmessage = (e: MessageEvent<[number, number, number] | string>) => {
          if (e.data === 'ping') return port.postMessage('pong');
          const d = typeof e.data === 'string' ? e.data.split(',').map(Number) : e.data;
          this.play(d[0], d[1], d[2]);
        };
        break;
      }
      case 'liveOptions':
        this.input.options = m.options;
        break;
      case 'allOff':
        this.engine.clearQueue();
        this.engine.schedule({ type: 'allOff', frame: currentFrame }, currentFrame);
        break;
      case 'clear':
        this.engine.clearQueue();
        break;
      case 'gain':
        this.engine.outputGain = this.live.outputGain = m.value;
        break;
      case 'stats':
        this.port.postMessage({ type: 'stats', stats: { ...this.engine.stats, live: { ...this.live.stats } } });
        break;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.engine.render(outputs[0][0], outputs[0][1] ?? outputs[0][0], currentFrame);
    this.live.render(outputs[1][0], outputs[1][1] ?? outputs[1][0], currentFrame);
    return true;
  }
}

registerProcessor('pianalytics-piano', PianoProcessor);
