// App wiring: piece library, transport, modes. Rendering lives in visualiser.js; scoring lives in Python.
import { barsToTimeline, lowerBound, pitchRange, toTimeline } from './layout.js';
import { Synth } from './synth.js';
import { Clock, Loop, Pane, TakePlayer } from './visualiser.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const LEAD_IN = 2.0;

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const fmt = (s) => { s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const clock = new Clock();
export const loop = new Loop(clock);
export const paneA = loop.add(new Pane($('pane-a'), { mode: 'target' }));
export const paneB = loop.add(new Pane($('pane-b'), { mode: 'played', label: 'Your playing' }));
const synth = new Synth();

export const app = {
  piece: null, score: null, guide: null, mode: 'watch', passage: null, endTime: 0, take: null, player: null,
  hooks: { modeChanged: [], pieceLoaded: [] },
};
window.__viz = { clock, loop, paneA, paneB, app }; // used by the evidence/automation scripts

// ---------------------------------------------------------------------------------------------------
// Passage (bars, tempo, hands) -> timeline
export function passageFromControls() {
  const bars = app.score.bars;
  let first = Math.max(1, Math.min(bars.length, +$('bar-from').value || 1));
  let last = Math.max(first, Math.min(bars.length, +$('bar-to').value || bars.length));
  return { firstBar: first, lastBar: last, tempoPercent: +$('tempo').value, hands: $('hands').value, leadIn: LEAD_IN, start: bars[first - 1].start };
}

export function setPassageControls(p) {
  $('bar-from').value = p.firstBar; $('bar-to').value = p.lastBar; $('tempo').value = String(p.tempoPercent); $('hands').value = p.hands || 'both';
}

export function loadPassage(p, { label = '' } = {}) {
  const sc = app.score;
  const scale = 100 / p.tempoPercent;
  const notes = toTimeline(sc.notes, p);
  const allInBars = sc.notes.filter((n) => n.bar >= p.firstBar && n.bar <= p.lastBar).map((n) => n.pitch);
  const range = pitchRange(allInBars);
  paneA.label = label;
  paneA.setNotes(notes, barsToTimeline(sc.bars, p), range);
  app.passage = p; app.range = range;
  app.endTime = p.leadIn + (sc.bars[p.lastBar - 1].end - p.start) * scale + 0.5;
  $('seek').max = String(app.endTime);
  clock.pause(); clock.seek(0); setPlayLabel();
}

// ---------------------------------------------------------------------------------------------------
// Modes
export function setMode(mode) {
  app.mode = mode;
  for (const b of document.querySelectorAll('.mode')) b.classList.toggle('active', b.dataset.mode === mode);
  $('pane-b').hidden = mode !== 'replay';
  $('live-bar').hidden = mode !== 'practise';
  if (app.player) { app.player = null; }
  for (const f of app.hooks.modeChanged) f(mode);
  if (!app.score) return;
  if (mode === 'watch') { paneA.resetStates(); loadPassage(passageFromControls()); }
  if (mode === 'replay') { showTakes(); if (app.take) setupReplay(app.take); }
}

function setupReplay(take) {
  app.take = take;
  const tp = take.passage;
  const p = { firstBar: tp.first_bar, lastBar: tp.last_bar, tempoPercent: tp.tempo_percent, hands: tp.hands, leadIn: tp.lead_in, start: tp.start };
  setPassageControls(p);
  loadPassage(p, { label: 'Target' });
  const played = take.played.map((n, i) => ({ id: i, pitch: n.pitch, start: n.on, end: n.off, hand: n.hand || 'R', verdict: n.verdict, bar: n.bar }));
  paneB.setNotes(played, barsToTimeline(app.score.bars, p), app.range);
  const events = [];
  for (const j of take.judgements) {
    if (j.verdict === 'wrong') events.push({ t: j.time, kind: 'wrong', pitch: j.pitch });
    else events.push({ t: j.time, kind: j.verdict, id: j.expected_id });
  }
  app.player = new TakePlayer(clock, events, (e) => {
    if (e.kind === 'wrong') { paneA.flash(e.pitch, e.t); paneB.flash(e.pitch, e.t); } else paneA.setState(e.id, e.kind, e.t);
  }, () => { paneA.resetStates(); paneB.flashes = []; });
  showFeedback(take.summary, take.feedback);
}

export function showFeedback(summary, feedback) {
  const el = $('feedback');
  if (!summary) { el.hidden = true; return; }
  const pct = (x) => `${Math.round(x * 100)}%`;
  const worst = [...summary.bars].filter((b) => b.expected).sort((a, b) => a.accuracy - b.accuracy).slice(0, 3);
  el.innerHTML = `${feedback ? `<p class="diag">${esc(feedback.diagnosis)}</p><p class="drill">Drill: ${esc(feedback.drill)}</p>` : ''}
    <div class="stats"><span>Notes <b>${pct(summary.note_accuracy)}</b></span><span>Good <b>${summary.good}</b></span>
    <span>Early <b>${summary.early}</b></span><span>Late <b>${summary.late}</b></span><span>Wrong <b>${summary.wrong}</b></span>
    <span>Missed <b>${summary.miss}</b></span><span>Timing <b>±${Math.round(summary.timing_error_beats * 100)}% beat</b></span>
    <span>Tempo <b>${Math.round(summary.played_bpm)} bpm</b></span>
    <span>Weakest bars <b>${worst.map((b) => `${b.bar} (${pct(b.accuracy)})`).join(', ') || '–'}</b></span></div>`;
  el.hidden = false;
}

// ---------------------------------------------------------------------------------------------------
// Library
async function refreshPieces(selectId) {
  const { pieces } = await api('/api/pieces');
  const sel = $('piece-select');
  sel.innerHTML = '<option value="">Choose a piece…</option>' + pieces.map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('');
  if (selectId) sel.value = selectId;
  return pieces;
}

export async function selectPiece(id) {
  if (!id) return;
  const [info, score] = await Promise.all([api(`/api/pieces/${id}`), api(`/api/pieces/${id}/score`)]);
  app.piece = info.piece; app.score = score; app.take = null;
  $('piece-select').value = id;
  const o = info.overview;
  $('overview').innerHTML = `<h2>Piece</h2><dl class="kv"><dt>Title</dt><dd>${esc(o.title)}</dd><dt>Key</dt><dd>${esc(o.key)}${o.key_source === 'estimated' ? ' <span class="muted">(estimated)</span>' : ''}</dd>
    <dt>Metre</dt><dd>${esc(o.time_signature)}</dd><dt>Tempo</dt><dd>${o.tempo_bpm} bpm${o.tempo_changes ? ` (+${o.tempo_changes} changes)` : ''}</dd>
    <dt>Length</dt><dd>${o.bars} bars, ${fmt(o.duration_s)}</dd><dt>Notes</dt><dd>${o.note_count} (RH ${o.notes_per_hand.R}, LH ${o.notes_per_hand.L})</dd></dl><div id="heat" class="heat"></div>`;
  $('bar-from').max = $('bar-to').max = String(score.bars.length);
  setPassageControls({ firstBar: 1, lastBar: score.bars.length, tempoPercent: 100, hands: 'both' });
  for (const f of app.hooks.pieceLoaded) await f(info);
  setMode(app.mode);
}

async function showTakes() {
  if (!app.piece) return;
  const { takes } = await api(`/api/pieces/${app.piece.id}/takes`);
  $('takes').hidden = takes.length === 0;
  $('take-list').innerHTML = takes.map((t) => `<button class="take-item" data-take="${esc(t.id)}">${esc(t.label || t.id)}
    <div class="meta muted">bars ${t.passage.first_bar}–${t.passage.last_bar} · ${t.passage.tempo_percent}% · ${Math.round(t.note_accuracy * 100)}% notes</div></button>`).join('');
}
export async function openTake(takeId) {
  const take = await api(`/api/pieces/${app.piece.id}/takes/${takeId}`);
  app.take = take;
  if (app.mode !== 'replay') setMode('replay'); else setupReplay(take);
}

// ---------------------------------------------------------------------------------------------------
// Transport and per-tick work
function setPlayLabel() { $('play').textContent = clock.playing ? 'Pause' : 'Play'; }
export function togglePlay() {
  if (!app.score || app.mode === 'practise') return;
  synth.unlock();
  if (!clock.playing && clock.now() >= app.endTime - 0.01) clock.seek(0);
  if (clock.playing) clock.pause(); else { lastSoundT = clock.now(); clock.play(); }
  setPlayLabel();
}

let lastSoundT = 0, lastUi = 0;
loop.onUpdate((now) => {
  if (app.player) app.player.update(now);
  if (clock.playing && app.mode !== 'practise') {
    if (app.mode === 'watch' && now > lastSoundT) { // play the target notes that just reached the hit line
      const st = paneA.starts;
      for (let i = lowerBound(st, lastSoundT); i < st.length && st[i] <= now; i++) {
        const n = paneA.notes[i];
        if (now - n.start < 0.1) synth.note(n.pitch, n.end - n.start);
      }
    }
    lastSoundT = now;
    if (now >= app.endTime) { clock.pause(); setPlayLabel(); }
  }
  const wall = performance.now();
  if (wall - lastUi > 100) {
    lastUi = wall;
    $('time').textContent = `${fmt(now)} / ${fmt(app.endTime)}`;
    if (document.activeElement !== $('seek')) $('seek').value = String(now);
  }
});

setInterval(() => {
  const s = loop.stats();
  $('fps').textContent = s.frames ? `${s.fps.toFixed(0)} fps · draw ${s.draw_p50.toFixed(1)} ms` : '–';
}, 500);

$('play').addEventListener('click', togglePlay);
$('restart').addEventListener('click', () => { clock.seek(0); lastSoundT = 0; });
$('seek').addEventListener('input', (e) => { clock.seek(+e.target.value); lastSoundT = +e.target.value; });
$('mute').addEventListener('change', (e) => { synth.muted = e.target.checked; });
for (const id of ['bar-from', 'bar-to', 'tempo', 'hands']) {
  $(id).addEventListener('change', () => { if (app.score && app.mode !== 'replay') { paneA.resetStates(); loadPassage(passageFromControls()); for (const f of app.hooks.modeChanged) f(app.mode); } });
}
for (const b of document.querySelectorAll('.mode')) b.addEventListener('click', () => setMode(b.dataset.mode));
$('piece-select').addEventListener('change', (e) => selectPiece(e.target.value));
$('take-list').addEventListener('click', (e) => { const b = e.target.closest('[data-take]'); if (b) openTake(b.dataset.take); });
$('upload').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const fd = new FormData(); fd.append('file', f);
  try {
    const res = await api('/api/pieces', { method: 'POST', body: fd });
    await refreshPieces(res.piece.id); await selectPiece(res.piece.id);
  } catch (err) { alert(`Import failed: ${err.message}`); }
  e.target.value = '';
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) { e.preventDefault(); togglePlay(); }
});

// ---------------------------------------------------------------------------------------------------
// Boot. URL parameters drive automation: ?piece=<id>&mode=watch|replay|practise&take=<id>&autoplay=1&t=<seconds>
export async function boot() {
  loop.start();
  const pieces = await refreshPieces();
  const pid = params.get('piece') || (pieces[0] && pieces[0].id);
  if (params.get('mode')) app.mode = params.get('mode');
  if (pid) await selectPiece(pid);
  if (params.get('take')) await openTake(params.get('take'));
  if (params.get('t')) clock.seek(+params.get('t'));
  if (params.get('autoplay') === '1') { synth.muted = true; $('mute').checked = true; togglePlay(); }
  window.__viz.ready = true;
}
