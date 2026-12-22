// Main-thread side of the sampled grand: loads the samples, owns the AudioContext and the worklet node,
// and maps between the audio clock and performance.now() so the visualiser can follow what is heard.
import workletUrl from './piano-worklet.ts?worker&url';

interface ManifestSample {
  file: string;
  midi: number;
  layer: number;
  velocity: [number, number];
}
interface Manifest {
  sample_rate: number;
  samples: ManifestSample[];
}

const BASE = '/piano/';
// Middle layer first: the piano is playable after a quarter of the download, the rest fills in.
const LAYER_ORDER = [8, 12, 4, 16];

export type PianoStatus = { state: 'idle' | 'loading' | 'ready' | 'error'; loaded: number; total: number; error?: string };

/** One sample, tried three times; null if it will not come. */
async function sample(url: string): Promise<ArrayBuffer | null> {
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.arrayBuffer();
    } catch {
      /* try again */
    }
    await new Promise((f) => window.setTimeout(f, 300 * (k + 1)));
  }
  return null;
}

export class Piano {
  readonly ctx: AudioContext;
  private node: AudioWorkletNode;
  private master: GainNode;
  private wet: GainNode;
  status: PianoStatus = { state: 'idle', loaded: 0, total: 0 };
  private listeners = new Set<(s: PianoStatus) => void>();
  private statsWaiters: ((s: unknown) => void)[] = [];

  private constructor(ctx: AudioContext, node: AudioWorkletNode) {
    this.ctx = ctx;
    this.node = node;
    this.master = new GainNode(ctx, { gain: 0.8 });
    const dry = new GainNode(ctx, { gain: 1 });
    this.wet = new GainNode(ctx, { gain: 0.2 });
    const reverb = new ConvolverNode(ctx, { buffer: roomImpulse(ctx, 2.2) });
    node.connect(dry).connect(this.master);
    node.connect(reverb).connect(this.wet).connect(this.master);
    this.master.connect(ctx.destination);
    node.port.onmessage = (e) => {
      if (e.data.type === 'loaded') this.setStatus({ ...this.status, loaded: e.data.count, state: e.data.count >= this.status.total ? 'ready' : 'loading' });
      if (e.data.type === 'stats') this.statsWaiters.splice(0).forEach((f) => f(e.data.stats));
    };
  }

  static async create(): Promise<Piano> {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'pianalytics-piano', { numberOfInputs: 0, outputChannelCount: [2] });
    return new Piano(ctx, node);
  }

  onStatus(f: (s: PianoStatus) => void): () => void {
    this.listeners.add(f);
    f(this.status);
    return () => this.listeners.delete(f);
  }

  private setStatus(s: PianoStatus) {
    this.status = s;
    this.listeners.forEach((f) => f(s));
  }

  /** Fetch and decode every sample (a few at a time, off the audio thread) and hand them to the worklet. */
  async load(): Promise<void> {
    if (this.status.state !== 'idle' && this.status.state !== 'error') return;
    try {
      const manifest: Manifest = await (await fetch(BASE + 'manifest.json')).json();
      const order = [...manifest.samples].sort((a, b) => LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer) || a.midi - b.midi);
      this.setStatus({ state: 'loading', loaded: 0, total: order.length });
      let next = 0, failed = 0;
      const worker = async () => {
        while (next < order.length) {
          const s = order[next++];
          const buf = await sample(BASE + s.file);
          if (!buf) {
            // the notes around it stand in for one that would not load; without the first layer there is no piano
            if (++failed > order.length / 4) throw new Error('the piano sounds could not be loaded');
            this.setStatus({ ...this.status, total: this.status.total - 1, state: this.status.loaded >= this.status.total - 1 ? 'ready' : 'loading' });
            continue;
          }
          const audio = await this.ctx.decodeAudioData(buf); // resampled to the context's rate
          const f = audio.getChannelData(0);
          const data = new Int16Array(f.length);
          for (let i = 0; i < f.length; i++) data[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
          this.node.port.postMessage({ type: 'sample', midi: s.midi, layer: s.layer, lo: s.velocity[0], hi: s.velocity[1], data }, [data.buffer]);
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
    } catch (e) {
      this.setStatus({ ...this.status, state: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Must be called from a user gesture the first time (browser autoplay rules). */
  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  noteOn(note: number, velocity: number, when?: number) {
    this.node.port.postMessage({ type: 'on', note, velocity, when });
  }
  noteOff(note: number, when?: number) {
    this.node.port.postMessage({ type: 'off', note, when });
  }
  pedal(down: boolean, when?: number) {
    this.node.port.postMessage({ type: 'pedal', down, when });
  }
  /** Send a batch of timed events in one message. */
  send(events: object[]) {
    if (events.length) this.node.port.postMessage(events);
  }
  /** Stop everything now and forget scheduled notes (pause, seek). */
  allOff() {
    this.node.port.postMessage({ type: 'allOff' });
  }
  setVolume(v: number) {
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }
  setReverb(r: number) {
    this.wet.gain.setTargetAtTime(r, this.ctx.currentTime, 0.02);
  }
  stats(): Promise<unknown> {
    return new Promise((res) => {
      this.statsWaiters.push(res);
      this.node.port.postMessage({ type: 'stats' });
    });
  }

  /** Audio-clock time being heard at performance.now() == perfMs (includes the output latency). */
  audioTimeAt(perfMs: number): number {
    const ts = this.ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime !== undefined && ts.performanceTime) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    return this.ctx.currentTime + (perfMs - performance.now()) / 1000 - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }
  /** performance.now() at which audio-clock time `t` will be heard. */
  perfTimeOf(t: number): number {
    const ts = this.ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime !== undefined && ts.performanceTime) return ts.performanceTime + (t - ts.contextTime) * 1000;
    return performance.now() + (t - this.ctx.currentTime + (this.ctx.outputLatency || this.ctx.baseLatency || 0)) * 1000;
  }
}

/** A short stereo room: decaying noise, darker as it decays. Generated, so no impulse file to license. */
function roomImpulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    let seed = c ? 0x9e3779b9 : 0x7f4a7c15;
    for (let i = 0; i < n; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = seed / 2 ** 31 - 1;
      const t = i / n;
      const k = 0.15 + 0.75 * t; // more smoothing (darker) later in the tail
      lp += (white - lp) * (1 - k);
      d[i] = lp * Math.pow(1 - t, 2.2) * (i < ctx.sampleRate * 0.012 ? i / (ctx.sampleRate * 0.012) : 1);
    }
  }
  return buf;
}

let shared: Promise<Piano> | null = null;
/** The one piano for the app, created on first use. */
export function getPiano(): Promise<Piano> {
  shared ??= Piano.create().catch((e) => {
    shared = null;
    throw e;
  });
  return shared;
}
