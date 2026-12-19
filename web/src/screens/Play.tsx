import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type TakeRecord } from '../api';
import type { PianoStatus } from '../audio/piano';
import type { TimedNote } from '../audio/scheduler';
import { fmtPercent, fmtRelativeDay } from '../format';
import { loadCourse, type Course } from '../learn/course';
import { learnHref, navigate, pieceHref, playHref } from '../router';
import { BackButton, Kbd, LoadError, Segmented, Switch, useLoad } from '../ui';
import { barsToTimeline, pitchRange, toTimeline, type ScoreNote } from '../viz/layout';
import { Transport } from '../viz/transport';
import type { PlayedNote, Verdict } from '../viz/visualiser';

type Hands = 'both' | 'L' | 'R';
const LEAD_IN = 1.0; // a second of falling notes before the first bar
const TEMPO_MIN = 25, TEMPO_MAX = 150;

/** Play a piece (or one section of it) with the falling notes: play, pause, restart, tempo, hands, loop. */
export function PlayScreen({ piece, take, section }: { piece: string; take?: string; section?: string }) {
  const { data, error, reload } = useLoad(() => loadCourse(piece), [piece]);
  if (error)
    return (
      <div className="page">
        <BackButton fallback="#/library" fallbackLabel="Library" />
        <LoadError error={error} retry={reload} />
      </div>
    );
  if (!data) return <div className="page" aria-busy="true" />;
  return <Player course={data} takeId={take} sectionId={section} />;
}

