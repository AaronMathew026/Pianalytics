// A tiny WebAudio synth for playing the target notes (watch mode, the 50% demo). Not used for scoring.
export class Synth {
  constructor() { this.ctx = null; this.muted = false; this.master = null; }
  _ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain(); this.master.gain.value = 0.18; this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  }
  /** Call from a user gesture (browsers keep audio locked until one). */
  unlock() { this._ensure(); }
  note(pitch, duration, velocity = 80) {
    if (this.muted || !this._ensure()) return;
    const t = this.ctx.currentTime, f = 440 * 2 ** ((pitch - 69) / 12);
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.type = 'triangle'; osc.frequency.value = f;
    const peak = 0.25 + 0.75 * (velocity / 127), end = t + Math.min(Math.max(duration, 0.08), 4);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + 0.008);
    g.gain.exponentialRampToValueAtTime(peak * 0.35, t + 0.25); g.gain.exponentialRampToValueAtTime(0.0008, end + 0.15);
    osc.connect(g); g.connect(this.master); osc.start(t); osc.stop(end + 0.2);
  }
}
