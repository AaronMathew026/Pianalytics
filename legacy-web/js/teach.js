// Teaching UI: guide sections, today's plan, coach hints and the 50% demo, weekly recap.
// All decisions come from the server (pianalytics.teaching); this module only shows them.
import { app, clock, loadPassage, paneA, setMode, setPassageControls, togglePlay } from './app.js';
import { liveHooks, startTake } from './live.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, opts) { const r = await fetch(path, opts); if (!r.ok) throw new Error(`${r.status}`); return r.json(); }

let guide = null, states = {}, pollTimer = null;

function heatColor(x) { // 0 -> calm blue-grey, 1 -> hot orange-red
  const h = 210 - 195 * x, l = 22 + 30 * x;
  return `hsl(${h}, ${35 + 45 * x}%, ${l}%)`;
}

async function loadTeaching(info) {
  const pid = info.piece.id;
  const heat = info.overview.heat || [];
  const el = document.getElementById('heat');
  if (el) {
    el.innerHTML = heat.map((x, i) => `<i title="bar ${i + 1}: ${Math.round(x * 100)}" style="background:${heatColor(x)}"></i>`).join('');
    el.insertAdjacentHTML('beforebegin', '<div class="muted" style="font-size:.8em;margin-top:8px">Difficulty by bar</div>');
  }
  await refresh(pid);
}

async function refresh(pid) {
  const [g, prog, plan] = await Promise.all([api(`/api/pieces/${pid}/guide`), api(`/api/pieces/${pid}/progress`), api(`/api/pieces/${pid}/plan`)]);
  guide = g.guide;
  states = Object.fromEntries(prog.sections.map((s) => [s.section_id, s]));
  renderSections(g.status);
  renderPlan(plan);
  const st = g.status.claude || '';
  clearTimeout(pollTimer);
  if (st === 'queued' || st === 'running') pollTimer = setTimeout(() => app.piece && app.piece.id === pid && refresh(pid), 5000);
}

function renderSections(status) {
  const by = guide.generator.kind === 'claude' ? `Claude (${esc(guide.generator.model || '')})` : 'rule-based analyser';
  const claude = status.claude || '';
  const note = claude === 'queued' || claude === 'running' ? ' · Claude is writing a better guide…' : '';
  $('sections').hidden = false;
  $('section-list').innerHTML = `<p class="muted" style="font-size:.8em;margin:0 0 6px">Guide by ${by}${note}</p>` + guide.sections.map((s) => {
    const st = states[s.id] || {};
    const badge = st.status === 'mastered' ? `<span class="badge mastered">mastered</span>${st.next_review ? `<span class="badge review">review ${esc(st.next_review)}</span>` : ''}`
      : st.status === 'retained' ? '<span class="badge mastered">retained</span>'
        : st.status === 'learning' ? `<span class="badge">${st.rung}%${st.rung === 100 ? ` · ${st.clean_days.length}/2 days` : ''}</span>` : '<span class="badge">locked</span>';
    return `<button class="section-item ${st.status === 'locked' ? 'locked' : ''}" data-section="${s.id}">
      <b>${s.id}</b> · bars ${s.first_bar}–${s.last_bar} <span class="diff">${'●'.repeat(s.difficulty)}${'○'.repeat(5 - s.difficulty)}</span>${badge}
      <div class="meta">${esc(s.summary)}</div>
      <div class="meta">${s.problems.map((p) => esc(p.type.replace('_', ' '))).join(' · ')} · ${s.tempo_ladder.map((t) => Math.round(t.bpm)).join('/')} bpm</div></button>`;
  }).join('');
}

function renderPlan(plan) {
  $('plan').hidden = false;
  if (!plan.steps.length) { $('plan-steps').innerHTML = `<li class="muted">${esc(plan.message || 'Nothing planned.')}</li>`; return; }
  $('plan-steps').innerHTML = plan.steps.map((s, i) => `<li><a href="#" data-step="${i}">${esc(s.title)}</a>
    <div class="muted" style="font-size:.85em">${esc(s.why)}</div></li>`).join('');
  $('plan-steps').onclick = (e) => {
    const a = e.target.closest('[data-step]'); if (!a) return;
    e.preventDefault();
    const s = plan.steps[+a.dataset.step];
    setMode('practise');
    setPassageControls({ firstBar: s.first_bar, lastBar: s.last_bar, tempoPercent: s.tempo_percent, hands: s.hands });
    if (s.cold) startTake({ session_step: s.kind }); // retrieval: straight into the take, nothing to copy first
    else { loadPassage({ firstBar: s.first_bar, lastBar: s.last_bar, tempoPercent: s.tempo_percent, hands: s.hands, leadIn: 2, start: app.score.bars[s.first_bar - 1].start }); }
  };
}