function Player({ course, takeId, sectionId }: { course: Course; takeId?: string; sectionId?: string }) {
  const { entry, score, guide, takes, settings } = course;
  const piece = entry.piece;
  const [range, setRange] = useState<string>(sectionId ?? 'all'); // 'all' or a section id
  const [tempo, setTempo] = useState(100);
  const [hands, setHands] = useState<Hands>('both');
  const [loop, setLoop] = useState(false);
  const [take, setTake] = useState<TakeRecord | null>(null);
  const [hearTake, setHearTake] = useState(true);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [transport, setTransport] = useState<Transport | null>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [pianoStatus, setPianoStatus] = useState<PianoStatus>({ state: 'idle', loaded: 0, total: 0 });
  const loopRef = useRef(loop);
  loopRef.current = loop;

  useEffect(() => {
    if (takeId) api.take(piece.id, takeId).then(setTake, () => setTake(null));
    else setTake(null);
  }, [piece.id, takeId]);

  useEffect(() => {
    const t = new Transport(canvasRef.current!);
    setTransport(t);
    void t.initAudio(settings.settings.audio.volume, settings.settings.audio.reverb);
    t.setMuted(false); // this screen is for listening, whatever the "play target" setting says
    const offStatus = t.onPianoStatus(setPianoStatus);
    const offEnd = t.onEnd(() => {
      if (loopRef.current) {
        t.seek(0);
        void t.play();
      } else setPlaying(false);
    });
    const iv = window.setInterval(() => setNow(t.clock.now()), 100);
    (window as unknown as { __pianalytics?: unknown }).__pianalytics = { transport: t };
    return () => {
      window.clearInterval(iv);
      offStatus();
      offEnd();
      t.dispose();
    };
  }, [settings.settings.audio.volume, settings.settings.audio.reverb]);

  // what is on screen: a take over its passage, or the chosen range at the chosen tempo
  const view = useMemo(() => {
    const sec = guide.sections.find((s) => s.id === range);
    const p = take
      ? { firstBar: take.passage.first_bar, lastBar: take.passage.last_bar, tempoPercent: take.passage.tempo_percent, hands: take.passage.hands, leadIn: take.passage.lead_in, start: take.passage.start }
      : { firstBar: sec?.first_bar ?? 1, lastBar: sec?.last_bar ?? score.bars.length, tempoPercent: tempo, hands, leadIn: LEAD_IN, start: score.bars[(sec?.first_bar ?? 1) - 1]?.start ?? 0 };
    const notes = toTimeline(score.notes as ScoreNote[], p);
    const bars = barsToTimeline(score.bars, p);
    const last = score.bars[Math.min(p.lastBar, score.bars.length) - 1];
    const end = last ? p.leadIn + ((last.end - p.start) * 100) / p.tempoPercent : 0;
    // keep the keyboard the same width whichever hand is shown
    const all = toTimeline(score.notes as ScoreNote[], { ...p, hands: 'both' });
    return { notes, bars, duration: end + 0.8, p, range: pitchRange(all.map((n) => n.pitch)) };
  }, [take, range, tempo, hands, score, guide]);

  // a new view keeps the place in the music: map the old position to the same score time
  const prevView = useRef<typeof view | null>(null);
  useEffect(() => {
    if (!transport) return;
    const stage = transport.stage;
    const was = transport.playing;
    const old = prevView.current;
    let at = 0;
    if (old && !take && old.p.firstBar === view.p.firstBar && old.p.lastBar === view.p.lastBar) {
      const scoreT = old.p.start + ((transport.clock.now() - old.p.leadIn) * old.p.tempoPercent) / 100;
      at = Math.max(0, view.p.leadIn + ((scoreT - view.p.start) * 100) / view.p.tempoPercent);
    }
    prevView.current = view;
    transport.pause();
    transport.duration = view.duration;
    let audio: TimedNote[] = view.notes;
    if (take) {
      stage.setNotes(view.notes, view.bars);
      stage.mode = 'overlay';
      stage.label = 'Your take over the score';
      const played: PlayedNote[] = take.played.map((n) => ({ pitch: n.pitch, start: n.on, end: n.off, hand: n.hand ?? 'R', verdict: n.verdict as Verdict }));
      const verdicts = new Map<number, Verdict>();
      for (const j of take.judgements) if (j.expected_id !== null) verdicts.set(j.expected_id, j.verdict);
      stage.setTake(played, verdicts);
      if (hearTake) audio = take.played.map((n) => ({ start: n.on, end: n.off, pitch: n.pitch, velocity: n.velocity }));
    } else {
      stage.mode = 'target';
      stage.label = '';
      stage.setNotes(view.notes, view.bars, view.range);
    }
    transport.setAudioNotes(audio);
    transport.seek(Math.min(at, view.duration));
    if (was) void transport.play().then(() => setPlaying(true));
    else setPlaying(false);
  }, [transport, view, take, hearTake]);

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
  const nudgeTempo = (d: number) => setTempo((t) => Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, t + d)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!transport || (e.target as HTMLElement).closest('input, select, textarea, dialog') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        void toggle();
      } else if (e.code === 'Home' || e.key === 'r') transport.seek(0);
      else if (e.code === 'ArrowLeft') transport.seek(transport.clock.now() - 5);
      else if (e.code === 'ArrowRight') transport.seek(transport.clock.now() + 5);
      else if (!take && (e.key === '+' || e.key === '=')) nudgeTempo(5);
      else if (!take && (e.key === '-' || e.key === '_')) nudgeTempo(-5);
      else if (e.key === 'l') setLoop((l) => !l);
      else if (e.code === 'Escape') navigate(pieceHref(piece.id));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const writtenBpm = guide.sections.find((s) => s.id === range)?.tempo_ladder[2]?.bpm ?? piece.bpm ?? 120;
  const sectionTakes = takes.slice().reverse().slice(0, 12);
  return (
    <div className="page learn">
      <BackButton fallback={pieceHref(piece.id)} fallbackLabel="the course" />
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <nav className="crumbs eyebrow" aria-label="Breadcrumb">
            <a href="#/library">Library</a> <span aria-hidden="true">/</span> <a href={pieceHref(piece.id)}>Course</a> <span aria-hidden="true">/</span>{' '}
            <span>{take ? 'Replay' : 'Play'}</span>
          </nav>
          <h1 className="truncate">{piece.title}</h1>
          <p>
            {take
              ? `Your take of bars ${take.first_bar}–${take.last_bar} at ${take.tempo_percent}%, ${fmtRelativeDay(take.day)}: ${fmtPercent(take.note_accuracy)} of notes.`
              : 'Listen and watch. Space plays and pauses.'}
          </p>
        </div>
        {take ? (
          <a className="btn" href={playHref(piece.id)}>
            Back to the piece
          </a>
        ) : (
          entry.sections.length > 0 && (
            <a className="btn" href={learnHref(piece.id, range !== 'all' ? range : undefined)}>
              Learn {range !== 'all' ? 'this section' : 'it'}
            </a>
          )
        )}
      </div>

      <section className="stage-panel" aria-label="Falling notes">
        <canvas ref={canvasRef} className="stage tall" aria-label="Falling notes" />
        <div className="transport">
          <button type="button" className="btn primary play" onClick={() => void toggle()} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? '❚❚ Pause' : '▶ Play'}
          </button>
          <button type="button" className="btn ghost small" onClick={() => transport?.seek(0)} title="Restart (Home)">
            ⟲ Restart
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
        </div>
        <div className="stage-foot small">
          <AudioStatus status={pianoStatus} />
          <span className="legend">
            <i className="sw r" /> right hand <i className="sw l" /> left hand
            {take && (
              <>
                <i className="sw ghost" /> missed <i className="sw wrong" /> wrong
              </>
            )}
          </span>
        </div>
      </section>

      <section className="panel player-controls">
        {!take ? (
          <>
            <div className="field">
              <span>
                Tempo · {tempo}% · {Math.round((writtenBpm * tempo) / 100)} bpm
              </span>
              <div className="tempo">
                <button type="button" className="btn small" onClick={() => nudgeTempo(-5)} aria-label="Slower">
                  −
                </button>
                <input type="range" min={TEMPO_MIN} max={TEMPO_MAX} step={5} value={tempo} onChange={(e) => setTempo(Number(e.target.value))} aria-label="Tempo percent" />
                <button type="button" className="btn small" onClick={() => nudgeTempo(5)} aria-label="Faster">
                  +
                </button>
                {tempo !== 100 && (
                  <button type="button" className="btn ghost small" onClick={() => setTempo(100)}>
                    Reset
                  </button>
                )}
              </div>
            </div>
            <div className="field">
              <span>Hands</span>
              <Segmented<Hands>
                label="Hands"
                value={hands}
                onChange={setHands}
                options={[
                  { value: 'both', label: 'Both' },
                  { value: 'R', label: 'Right' },
                  { value: 'L', label: 'Left' },
                ]}
              />
            </div>
            <label className="field">
              <span>Play</span>
              <select className="input" value={range} onChange={(e) => setRange(e.target.value)}>
                <option value="all">The whole piece</option>
                {guide.sections.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    Section {i + 1}: bars {s.first_bar}–{s.last_bar}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>Loop</span>
              <Switch checked={loop} onChange={setLoop} label={loop ? 'On' : 'Off'} />
            </div>
          </>
        ) : (
          <div className="field">
            <span>Sound</span>
            <Switch checked={hearTake} onChange={setHearTake} label={hearTake ? 'Hearing your take' : 'Hearing the score'} />
          </div>
        )}
        {sectionTakes.length > 0 && (
          <label className="field">
            <span>Replay a take</span>
            <select className="input" value={take?.id ?? ''} onChange={(e) => navigate(e.target.value ? playHref(piece.id, { take: e.target.value }) : playHref(piece.id))}>
              <option value="">None: the score</option>
              {sectionTakes.map((t) => (
                <option key={t.id} value={t.id}>
                  {fmtRelativeDay(t.day)} · bars {t.first_bar}–{t.last_bar} · {t.tempo_percent}% · {fmtPercent(t.note_accuracy)}
                  {t.clean ? ' · clean' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>
      <p className="small faint shortcuts">
        <Kbd>Space</Kbd> play / pause · <Kbd>Home</Kbd> restart · <Kbd>←</Kbd> <Kbd>→</Kbd> 5 seconds · <Kbd>−</Kbd> <Kbd>+</Kbd> tempo · <Kbd>L</Kbd> loop ·{' '}
        <Kbd>Esc</Kbd> back to the course
      </p>
    </div>
  );
}

export function AudioStatus({ status }: { status: PianoStatus }) {
  if (status.state === 'error') return <span className="error-text">Sound unavailable: {status.error}</span>;
  if (status.state === 'loading') return <span className="muted">Loading the grand piano… {status.loaded} of {status.total} samples</span>;
  if (status.state === 'ready') return <span className="muted">Salamander Grand Piano</span>;
  return <span className="muted">Preparing sound…</span>;
}

export function fmtClock(s: number): string {
  const t = Math.max(0, s);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
}
