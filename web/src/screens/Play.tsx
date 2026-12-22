// The player: the whole piece, a section or any bars, as falling notes or sheet music. Tempo, hands, transposition,
// metronome, a loop that can speed up as it goes round, and replays of your own takes.
import { ArrowDownNarrowWide, Minus, Plus, Repeat, SlidersHorizontal, Timer, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBackdrop } from '../backdrop';
import { PianoSound } from '../PianoSound';
import { api, type TakeRecord } from '../api';
import type { TimedNote } from '../audio/scheduler';
import { fmtPercent, fmtRelativeDay } from '../format';
import { loadCourse, type Course } from '../learn/course';
import { isTyping } from '../learn/input';
import { useStudioFocus } from '../learn/parts';
import { barsWord } from '../learn/steps';
import { TempoStepper } from '../learn/TimeStep';
import { updateSettings, useSettings } from '../prefs';
import { learnHref, leaveTo, navigate, pieceHref, playHref } from '../router';
import { BackButton, LoadError, Loading, Segmented, Switch, useLoad } from '../ui';
import { barsToTimeline, beatsOf, countInFor, pitchRange, toTimeline, type ScoreNote } from '../viz/layout';
import { isMinor, signature } from '../viz/notation';
import { AudioStatus, PlayBar } from '../viz/PlayBar';
import { Transport } from '../viz/transport';
import type { PlayedNote, Verdict } from '../viz/visualiser';

const Sheet = lazy(() => import('../viz/Sheet'));
type Hands = 'both' | 'L' | 'R';
type Look = 'falling' | 'sheet';
const LEAD_IN = 1.0;
const KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#']; // -7 upwards on the circle of fifths; the last three only as minor keys

export function PlayScreen({ piece, take, section }: { piece: string; take?: string; section?: string }) {
  const { data, error, reload } = useLoad(() => loadCourse(piece), [piece]);
  if (error && !data)
    return (
      <div className="page">
        <BackButton fallback="#/library" fallbackLabel="Library" />
        <LoadError error={error} retry={reload} />
      </div>
    );
  if (!data) return <Loading />;
  return <Player course={data} takeId={take} sectionId={section} />;
}

