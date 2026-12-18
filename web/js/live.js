// Practise mode: live takes over /ws/play. The server scores; this module only draws what it is told.
// Inputs: the virtual keyboard (computer keys, mouse/touch on the on-screen keys), the simulated pianist
// (server-side replay of the file), or the USB MIDI piano (read by the server through mido/rtmidi).
import { app, clock, loadPassage, paneA, passageFromControls, showFeedback } from './app.js';
import { Synth } from './synth.js';

const $ = (id) => document.getElementById(id);
const synth = new Synth();
let ws = null, active = false, octave = 60;
const held = new Set();
// Latency measurement. Server timestamps are mapped onto this page's performance.now() clock with an
// NTP-style offset (lowest round-trip ping wins), so no comparison between two different clocks is needed.
const latency = []; // ms from the note reaching the server to the start of the frame that draws it
const keyLatency = []; // virtual keyboard only: ms from keydown to the frame that draws its verdict
const keyDownAt = new Map(); // pitch -> performance.now() at keydown
let clockOffset = null, bestRtt = Infinity, pingTimer = null; // offset = server_ms - page_ms
window.__viz.liveLatency = latency;
window.__viz.liveLatencyStats = () => ({ server_input_to_frame: stats(latency), key_to_frame: stats(keyLatency),
  clock_sync_rtt_ms: Number.isFinite(bestRtt) ? +bestRtt.toFixed(2) : null });

function ping() { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', client: performance.now() })); }

// computer keyboard -> semitone offset (two rows, like a piano: white keys on a s d f..., black on w e t...)
const KEYMAP = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
  KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17 };

function setStatus(text) { $('live-status').textContent = text; }