$('section-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-section]'); if (!b || !guide) return;
  const s = guide.sections.find((x) => x.id === b.dataset.section), st = states[s.id] || {};
  setPassageControls({ firstBar: s.first_bar, lastBar: s.last_bar, tempoPercent: st.rung || 50, hands: 'both' });
  setMode(app.mode === 'replay' ? 'watch' : app.mode);
});

// coach output after a live take: hint ladder and the worked example
liveHooks.result.push((m) => {
  const fb = m.feedback, pr = m.progress, el = $('feedback');
  if (!fb) return;
  let extra = '';
  if (fb.hint) extra += `<p class="hint"><b>${['', 'Nudge', 'Technique', 'Worked example'][fb.hint_level] || 'Hint'}:</b> ${esc(fb.hint)}</p>`;
  if (fb.demo) extra += `<button class="btn" id="demo-btn">Watch demo: bars ${fb.demo.first_bar}–${fb.demo.last_bar} at 50%, right hand then left</button>`;
  if (pr && pr.events && pr.events.length) extra += `<p class="events">${pr.events.map(esc).join(' · ')}</p>`;
  if (pr && pr.gated_run && !pr.clean && pr.gate.length) extra += `<p class="muted">Not clean yet: ${pr.gate.map(esc).join('; ')}</p>`;
  el.insertAdjacentHTML('beforeend', extra);
  const btn = $('demo-btn');
  if (btn) btn.onclick = () => playDemo(fb.demo);
  if (app.piece) refresh(app.piece.id);
});

/** The worked example: watch mode at 50%, one hand after the other (only ever offered by the coach at level 3). */
function playDemo(demo) {
  const hands = [...demo.hands];
  setMode('watch');
  const next = () => {
    const h = hands.shift(); if (!h) return;
    setPassageControls({ firstBar: demo.first_bar, lastBar: demo.last_bar, tempoPercent: demo.tempo_percent, hands: h });
    loadPassage({ firstBar: demo.first_bar, lastBar: demo.last_bar, tempoPercent: demo.tempo_percent, hands: h, leadIn: 1.0,
      start: app.score.bars[demo.first_bar - 1].start }, { label: h === 'R' ? 'Demo: right hand' : 'Demo: left hand' });
    togglePlay();
    const wait = setInterval(() => { if (!clock.playing) { clearInterval(wait); paneA.label = ''; next(); } }, 200);
  };
  next();
}

// weekly recap
$('recap-btn').addEventListener('click', async () => {
  if (!app.piece) return;
  const show = (r) => {
    $('recap-text').innerHTML = `<pre class="recap">${esc(r.text)}</pre>${r.voice === 'claude' ? '<p class="muted" style="font-size:.8em">Worded by Claude</p>' : ''}`;
  };
  const r = await api(`/api/pieces/${app.piece.id}/recap?voice=1`);
  show(r);
  if (r.voice_status === 'queued' || r.voice_status === 'running') {
    const pid = app.piece.id;
    let tries = 0;
    const poll = setInterval(async () => {
      if (++tries > 40 || !app.piece || app.piece.id !== pid) { clearInterval(poll); return; }
      const again = await api(`/api/pieces/${pid}/recap`);
      if (again.voice === 'claude') { clearInterval(poll); show(again); }
    }, 6000);
  }
});

app.hooks.pieceLoaded.push((info) => loadTeaching(info).catch((err) => {
  // the falling notes and practice still work without the teaching panels
  $('sections').hidden = false;
  $('section-list').innerHTML = `<p class="muted">Could not load the learning guide: ${esc(err.message)}</p>`;
}));