function Player({ course, takeId, sectionId }: { course: Course; takeId?: string; sectionId?: string }) {
  const { entry, guide, takes } = course;
  const piece = entry.piece;
  useBackdrop(piece);
  const settings = useSettings()?.settings ?? course.settings.settings;
  const count = course.score.bars.length;
  const opening = guide.sections.find((s) => s.id === sectionId);
  const [range, setRange] = useState<[number, number]>(opening ? [opening.first_bar, opening.last_bar] : [1, count]);
  const [tempo, setTempo] = useState(100);
  const [hands, setHands] = useState<Hands>('both');
  const [shift, setShift] = useState(0);
  const [look, setLook] = useState<Look>('falling');
  const [loop, setLoop] = useState(false);
  const [trainer, setTrainer] = useState(false);
  const [take, setTake] = useState<TakeRecord | null>(null);
  const [missing, setMissing] = useState(false);
  const [hearTake, setHearTake] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [transport, setTransport] = useState<Transport | null>(null);
  const [playing, setPlaying] = useState(false);
  const [more, setMore] = useState(false); // on a phone the rest of the options are behind one button
  useStudioFocus();

  const score = useMemo(() => {
    if (!shift) return course.score;
    let f = signature(course.score.key ?? 'C') + shift * 7;
    while (f > 6) f -= 12;
    while (f < -6) f += 12;
    return { ...course.score, key: isMinor(course.score.key ?? '') ? `${KEYS[f + 7 + 3]}m` : KEYS[f + 7], notes: course.score.notes.map((n) => ({ ...n, pitch: Math.max(21, Math.min(108, n.pitch + shift)) })) };
  }, [course.score, shift]);

  useEffect(() => {
    setMissing(false);
    if (!takeId) return setTake(null);
    let live = true;
    api.take(piece.id, takeId).then(
      (t) => live && (setTake(t), setLook('falling'), setShift(0), setLoop(false)),
      () => live && (setTake(null), setMissing(true)),
    );
    return () => void (live = false);
  }, [piece.id, takeId]);

  // at the end: stop, or round again, a little faster each time if asked
  const onEnd = useRef(() => {});
  onEnd.current = () => {
    if (!transport || !loop) return setPlaying(false);
    if (trainer && tempo < 100 && !take) return setTempo(Math.min(100, tempo + 5)); // the new view starts again from the top
    transport.seek(0);
    void transport.play();
  };
  const sounds = useRef(settings.audio);
  useEffect(() => {
    const t = new Transport(canvasRef.current!);
    setTransport(t);
    void t.initAudio(sounds.current.volume, sounds.current.reverb);
    const off = t.onEnd(() => onEnd.current());
    const hide = () => document.visibilityState === 'hidden' && (t.pause(), setPlaying(false));
    document.addEventListener('visibilitychange', hide);
    (window as unknown as { __pianalytics?: unknown }).__pianalytics = { transport: t };
    return () => {
      document.removeEventListener('visibilitychange', hide);
      off();
      t.dispose();
    };
  }, []);
  useEffect(() => {
    sounds.current = settings.audio;
    transport?.piano?.setVolume(settings.audio.volume);
    transport?.piano?.setReverb(settings.audio.reverb);
  }, [transport, settings.audio]);

  // what is on screen: a take over its passage, or the chosen bars at the chosen tempo
  const { metronome, metronome_volume: clickVolume, count_in: countIn } = settings.practice;
  const view = useMemo(() => {
    const lead = countInFor(score.bars[range[0] - 1], tempo, metronome ? countIn : 0);
    const p = take
      ? { firstBar: take.passage.first_bar, lastBar: take.passage.last_bar, tempoPercent: take.passage.tempo_percent, hands: take.passage.hands, leadIn: take.passage.lead_in, start: take.passage.start }
      : { firstBar: range[0], lastBar: range[1], tempoPercent: tempo, hands, leadIn: lead.beats ? lead.seconds : LEAD_IN, start: score.bars[range[0] - 1]?.start ?? 0 };
    const notes = toTimeline(score.notes as ScoreNote[], p);
    const bars = barsToTimeline(score.bars, p);
    const end = p.leadIn + (((score.bars[p.lastBar - 1]?.end ?? p.start) - p.start) * 100) / p.tempoPercent;
    const before = take ? [] : Array.from({ length: lead.beats }, (_, k) => ({ time: k * lead.beat, accent: k % lead.perBar === 0 }));
    // the keyboard stays the same width whichever hand is shown
    const all = toTimeline(score.notes as ScoreNote[], { ...p, hands: 'both' });
    return { notes, bars, clicks: [...before, ...beatsOf(bars)], duration: loop && !take ? end : end + 0.8, p, range: pitchRange(all.map((n) => n.pitch)) };
  }, [take, range, tempo, hands, score, metronome, countIn, loop]);

  // a new view keeps the place in the music: the old position is mapped to the same score time
  const prev = useRef<typeof view | null>(null);
  useEffect(() => {
    if (!transport) return;
    const stage = transport.stage, was = transport.playing || (playing && loop), old = prev.current;
    let at = 0;
    if (old && old.p.firstBar === view.p.firstBar && old.p.lastBar === view.p.lastBar && transport.clock.now() < old.duration - 0.05) {
      const scoreT = old.p.start + ((transport.clock.now() - old.p.leadIn) * old.p.tempoPercent) / 100;
      at = Math.max(0, view.p.leadIn + ((scoreT - view.p.start) * 100) / view.p.tempoPercent);
    }
    prev.current = view;
    transport.pause();
    transport.duration = view.duration;
    let audio: TimedNote[] = view.notes;
    stage.setNotes(view.notes, view.bars, view.range);
    if (take) {
      stage.mode = 'overlay';
      const played: PlayedNote[] = take.played.map((n) => ({ pitch: n.pitch, start: n.on, end: n.off, hand: n.hand ?? 'R', verdict: n.verdict as Verdict }));
      const verdicts = new Map<number, Verdict>();
      for (const j of take.judgements) if (j.expected_id !== null) verdicts.set(j.expected_id, j.verdict);
      stage.setTake(played, verdicts);
      if (hearTake) audio = take.played.map((n) => ({ start: n.on, end: n.off, pitch: n.pitch, velocity: n.velocity }));
    } else stage.mode = 'target';
    transport.setAudioNotes(audio);
    transport.seek(Math.min(at, view.duration));
    if (was) void transport.play();
    setPlaying(was);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport, view, take, hearTake]);
  useEffect(() => transport?.setClicks(metronome ? view.clicks : [], clickVolume), [transport, view, metronome, clickVolume]);

  const toggle = () => {
    if (!transport) return;
    if (playing) transport.pause();
    else void transport.play();
    setPlaying(!playing);
  };
  const nudge = (d: number) => setTempo((t) => Math.max(25, Math.min(150, t + d)));
  const exit = () => leaveTo(pieceHref(piece.id));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const own = (e.target as HTMLElement).closest('button, a, input'); // a focused control keeps its own keys
      if (e.code === 'Space' && !own) {
        e.preventDefault();
        if (!e.repeat) toggle();
      } else if (e.code === 'Escape') exit();
      else if (!take && (e.key === '+' || e.key === '=')) nudge(5);
      else if (!take && (e.key === '-' || e.key === '_')) nudge(-5);
      else if (e.key === 'l' && !e.repeat) setLoop((l) => !l);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const position = useCallback(() => {
    const p = view.p;
    return p.start + (((transport?.clock.now() ?? 0) - p.leadIn) * p.tempoPercent) / 100;
  }, [transport, view]);
  const seekTo = (scoreTime: number) => transport?.seek(view.p.leadIn + ((scoreTime - view.p.start) * 100) / view.p.tempoPercent);

  const section = guide.sections.find((s) => s.first_bar === range[0] && s.last_bar === range[1]);
  const bars = (first: number, last: number) => {
    const a = Math.max(1, Math.min(count, Math.round(first) || 1));
    setRange([a, Math.max(a, Math.min(count, Math.round(last) || a))]);
  };
  const bpm = Math.round(((score.bars[range[0] - 1]?.bpm ?? piece.bpm ?? 120) * tempo) / 100);
  return (
    <div className="studio">
      <header className="studio-top">
        <button type="button" className="btn ghost icon" onClick={exit} title="Close (Esc)" aria-label="Close the player">
          <X />
        </button>
        <div className="studio-title">
          <h1 className="lesson-name truncate">{piece.title}</h1>
          <small className="truncate">
            {take
              ? `Your take of ${barsWord(take.first_bar, take.last_bar).toLowerCase()} at ${take.tempo_percent}%, ${fmtRelativeDay(take.day)}: ${fmtPercent(take.note_accuracy)} of the notes`
              : missing
                ? 'That take was not found, so this is the piece itself'
                : [piece.composer, range[0] === 1 && range[1] === count ? 'the whole piece' : barsWord(...range).toLowerCase()].filter(Boolean).join(', ')}
          </small>
        </div>
        {takes.length > 0 && (
          <select className="input small" style={{ width: 'auto', maxWidth: 220 }} aria-label="Watch one of your takes" value={take?.id ?? ''} onChange={(e) => navigate(playHref(piece.id, e.target.value ? { take: e.target.value } : {}))}>
            <option value="">The piece</option>
            {takes
              .slice(-15)
              .reverse()
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {fmtRelativeDay(t.day)}, {barsWord(t.first_bar, t.last_bar).toLowerCase()} at {t.tempo_percent}%, {fmtPercent(t.note_accuracy)}
                </option>
              ))}
          </select>
        )}
        {!take && (
          <Segmented<Look>
            label="Show"
            value={look}
            onChange={setLook}
            options={[
              { value: 'falling', label: 'Falling notes' },
              { value: 'sheet', label: 'Sheet music' },
            ]}
          />
        )}
        <a className="btn" href={learnHref(piece.id, section?.id)}>
          Learn
        </a>
        <PianoSound compact />
      </header>
      <div className="studio-main">
        <section className="stage-panel" aria-label={look === 'sheet' ? 'Sheet music' : 'Falling notes'}>
          {transport ? <PlayBar transport={transport} playing={playing} onToggle={toggle} keys /> : <div className="playbar" />}
          <div className="stage-wrap">
            <canvas ref={canvasRef} className="stage" role="img" aria-label="Falling notes" />
            {look === 'sheet' && !take && (
              <Suspense fallback={<div className="sheet"><p className="sheet-note">Opening the sheet music</p></div>}>
                <Sheet score={score} firstBar={range[0]} lastBar={range[1]} hands={hands} position={position} onSeek={seekTo} />
              </Suspense>
            )}
          </div>
          <div className="stage-foot">
            <span className="legend">
              <i className="sw r" /> right hand <i className="sw l" /> left hand
              {take && (
                <>
                  <i className="sw ghost" /> missed <i className="sw wrong" /> wrong
                </>
              )}
            </span>
            {transport && <AudioStatus transport={transport} />}
          </div>
        </section>
      </div>
      <div className={`player-tools${more ? '' : ' brief'}`}>
        {take ? (
          <>
            <div className="field">
              <span>Hear</span>
              <Segmented<'take' | 'score'>
                label="Hear"
                value={hearTake ? 'take' : 'score'}
                onChange={(v) => setHearTake(v === 'take')}
                options={[
                  { value: 'take', label: 'What you played' },
                  { value: 'score', label: 'The piece' },
                ]}
              />
            </div>
            <a className="btn" href={playHref(piece.id)}>
              Back to the piece
            </a>
          </>
        ) : (
          <>
            <div className="field">
              <span>Tempo, {bpm} bpm</span>
              <TempoStepper value={tempo} onChange={setTempo} />
            </div>
            <div className="field">
              <span>Hands</span>
              <Segmented<Hands>
                label="Hands"
                value={hands}
                onChange={setHands}
                options={[
                  { value: 'L', label: 'Left' },
                  { value: 'both', label: 'Both' },
                  { value: 'R', label: 'Right' },
                ]}
              />
            </div>
            <button type="button" className="btn more-tools" aria-expanded={more} onClick={() => setMore(!more)}>
              <SlidersHorizontal aria-hidden="true" /> {more ? 'Fewer options' : 'More options'}
            </button>
            <div className="field">
              <span>Bars</span>
              <div className="row" style={{ gap: 6 }}>
                <select
                  className="input"
                  style={{ width: 'auto' }}
                  aria-label="Section"
                  value={section?.id ?? (range[0] === 1 && range[1] === count ? 'all' : '')}
                  onChange={(e) => {
                    const s = guide.sections.find((x) => x.id === e.target.value);
                    setRange(s ? [s.first_bar, s.last_bar] : [1, count]);
                  }}
                >
                  <option value="all">All</option>
                  {guide.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      Section {s.id.slice(1)}
                    </option>
                  ))}
                  <option value="" disabled hidden>
                    Chosen bars
                  </option>
                </select>
                <BarInput label="From bar" value={range[0]} max={count} onChange={(v) => bars(v, Math.max(v, range[1]))} />
                <span className="muted">to</span>
                <BarInput label="To bar" value={range[1]} max={count} onChange={(v) => bars(Math.min(v, range[0]), v)} />
              </div>
            </div>
            <div className="field">
              <span>Repeat</span>
              <div className="row" style={{ minHeight: 'var(--row)', gap: 16 }}>
                <Switch checked={loop} onChange={setLoop} label={<><Repeat aria-hidden="true" className="inline-icon" /> Loop</>} />
                {loop && tempo < 100 && <Switch checked={trainer} onChange={setTrainer} label={<><ArrowDownNarrowWide aria-hidden="true" className="inline-icon" /> 5% faster each time</>} />}
              </div>
            </div>
            <div className="field">
              <span>Metronome</span>
              <div className="row" style={{ minHeight: 'var(--row)' }}>
                <Switch checked={metronome} onChange={(v) => updateSettings({ practice: { metronome: v } })} label={<Timer aria-label="Metronome" className="inline-icon" />} />
              </div>
            </div>
            <div className="field">
              <span>Transpose</span>
              <div className="tempo" role="group" aria-label="Transpose">
                <button type="button" className="btn ghost icon" onClick={() => setShift(shift - 1)} disabled={shift <= -12} aria-label="Down a semitone">
                  <Minus />
                </button>
                <span className="tabular" style={{ minWidth: 28, textAlign: 'center' }}>
                  {shift > 0 ? `+${shift}` : shift}
                </span>
                <button type="button" className="btn ghost icon" onClick={() => setShift(shift + 1)} disabled={shift >= 12} aria-label="Up a semitone">
                  <Plus />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** A bar number, taken when typing is finished: "1" on the way to "12" does not jump. */
function BarInput({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const done = () => {
    const v = Number(text);
    if (Number.isInteger(v) && v >= 1 && v <= max) onChange(v);
    setText(String(value));
  };
  return <input className="input" style={{ width: 64 }} inputMode="numeric" aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
}