function connect() {
  if (ws && ws.readyState <= 1) return Promise.resolve(ws);
  return new Promise((resolve, reject) => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/play`);
    ws.onopen = () => { for (let i = 0; i < 5; i++) setTimeout(ping, i * 50); resolve(ws); };
    ws.onerror = () => reject(new Error('WebSocket failed'));
    ws.onclose = () => { if (active) endUi('Connection closed'); };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  });
}

function onMessage(m) {
  switch (m.type) {
    case 'pong': {
      const now = performance.now(), rtt = now - m.client;
      if (rtt < bestRtt) { bestRtt = rtt; clockOffset = m.server_ms - (m.client + rtt / 2); }
      break;
    }
    case 'started': {
      active = true;
      clearInterval(pingTimer); pingTimer = setInterval(ping, 2000);
      paneA.resetStates();
      $('feedback').hidden = true; // the previous take's result
      // the take timeline: 0 when the take started on the server; the simulator starts a moment later
      clock.anchor(-(m.starts_in || 0), performance.now());
      app.endTime = m.end_time;
      $('live-start').disabled = true; $('live-stop').disabled = false;
      setStatus(m.source === 'midi' ? `Listening to ${m.port}` : m.source === 'simulator' ? 'Simulated pianist playing' : 'Play along: keys A–; (Z/X change octave) or click the keyboard');
      break;
    }
    case 'judgement': {
      if (m.verdict === 'miss') { paneA.setState(m.expected_id, 'miss', m.time); break; }
      if (m.verdict === 'wrong') { paneA.flash(m.pitch, clock.now()); paneA.pressed.set(m.pitch, { verdict: 'wrong', hand: m.hand }); }
      else { paneA.setState(m.expected_id, m.verdict, m.time); paneA.pressed.set(m.pitch, { verdict: m.verdict, hand: m.hand || 'R' }); }
      if (app.liveSource === 'simulator') synth.note(m.pitch, 0.3, m.velocity || 80);
      if (m.wall_ms && clockOffset !== null) { const at = m.wall_ms - clockOffset; requestAnimationFrame((ts) => { latency.push(ts - at); }); }
      const down = keyDownAt.get(m.pitch);
      if (down !== undefined) { keyDownAt.delete(m.pitch); requestAnimationFrame((ts) => { keyLatency.push(ts - down); }); }
      break;
    }
    case 'note_off': paneA.pressed.delete(m.pitch); break;
    case 'result': {
      endUi('');
      showFeedback(m.summary, m.feedback);
      const s = stats(latency), k = stats(keyLatency);
      setStatus(`Saved take. Input→frame p95 ${s.p95 ?? '–'} ms (${s.count} notes)${k.count ? `; key→frame p95 ${k.p95} ms` : ''}; server part p95 ${m.latency_ms.p95 ?? '–'} ms`);
      for (const f of liveHooks.result) f(m);
      break;
    }
    case 'error': endUi(m.message); break;
    default: break;
  }
}

export const liveHooks = { result: [] };

function stats(arr) {
  if (!arr.length) return { count: 0 };
  const v = [...arr].sort((a, b) => a - b);
  const q = (p) => +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(1);
  return { count: v.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: +v[v.length - 1].toFixed(1), over_20ms: v.filter((x) => x > 20).length };
}

function endUi(msg) {
  clearInterval(pingTimer);
  active = false; clock.pause(); paneA.pressed.clear(); held.clear();
  $('live-start').disabled = false; $('live-stop').disabled = true;
  if (msg) setStatus(msg);
}

export async function startTake(extra = {}) {
  if (!app.score) return;
  const p = passageFromControls();
  loadPassage(p);
  latency.length = 0; keyLatency.length = 0; keyDownAt.clear();
  bestRtt = Infinity; clockOffset = null; // re-sync per take: the two clocks drift apart over a long session
  ping();
  app.liveSource = extra.source || $('source').value;
  synth.muted = $('mute').checked;
  synth.unlock();
  await connect();
  ws.send(JSON.stringify({ type: 'start', piece_id: app.piece.id, first_bar: p.firstBar, last_bar: p.lastBar,
    tempo_percent: p.tempoPercent, hands: p.hands, source: app.liveSource, port: $('midi-port').value || null, lead_in: p.leadIn, ...extra }));
}

function stopTake() { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'stop' })); }

function sendNote(kind, pitch, velocity = 80) {
  if (!active || !ws || ws.readyState !== 1 || app.liveSource !== 'virtual') return;
  if (kind === 'on') { keyDownAt.set(pitch, performance.now()); synth.note(pitch, 0.4, velocity); } // no sound of its own
  ws.send(JSON.stringify({ type: 'note', kind, pitch, velocity }));
}

// computer keyboard
window.addEventListener('keydown', (e) => {
  if (app.mode !== 'practise' || e.repeat || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'KeyZ') { octave = Math.max(24, octave - 12); return; }
  if (e.code === 'KeyX') { octave = Math.min(96, octave + 12); return; }
  const off = KEYMAP[e.code];
  if (off === undefined) return;
  const pitch = octave + off;
  if (held.has(pitch)) return;
  held.add(pitch); sendNote('on', pitch);
});
window.addEventListener('keyup', (e) => {
  const off = KEYMAP[e.code];
  if (off === undefined) return;
  const pitch = octave + off;
  if (held.delete(pitch)) sendNote('off', pitch);
});

// mouse / touch on the drawn keyboard
function pitchAt(ev) {
  const r = $('pane-a').getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top, kb = paneA.kb;
  if (!kb || y < paneA.hitY) return null;
  const inBlackZone = y < paneA.hitY + paneA.kbH * 0.62;
  let white = null;
  for (let p = kb.lo; p <= kb.hi; p++) {
    if (x < kb.x[p] || x >= kb.x[p] + kb.w[p]) continue;
    if (kb.black[p]) { if (inBlackZone) return p; } else white = p;
  }
  return white;
}
let pointerPitch = null;
$('pane-a').addEventListener('pointerdown', (e) => { if (app.mode !== 'practise') return; const p = pitchAt(e); if (p !== null) { pointerPitch = p; sendNote('on', p); } });
window.addEventListener('pointerup', () => { if (pointerPitch !== null) { sendNote('off', pointerPitch); pointerPitch = null; } });

// controls
$('live-start').addEventListener('click', () => startTake().catch((err) => setStatus(err.message)));
$('live-stop').addEventListener('click', stopTake);
$('source').addEventListener('change', async () => {
  const midi = $('source').value === 'midi';
  $('midi-port').hidden = !midi;
  if (midi) {
    const r = await (await fetch('/api/midi/ports')).json();
    $('midi-port').innerHTML = r.ports.length ? r.ports.map((p) => `<option>${p.replace(/</g, '&lt;')}</option>`).join('') : '<option value="">No MIDI inputs found</option>';
    setStatus(r.available ? (r.ports.length ? '' : 'Connect the piano by USB, switch it on, then choose the source again.') : `MIDI backend unavailable: ${r.error}`);
  }
});
app.hooks.modeChanged.push((mode) => {
  if (mode !== 'practise' && active) stopTake();
  if (mode === 'practise' && app.score) { paneA.resetStates(); loadPassage(passageFromControls()); setStatus('Choose an input and start a take.'); }
});
