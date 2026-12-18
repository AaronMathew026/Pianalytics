import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type GuideSection, type LibraryEntry, type ScoreJson, type TakeRecord, type TakeSummaryRow } from '../api';
import type { PianoStatus } from '../audio/piano';
import type { TimedNote } from '../audio/scheduler';
import { fmtPercent, fmtRelativeDay, nextSection } from '../format';
import { learnHref } from '../router';
import { Empty, LoadError, Segmented, SectionStrip, StatusBadge, Switch, useLoad } from '../ui';
import { barsToTimeline, pitchRange, toTimeline, type ScoreNote } from '../viz/layout';
import { Transport } from '../viz/transport';
import type { PlayedNote, Verdict } from '../viz/visualiser';

type Mode = 'watch' | 'replay';
type Hands = 'both' | 'L' | 'R';
interface Passage {
  firstBar: number;
  lastBar: number;
  tempoPercent: number;
  hands: Hands;
  label: string;
}
const LEAD_IN = 2.0; // seconds of count-in before the first bar, as in the server's Passage

interface Loaded {
  entry: LibraryEntry;
  score: ScoreJson;
  guide: GuideSection[];
  takes: TakeSummaryRow[];
  audio: { volume: number; reverb: number; play_target: boolean };
}

async function loadAll(piece: string | undefined): Promise<Loaded | 'none'> {
  const [lib, settings] = await Promise.all([api.library(), api.settings()]);
  const entry = piece ? lib.pieces.find((p) => p.piece.id === piece) : (lib.pieces.find((p) => p.piece.last_played_at) ?? lib.pieces[0]);
  if (!entry) return 'none';
  const id = entry.piece.id;
  const [score, guide, takes] = await Promise.all([api.score(id), api.guide(id), api.takes(id)]);
  return { entry, score, guide: guide.guide.sections, takes: takes.takes, audio: settings.settings.audio };
}

/** Learn: the falling-notes practice screen. */
export function LearnScreen({ piece, section }: { piece?: string; section?: string }) {
  const { data, error, reload } = useLoad(() => loadAll(piece), [piece]);
  if (error) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (data === null) return <div className="page" aria-busy="true" />;
  if (data === 'none')
    return (
      <div className="page">
        <Empty title={piece ? 'That piece is not in your library' : 'Nothing to learn yet'} action={<a className="btn primary" href="#/library">Open the Library</a>}>
          Upload a MIDI file in the Library, then choose Learn on its card.
        </Empty>
      </div>
    );
  return <Learn key={data.entry.piece.id + (section ?? '')} data={data} sectionId={section} />;
}

function Learn({ data, sectionId }: { data: Loaded; sectionId?: string }) {
  const { entry, score, guide } = data;
  const progress = entry.sections.find((s) => s.id === sectionId) ?? nextSection(entry.sections);
  const gs = guide.find((s) => s.id === progress?.id) ?? guide[0];
  const sectionPassage = (pct: number): Passage => ({ firstBar: gs.first_bar, lastBar: gs.last_bar, tempoPercent: pct, hands: 'both', label: 'Whole section' });
  const [mode, setMode] = useState<Mode>('watch');
  const [passage, setPassage] = useState<Passage>(() => sectionPassage(progress?.rung ?? 50));
  const [take, setTake] = useState<TakeRecord | null>(null);
  const [hearTake, setHearTake] = useState(true);
  const sectionTakes = useMemo(() => data.takes.filter((t) => t.first_bar >= gs.first_bar && t.last_bar <= gs.last_bar).reverse(), [data.takes, gs]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [transport, setTransport] = useState<Transport | null>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [fps, setFps] = useState(0);
  const [pianoStatus, setPianoStatus] = useState<PianoStatus>({ state: 'idle', loaded: 0, total: 0 });

  useEffect(() => {
    const t = new Transport(canvasRef.current!);
    setTransport(t);
    void t.initAudio(data.audio.volume, data.audio.reverb);
    const offStatus = t.onPianoStatus(setPianoStatus);
    const offEnd = t.onEnd(() => setPlaying(false));
    // the transport bar follows the clock at 10 Hz; the canvas runs on its own loop
    const iv = window.setInterval(() => {
      setNow(t.clock.now());
      setFps(t.loop.fps());
    }, 100);
    (window as unknown as { __pianalytics?: unknown }).__pianalytics = { transport: t };
    return () => {
      window.clearInterval(iv);
      offStatus();
      offEnd();
      t.dispose();
    };
  }, [data.audio.volume, data.audio.reverb]);

  // target notes for the passage (watch) or the take's passage (replay)
  const view = useMemo(() => {
    const p =
      mode === 'replay' && take
        ? { firstBar: take.passage.first_bar, lastBar: take.passage.last_bar, tempoPercent: take.passage.tempo_percent, hands: take.passage.hands, leadIn: take.passage.lead_in, start: take.passage.start }
        : { firstBar: passage.firstBar, lastBar: passage.lastBar, tempoPercent: passage.tempoPercent, hands: passage.hands, leadIn: LEAD_IN, start: score.bars[passage.firstBar - 1]?.start ?? 0 };
    const notes = toTimeline(score.notes as ScoreNote[], p);
    const bars = barsToTimeline(score.bars, p);
    const lastBar = score.bars[Math.min(p.lastBar, score.bars.length) - 1];
    const end = lastBar ? p.leadIn + ((lastBar.end - p.start) * 100) / p.tempoPercent : 0;
    return { notes, bars, duration: end + 1.0 };
  }, [mode, take, passage, score]);

  useEffect(() => {
    if (!transport) return;
    const stage = transport.stage;
    transport.pause();
    setPlaying(false);
    stage.setNotes(view.notes, view.bars);
    transport.duration = view.duration;
    let audio: TimedNote[] = view.notes;
    if (mode === 'replay' && take) {
      stage.mode = 'overlay';
      stage.label = 'Your take over the target';
      const played: PlayedNote[] = take.played.map((n) => ({ pitch: n.pitch, start: n.on, end: n.off, hand: n.hand ?? 'R', verdict: n.verdict as Verdict }));
      const verdicts = new Map<number, Verdict>();
      for (const j of take.judgements) if (j.expected_id !== null) verdicts.set(j.expected_id, j.verdict);
      stage.setTake(played, verdicts);
      if (hearTake) audio = take.played.map((n) => ({ start: n.on, end: n.off, pitch: n.pitch, velocity: n.velocity }));
    } else {
      stage.mode = 'target';
      stage.label = '';
      stage.setNotes(view.notes, view.bars, pitchRange(view.notes.map((n) => n.pitch)));
    }
    transport.setAudioNotes(audio);
    transport.seek(0);
  }, [transport, view, mode, take, hearTake]);

  useEffect(() => {
    if (transport) transport.setMuted(mode === 'watch' && !data.audio.play_target);
  }, [transport, mode, data.audio.play_target]);

  // space toggles play, Home rewinds
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!transport || (e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        void toggle();
      } else if (e.code === 'Home') transport.seek(0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function toggle() {
    if (!transport) return;
    if (transport.playing) {
      transport.pause();
      setPlaying(false);
    } else {
      await transport.play();
      setPlaying(true);
    }
  }

  async function openTake(id: string) {
    setTake(await api.take(entry.piece.id, id));
    setMode('replay');
  }

  const rung = progress?.rung ?? 50;
  return (
    <div className="page learn">
      <div className="page-head">
        <div>
          <div className="eyebrow">Learn</div>
          <h1>{entry.piece.title}</h1>
          <p>
            Section {gs.id.slice(1)} of {guide.length} · bars {gs.first_bar}–{gs.last_bar}
          </p>
          <p className="muted">{gs.summary}</p>
        </div>
        {progress && <StatusBadge s={progress} />}
      </div>

      <div className="learn-grid">
        <section className="stage-panel" aria-label="Falling notes">
          <canvas ref={canvasRef} className="stage" aria-label={`Falling notes for bars ${view.bars[0]?.number ?? ''} to ${view.bars[view.bars.length - 1]?.number ?? ''}`} />
          <div className="transport">
            <button type="button" className="btn primary play" onClick={() => void toggle()} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" className="btn ghost small" onClick={() => transport?.seek(0)}>
              Restart
            </button>
            <input
              className="scrub"
              type="range"
              min={0}
              max={view.duration}
              step={0.01}
              value={Math.min(now, view.duration)}
              onChange={(e) => transport?.seek(Number(e.target.value))}
              aria-label="Position"
            />
            <span className="time">
              {fmtClock(now)} / {fmtClock(view.duration)}
            </span>
            <span className="faint small fps" title="Frames drawn per second">
              {fps ? `${Math.round(fps)} fps` : ''}
            </span>
          </div>
          <div className="stage-foot small">
            <AudioStatus status={pianoStatus} muted={mode === 'watch' && !data.audio.play_target} />
            <span className="legend">
              <i className="sw r" /> right hand <i className="sw l" /> left hand <i className="sw ghost" /> missed <i className="sw wrong" /> wrong
            </span>
          </div>
        </section>

        <aside className="learn-side">
          <section className="panel">
            <Segmented<Mode>
              label="Mode"
              value={mode}
              onChange={(m) => (m === 'replay' && !take && sectionTakes[0] ? void openTake(sectionTakes[0].id) : setMode(m))}
              options={[
                { value: 'watch', label: 'Watch' },
                { value: 'replay', label: 'Replay a take' },
              ]}
            />
            {mode === 'watch' ? (
              <>
                <h3 className="side-h">Tempo ladder</h3>
                <div className="ladder" role="group" aria-label="Tempo ladder">
                  {gs.tempo_ladder.map((r) => (
                    <button
                      key={r.percent}
                      type="button"
                      className={`rung${passage.tempoPercent === r.percent ? ' on' : ''}${r.percent <= rung ? ' reached' : ''}`}
                      aria-pressed={passage.tempoPercent === r.percent}
                      onClick={() => setPassage({ ...passage, tempoPercent: r.percent })}
                    >
                      <span className="numeral">{r.percent}%</span>
                      <span className="small muted">{Math.round(r.bpm)} bpm</span>
                    </button>
                  ))}
                </div>
                <p className="small faint">Your rung for this section: {rung}%. Two clean runs at 100% on separate days master it.</p>
                <h3 className="side-h">Hands</h3>
                <Segmented<Hands>
                  label="Hands"
                  value={passage.hands}
                  onChange={(h) => setPassage({ ...passage, hands: h })}
                  options={[
                    { value: 'both', label: 'Both' },
                    { value: 'R', label: 'Right' },
                    { value: 'L', label: 'Left' },
                  ]}
                />
                <h3 className="side-h">Drills</h3>
                <ul className="drills">
                  <li>
                    <button type="button" className={`drill${passage.label === 'Whole section' ? ' on' : ''}`} onClick={() => setPassage(sectionPassage(passage.tempoPercent))}>
                      <b>Whole section</b>
                      <span className="small muted">
                        bars {gs.first_bar}–{gs.last_bar}, both hands
                      </span>
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      className={`drill${passage.label === 'Whole piece' ? ' on' : ''}`}
                      onClick={() => setPassage({ firstBar: 1, lastBar: score.bars.length, tempoPercent: passage.tempoPercent, hands: 'both', label: 'Whole piece' })}
                    >
                      <b>Whole piece</b>
                      <span className="small muted">
                        bars 1–{score.bars.length}, to listen through
                      </span>
                    </button>
                  </li>
                  {gs.drills.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        className={`drill${passage.label === d.id ? ' on' : ''}`}
                        onClick={() => setPassage({ firstBar: d.first_bar, lastBar: d.last_bar, tempoPercent: d.tempo_percent, hands: d.hands, label: d.id })}
                      >
                        <b>{d.instruction}</b>
                        <span className="small muted">
                          bars {d.first_bar}–{d.last_bar} · {d.hands === 'both' ? 'both hands' : d.hands === 'R' ? 'right hand' : 'left hand'} · {d.tempo_percent}%
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Replay takes={sectionTakes} take={take} onOpen={openTake} hearTake={hearTake} setHearTake={setHearTake} />
            )}
          </section>
          <section className="panel">
            <h3 className="side-h" style={{ marginTop: 0 }}>
              What to watch for
            </h3>
            <ul className="problems">
              {gs.problems.map((p, i) => (
                <li key={i}>
                  <span className="small muted">
                    bars {p.first_bar}–{p.last_bar} · {p.hand === 'both' ? 'both hands' : p.hand === 'R' ? 'right hand' : 'left hand'}
                  </span>
                  {p.description}
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>

      <section className="panel">
        <SectionStrip sections={entry.sections} tall />
        <nav className="section-links" aria-label="Sections">
          {entry.sections.map((s) => (
            <a key={s.id} className={`btn small${s.id === gs.id ? ' primary' : ''}`} href={learnHref(entry.piece.id, s.id)} aria-current={s.id === gs.id ? 'true' : undefined}>
              {s.id} <span className="faint">bars {s.first_bar}–{s.last_bar}</span>
            </a>
          ))}
        </nav>
      </section>
    </div>
  );
}

function Replay({ takes, take, onOpen, hearTake, setHearTake }: { takes: TakeSummaryRow[]; take: TakeRecord | null; onOpen: (id: string) => void; hearTake: boolean; setHearTake: (v: boolean) => void }) {
  if (!takes.length)
    return <p className="small muted" style={{ marginTop: 16 }}>No takes of this section yet. Once you play it through, each take can be replayed here over the target.</p>;
  return (
    <>
      <h3 className="side-h">Takes of this section</h3>
      <ul className="drills takes">
        {takes.slice(0, 8).map((t) => (
          <li key={t.id}>
            <button type="button" className={`drill${take?.id === t.id ? ' on' : ''}`} onClick={() => onOpen(t.id)}>
              <b>
                {fmtPercent(t.note_accuracy)} of notes {t.clean && <span className="badge sage">clean</span>}
              </b>
              <span className="small muted">
                {t.label ?? fmtRelativeDay(t.day)} · {t.tempo_percent}% rung · played at {Math.round(t.played_bpm)} bpm
              </span>
            </button>
          </li>
        ))}
      </ul>
      {take && <TakeFacts take={take} />}
      <div style={{ marginTop: 12 }}>
        <Switch checked={hearTake} onChange={setHearTake} label={hearTake ? 'Hearing the take' : 'Hearing the target'} />
      </div>
    </>
  );
}

function TakeFacts({ take }: { take: TakeRecord }) {
  const counts = { good: 0, early: 0, late: 0, wrong: 0, miss: 0 };
  for (const j of take.judgements) counts[j.verdict]++;
  return (
    <dl className="facts">
      <div>
        <dt>Good</dt>
        <dd>{counts.good}</dd>
      </div>
      <div>
        <dt>Early / late</dt>
        <dd>
          {counts.early} / {counts.late}
        </dd>
      </div>
      <div>
        <dt>Wrong</dt>
        <dd className={counts.wrong ? 'coral' : ''}>{counts.wrong}</dd>
      </div>
      <div>
        <dt>Missed</dt>
        <dd className={counts.miss ? 'coral' : ''}>{counts.miss}</dd>
      </div>
    </dl>
  );
}

function AudioStatus({ status, muted }: { status: PianoStatus; muted: boolean }) {
  if (status.state === 'error') return <span className="error-text">Sound unavailable: {status.error}</span>;
  if (muted) return <span className="muted">Target sound is off in Settings</span>;
  if (status.state === 'loading') return <span className="muted">Loading the grand piano… {status.loaded} of {status.total} samples</span>;
  if (status.state === 'ready') return <span className="muted">Salamander Grand Piano, {status.total} samples</span>;
  return <span className="muted">Preparing sound…</span>;
}

function fmtClock(s: number): string {
  const t = Math.max(0, s);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
}
