// The lesson: one section, taught a step at a time (Studywise-style). Each step plays a passage on the falling
// notes while Pianalytics listens to the piano:
//   note by note  the music waits at each note or chord until the right keys are played
//   in time       a take at a tempo rung, scored live by the server's aligner, with the coach's feedback
// The person chose the path (Guided, Mini-sections, Whole section, Notes only) for the piece; progress is
// saved at every step, so "Save & exit" and coming back carries on from the same step.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, type GuideSection, type LessonPrefs, type LessonState, type MidiPorts, type Piece, type ScoreJson, type SectionProgress, type TakeResult, type Thresholds } from '../api';
import type { TimedNote } from '../audio/scheduler';
import { PathPicker } from '../course/PathPicker';
import { fmtPercent, noteName } from '../format';
import { continueSection, handsInFor, loadCourse, modeFor, offeredMode, sectionMode, sectionSteps, type Course } from '../learn/course';
import { ComputerKeys, KEYS_SPAN, PlaySocket, SOURCE_LABEL, type Source } from '../learn/input';
import { IN_APP } from '../platform';
import { barsWord, handsWord, lessonProgress, resumeIndex, stepLabel, type Step } from '../learn/steps';
import { WaitSession } from '../learn/wait';
import { learnHref, navigate, pieceHref, playHref } from '../router';
import { Empty, Kbd, LoadError, Segmented, toast, useLoad } from '../ui';
import { barsToTimeline, pitchRange, toTimeline, type ScoreNote, type TimelineNote } from '../viz/layout';
import { PlayBar } from '../viz/PlayBar';
import { Transport } from '../viz/transport';
import { AudioStatus } from './Play';
import { barsTitle, ModeDialog } from './Piece';

const TAKE_LEAD_IN = 2.0; // seconds of count-in before a take's first bar (the server's default too)
const WAIT_LEAD_IN = 1.0;

export function LessonScreen({ piece, section, step }: { piece?: string; section?: string; step?: string }) {
  const { data, error, reload } = useLoad(async () => {
    let id = piece;
    if (!id) {
      const lib = await api.library();
      const e = lib.pieces.find((p) => p.piece.last_played_at) ?? lib.pieces[0];
      if (!e) return 'none' as const;
      id = e.piece.id;
    }
    return loadCourse(id);
  }, [piece]);
  if (error)
    return (
      <div className="page">
        {error.includes('no such piece') ? (
          <Empty title="That piece is not in your library" action={<a className="btn primary" href="#/library">Open the Library</a>}>
            It may have been deleted.
          </Empty>
        ) : (
          <LoadError error={error} retry={reload} />
        )}
      </div>
    );
  if (data === null) return <div className="page" aria-busy="true" />;
  if (data === 'none')
    return (
      <div className="page">
        <Empty title="Nothing to learn yet" action={<a className="btn primary" href="#/library">Open the Library</a>}>
          Upload a MIDI file in the Library. It becomes a course you learn a section at a time.
        </Empty>
      </div>
    );
  const sec = section && data.guide.sections.some((s) => s.id === section) ? section : continueSection(data.entry.sections, data.lesson)?.id ?? data.guide.sections[0].id;
  return <Lesson key={`${data.entry.piece.id}:${sec}`} course={data} sectionId={sec} startStep={step} />;
}

// -- the lesson shell ----------------------------------------------------------------------------------------
interface Slots {
  top: HTMLElement | null;
  bottom: HTMLElement | null;
  status: HTMLElement | null;
  overlay: HTMLElement | null;
  bar: HTMLElement | null;
}
type NoteSink = (kind: 'on' | 'off', pitch: number, velocity: number) => void;
type StepResult = { kind: 'notes'; wrong: number; clean: number; total: number } | { kind: 'time'; result: TakeResult; passed: boolean };

interface Ctx {
  piece: Piece;
  score: ScoreJson;
  section: GuideSection;
  transport: Transport;
  socket: PlaySocket;
  keys: ComputerKeys;
  source: Source;
  port: string | null;
  playInput: boolean;
  thresholds: Thresholds;
  slots: Slots;
  setSink: (f: NoteSink | null) => void;
  sound: (kind: 'on' | 'off', pitch: number, velocity: number) => void;
}

function Lesson({ course, sectionId, startStep }: { course: Course; sectionId: string; startStep?: string }) {
  const { entry, score, guide, settings } = course;
  const piece = entry.piece;
  const gs = guide.sections.find((s) => s.id === sectionId)!;
  const secIndex = guide.sections.indexOf(gs);
  const [progress, setProgress] = useState<SectionProgress | undefined>(() => entry.sections.find((s) => s.id === gs.id));
  const [lesson, setLesson] = useState<LessonState>(course.lesson);
  // each section has its own teaching mode, chosen the first time the section is opened
  const [choosing, setChoosing] = useState(sectionMode(course.lesson, sectionId) === null);
  const [pathOpen, setPathOpen] = useState(false);
  const handsIn = useMemo(() => handsInFor(score), [score]);
  const mode = modeFor(lesson, gs.id);
  // rebuilt only when what they depend on changes in value: saving progress returns new (equal) objects
  const prefsKey = JSON.stringify(mode);
  const rungKey = `${progress?.status}:${progress?.rung}`;
  const steps = useMemo(
    () => sectionSteps(gs, progress, mode, handsIn),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gs, rungKey, prefsKey, handsIn],
  );
  const secLesson = lesson.sections[gs.id] ?? { mode: null, done: [], at: null, updated_at: null };
  const [stepId, setStepId] = useState<string>(() =>
    startStep && steps.some((s) => s.id === startStep) ? startStep : steps[resumeIndex(steps, secLesson.done, secLesson.at)].id,
  );
  const found = steps.findIndex((s) => s.id === stepId);
  const index = found >= 0 ? found : resumeIndex(steps, secLesson.done, secLesson.at);
  const step = steps[index];
  const [results, setResults] = useState<Record<string, StepResult>>({});
  const [source, setSource] = useState<Source>(settings.settings.midi.default_source);
  const [port, setPort] = useState<string | null>(settings.settings.midi.input_port);
  const [listen, setListen] = useState<{ state: 'off' | 'on' | 'error'; text?: string }>({ state: 'off' });

  // the canvas, transport, socket and computer keys live as long as the lesson
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [transport, setTransport] = useState<Transport | null>(null);
  const socket = useMemo(() => new PlaySocket(), []);
  const keys = useMemo(() => new ComputerKeys(), []);
  const sink = useRef<NoteSink | null>(null);
  const setSink = useCallback((f: NoteSink | null) => void (sink.current = f), []);
  const [slots, setSlots] = useState<Slots>({ top: null, bottom: null, status: null, overlay: null, bar: null });
  // stable callback refs: a new function each render would detach and re-attach, setting state every time
  const slot = useMemo(() => {
    const make = (k: keyof Slots) => (el: HTMLElement | null) => setSlots((s) => (s[k] === el ? s : { ...s, [k]: el }));
    const refs = { top: make('top'), bottom: make('bottom'), status: make('status'), overlay: make('overlay'), bar: make('bar') };
    return (k: keyof Slots) => refs[k];
  }, []);
  const [pianoStatus, setPianoStatus] = useState(transport?.pianoStatus ?? { state: 'idle' as const, loaded: 0, total: 0 });

  useEffect(() => {
    const t = new Transport(canvasRef.current!);
    setTransport(t);
    void t.initAudio(settings.settings.audio.volume, settings.settings.audio.reverb);
    t.setMuted(false);
    const off = t.onPianoStatus(setPianoStatus);
    (window as unknown as { __pianalytics?: unknown }).__pianalytics = { transport: t };
    return () => {
      off();
      t.dispose();
      socket.dispose();
      keys.dispose();
    };
  }, [settings.settings.audio.volume, settings.settings.audio.reverb, socket, keys]);

  // the inputs all end up in the current step's sink
  useEffect(() => {
    keys.enabled = source === 'virtual';
    keys.onNote = (k, p, v) => sink.current?.(k, p, v);
    socket.handlers.input = (k, p, v) => sink.current?.(k, p, v);
    socket.handlers.listening = (src, p) => setListen(src === 'midi' ? { state: 'on', text: p } : { state: 'off' });
    socket.handlers.error = (message, context) => {
      if (context === 'listen' || context === 'connection') setListen({ state: 'error', text: message });
    };
  }, [keys, socket, source]);

  // on a phone the card above pushes the keys off the screen: bring the play bar and the keys into view
  const playing = !choosing && (step.kind === 'notes' || step.kind === 'time');
  useEffect(() => {
    if (!playing || !window.matchMedia('(max-width: 640px)').matches) return;
    const t = window.setTimeout(() => canvasRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 150);
    return () => window.clearTimeout(t);
  }, [playing, step.id]);

  // note by note on the USB piano: the server listens to the port and forwards every note
  const listening = source === 'midi' && !choosing && step.kind === 'notes';
  useEffect(() => {
    if (listening) socket.listen('midi', port);
    else {
      socket.unlisten();
      setListen({ state: 'off' });
    }
  }, [listening, port, socket]);

  // clicks and taps on the drawn keys play them (computer keyboard input); each finger is its own key, for chords
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !transport) return;
    const held = new Map<number, number>(); // pointer id -> pitch
    const down = (e: PointerEvent) => {
      if (source !== 'virtual') return;
      const p = transport.stage.pitchAt(e.clientX, e.clientY);
      if (p !== null) {
        held.set(e.pointerId, p);
        sink.current?.('on', p, 80);
      }
    };
    const up = (e: PointerEvent) => {
      const p = held.get(e.pointerId);
      if (p === undefined) return;
      held.delete(e.pointerId);
      sink.current?.('off', p, 0);
    };
    c.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      c.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [transport, source]);

  const sound = useCallback(
    (kind: 'on' | 'off', pitch: number, velocity: number) => {
      const piano = transport?.piano;
      if (!piano) return;
      if (kind === 'on') {
        void piano.resume();
        piano.noteOn(pitch, velocity);
      } else piano.noteOff(pitch);
    },
    [transport],
  );

  // where the learner is, saved as they go
  useEffect(() => {
    if (choosing) return;
    api.lessonProgress(piece.id, { section_id: gs.id, at: step.id }).then(setLesson, () => undefined);
  }, [choosing, step.id, piece.id, gs.id]);

  const markDone = useCallback(
    (id: string) => api.lessonProgress(piece.id, { section_id: gs.id, done: [id] }).then(setLesson, () => undefined),
    [piece.id, gs.id],
  );
  const go = (i: number) => {
    // drop focus from the control that moved us, so Enter and Space act on the new step
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setStepId(steps[Math.max(0, Math.min(steps.length - 1, i))].id);
  };
  const next = () => go(index + 1);
  const exit = () => {
    toast('Progress saved. You will carry on from here.');
    navigate(pieceHref(piece.id));
  };
  const record = (id: string, r: StepResult) => setResults((m) => ({ ...m, [id]: r }));
  const refreshProgress = () =>
    api.progress(piece.id).then(
      (p) => setProgress(p.sections.find((s) => s.id === gs.id)),
      () => undefined,
    );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || (e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        exit();
      } else if (e.key === 'b' && !e.ctrlKey && !e.metaKey && index > 0 && !choosing) go(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function changeSource(s: Source, p: string | null) {
    setSource(s);
    setPort(p);
    try {
      await api.patchSettings({ midi: { default_source: s, input_port: p } });
    } catch {
      /* the choice still applies to this lesson */
    }
  }

  const work = steps.filter((s) => s.kind !== 'done');
  const ctx: Ctx | null = transport
    ? { piece, score, section: gs, transport, socket, keys, source, port, playInput: settings.settings.audio.play_input, thresholds: settings.thresholds, slots, setSink, sound }
    : null;
  const stageShown = !choosing && step.kind !== 'done';
  const lp = lessonProgress(steps, secLesson.done);

  return (
    <div className="lesson">
      <header className="lesson-top">
        <button type="button" className="btn ghost small" onClick={exit} title="Save your place and go back to the course (Esc)">
          ✕ Save &amp; exit
        </button>
        <button type="button" className="btn ghost small icon" onClick={() => go(index - 1)} disabled={index === 0 || choosing} title="Back a step (B)" aria-label="Back a step">
          ←
        </button>
        <div className="lesson-progress">
          <div className="lp-line">
            <span className="truncate">
              <b>
                Section {secIndex + 1} of {guide.sections.length}
              </b>{' '}
              · {barsWord(gs.first_bar, gs.last_bar)} <span className="faint">· {piece.title}</span>
            </span>
            <span className="faint tabular">{choosing ? 'Getting started' : step.kind === 'done' ? 'Done' : `Step ${index + 1} of ${work.length}`}</span>
          </div>
          <div className="lp-segments" role="list" aria-label={`${lp.done} of ${lp.total} steps done`}>
            {work.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="listitem"
                className={`seg${secLesson.done.includes(s.id) ? ' done' : ''}${i === index && !choosing ? ' on' : ''}`}
                title={stepLabel(s)}
                aria-label={stepLabel(s)}
                onClick={() => !choosing && go(i)}
              />
            ))}
          </div>
        </div>
        <InputPicker source={source} port={port} listen={listen} onChange={changeSource} />
        <button type="button" className="btn ghost small icon" onClick={() => setPathOpen(true)} title="How you learn this section" aria-label="Teaching mode for this section">
          ⚙
        </button>
      </header>

      {choosing && (
        <ChoosePath
          pieceId={piece.id}
          section={gs}
          initial={offeredMode(lesson)}
          suggested={lesson.last_mode !== null}
          onChosen={(s) => {
            setLesson(s);
            setChoosing(false);
          }}
        />
      )}
      <div ref={slot('top')} hidden={choosing} />
      <section className="stage-panel lesson-stage" hidden={!stageShown} aria-label="Falling notes">
        <div ref={slot('bar')} />
        <div className="stage-wrap">
          <canvas ref={canvasRef} className="stage" />
          <div ref={slot('overlay')} className="stage-overlay" />
        </div>
        <div className="stage-foot small">
          <div ref={slot('status')} className="lesson-status" />
          <AudioStatus status={pianoStatus} />
        </div>
      </section>
      <div ref={slot('bottom')} hidden={choosing} />

      {ctx && !choosing && step.kind === 'intro' && (
        <IntroStep key={step.id} ctx={ctx} steps={steps} done={secLesson.done} prefs={mode} index={secIndex} count={guide.sections.length} onStart={() => (markDone('intro'), next())} />
      )}
      {ctx && !choosing && step.kind === 'notes' && (
        <NotesStep
          key={step.id}
          ctx={ctx}
          step={step}
          onFinished={(r) => {
            record(step.id, r);
            void markDone(step.id);
          }}
          onNext={next}
        />
      )}
      {ctx && !choosing && step.kind === 'time' && (
        <TimeStep
          key={step.id}
          ctx={ctx}
          step={step}
          onResult={(r) => {
            record(step.id, r);
            if (r.passed) void markDone(step.id);
            if (r.result.progress.gated_run) void refreshProgress();
          }}
          onNext={next}
        />
      )}
      {ctx && !choosing && step.kind === 'done' && (
        <DoneStep
          key={step.id}
          ctx={ctx}
          steps={steps}
          results={results}
          progress={progress}
          nextSection={guide.sections[secIndex + 1]}
          onEnter={() => markDone('done')}
          onAgain={() => {
            api.lessonProgress(piece.id, { section_id: gs.id, reset: true, at: 'intro' }).then(setLesson, () => undefined);
            setResults({});
            setStepId('intro');
          }}
        />
      )}
      <ModeDialog open={pathOpen} pieceId={piece.id} section={gs} initial={mode} onClose={() => setPathOpen(false)} onSaved={setLesson} />
    </div>
  );
}

function Portal({ el, children }: { el: HTMLElement | null; children: ReactNode }) {
  return el ? createPortal(children, el) : null;
}

/** First visit to a section: choose its teaching mode (changeable later with the ⚙ button or on the course page). */
function ChoosePath(props: {
  pieceId: string;
  section: GuideSection;
  initial: LessonPrefs;
  suggested: boolean;
  onChosen: (s: LessonState) => void;
}) {
  const { pieceId, section, initial, suggested, onChosen } = props;
  const [prefs, setPrefs] = useState<LessonPrefs>(initial);
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    try {
      onChosen(await api.saveSectionMode(pieceId, section.id, prefs));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not save', true);
      setBusy(false);
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button, input, select')) {
        e.preventDefault();
        void start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="lesson-card pop-in">
      <div className="lc-eyebrow">Before you start · {barsTitle(section)}</div>
      <h2>How do you want to learn this section?</h2>
      <p className="muted">
        Each section has its own teaching mode, taught in small steps while Pianalytics listens to your piano.{' '}
        {suggested ? 'The one you chose last time is picked. ' : ''}You can change it at any time with the ⚙ button.
      </p>
      <PathPicker value={prefs} onChange={setPrefs} />
      <div className="lesson-actions">
        <button type="button" className="btn primary large" onClick={start} disabled={busy}>
          Start learning <Kbd>↵</Kbd>
        </button>
      </div>
    </div>
  );
}

function InputPicker({ source, port, listen, onChange }: { source: Source; port: string | null; listen: { state: string; text?: string }; onChange: (s: Source, p: string | null) => void }) {
  const [ports, setPorts] = useState<MidiPorts | null>(null);
  useEffect(() => {
    if (source === 'midi') api.midiPorts().then(setPorts, () => setPorts({ available: false, ports: [], error: 'could not list MIDI inputs' }));
  }, [source]);
  const live = source === 'midi' && listen.state === 'on';
  return (
    <div className="input-picker" title={listen.state === 'error' ? listen.text : live ? `Listening to ${listen.text}` : undefined}>
      <span className={`dot${live ? ' live' : listen.state === 'error' ? ' err' : ''}`} aria-hidden="true" />
      <select className="input small" aria-label="Input" value={source} onChange={(e) => onChange(e.target.value as Source, port)}>
        {(Object.keys(SOURCE_LABEL) as Source[]).map((s) => (
          <option key={s} value={s}>
            {SOURCE_LABEL[s]}
          </option>
        ))}
      </select>
      {source === 'midi' && ports && (
        <select className="input small" aria-label="MIDI input port" value={port ?? ''} onChange={(e) => onChange('midi', e.target.value || null)}>
          {ports.ports.length === 0 ? <option value="">{ports.error ?? 'No MIDI inputs found'}</option> : <option value="">First input found</option>}
          {ports.ports.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

// -- shared step helpers ---------------------------------------------------------------------------------------
interface View {
  notes: TimelineNote[];
  bars: { number: number; time: number }[];
  duration: number;
  range: [number, number];
}

function passageView(score: ScoreJson, section: GuideSection, first: number, last: number, tempo: number, hands: 'both' | 'L' | 'R', leadIn: number): View {
  const start = score.bars[first - 1]?.start ?? 0;
  const p = { firstBar: first, lastBar: last, tempoPercent: tempo, hands, leadIn, start };
  const notes = toTimeline(score.notes as ScoreNote[], p);
  const bars = barsToTimeline(score.bars, p);
  const lastBar = score.bars[Math.min(last, score.bars.length) - 1];
  const end = lastBar ? leadIn + ((lastBar.end - start) * 100) / tempo : leadIn;
  // the whole section's keys, so the keyboard does not jump between steps
  const sectionNotes = score.notes.filter((n) => n.bar >= section.first_bar && n.bar <= section.last_bar).map((n) => n.pitch);
  return { notes, bars, duration: end + 0.6, range: pitchRange(sectionNotes) };
}

/** Play the passage through once (Listen), then hand the view back. */
/**
 * Listening to a passage on the play bar: play from where the bar is, pause and carry on, scrub. ``after`` runs
 * when listening ends (played to the end, or stopped), to put the step back as it was.
 */
function useListen(transport: Transport, after: () => void) {
  const [state, setState] = useState<'off' | 'playing' | 'paused'>('off');
  const stateRef = useRef(state);
  stateRef.current = state;
  const afterRef = useRef(after);
  afterRef.current = after;
  useEffect(
    () =>
      transport.onEnd(() => {
        if (stateRef.current === 'off') return;
        setState('off');
        afterRef.current();
      }),
    [transport],
  );
  useEffect(() => () => void (stateRef.current !== 'off' && transport.pause()), [transport]);
  /** From `from` (the bar's place; the start if at the end). */
  const start = async (view: View, from = 0) => {
    transport.setAudioNotes(view.notes as TimedNote[]);
    transport.duration = view.duration;
    transport.seek(from >= view.duration - 0.05 ? 0 : Math.max(0, from));
    setState('playing');
    await transport.play();
  };
  const pause = () => {
    if (stateRef.current !== 'playing') return;
    transport.pause();
    setState('paused');
  };
  const resume = async () => {
    if (stateRef.current !== 'paused') return;
    setState('playing');
    await transport.play();
  };
  const stop = () => {
    if (stateRef.current === 'off') return;
    setState('off');
    transport.pause();
    afterRef.current();
  };
  /** Play / pause on the bar: start from the bar's place, pause, carry on. */
  const toggle = (view: View) => {
    if (stateRef.current === 'playing') pause();
    else if (stateRef.current === 'paused') void resume();
    else void start(view, transport.clock.now());
  };
  return { listening: state !== 'off', playing: state === 'playing', state, start, pause, resume, stop, toggle };
}

/** Enter and Space for a step's two main actions, ignored while typing or in a dialog. */
function useStepKeys(onEnter: (() => void) | null, onSpace: (() => void) | null) {
  const ref = useRef({ onEnter, onSpace });
  ref.current = { onEnter, onSpace };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || (e.target as HTMLElement).closest('input, select, textarea, button, a')) return;
      if (e.key === 'Enter' && ref.current.onEnter) {
        e.preventDefault();
        ref.current.onEnter();
      } else if (e.code === 'Space' && ref.current.onSpace) {
        e.preventDefault();
        ref.current.onSpace();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function stepEyebrow(step: Step): string {
  const where = step.whole ? 'Whole section' : step.chunk ? `Mini-section ${step.chunk.index + 1} of ${step.chunk.count}` : '';
  const what = step.kind === 'notes' ? 'Note by note' : `In time · ${step.tempo}%`;
  return [where, barsWord(step.firstBar, step.lastBar).toLowerCase(), what, step.hands !== 'both' ? handsWord(step.hands) : ''].filter(Boolean).join(' · ');
}

// -- intro ---------------------------------------------------------------------------------------------------
function IntroStep({ ctx, steps, done, prefs, index, count, onStart }: { ctx: Ctx; steps: Step[]; done: string[]; prefs: LessonPrefs; index: number; count: number; onStart: () => void }) {
  const { transport, score, section: g } = ctx;
  const rung = steps.find((s) => s.kind === 'time' && s.whole)?.tempo ?? 50;
  const view = useMemo(() => passageView(score, g, g.first_bar, g.last_bar, rung, 'both', WAIT_LEAD_IN), [score, g, rung]);
  useEffect(() => {
    transport.pause();
    transport.stage.mode = 'target';
    transport.stage.label = '';
    transport.stage.noteNames = false;
    transport.stage.setNotes(view.notes, view.bars, view.range);
    transport.duration = view.duration;
    transport.seek(0);
  }, [transport, view]);
  const l = useListen(transport, () => transport.seek(0));
  useStepKeys(onStart, () => l.toggle(view));
  const plan = steps.filter((s) => s.kind === 'notes' || s.kind === 'time');
  return (
    <>
      <Portal el={ctx.slots.bar}>
        <PlayBar transport={transport} playing={l.playing} onToggle={() => l.toggle(view)} playLabel="Listen" keys note={`the section at ${rung}%`} />
      </Portal>
      <Portal el={ctx.slots.top}>
        <div className="lesson-card pop-in">
          <div className="lc-eyebrow">
            Section {index + 1} of {count} · {barsWord(g.first_bar, g.last_bar).toLowerCase()}
          </div>
          <h2>{g.summary}</h2>
          {g.intro && <p className="lc-lead">{g.intro}</p>}
          <div className="intro-grid">
            <div>
              <h3 className="side-h">What to watch for</h3>
              <ul className="problems">
                {g.problems.map((p, i) => (
                  <li key={i}>
                    <span className="small muted">
                      {barsWord(p.first_bar, p.last_bar)} · {p.hand === 'both' ? 'both hands' : handsWord(p.hand as 'L' | 'R')}
                    </span>
                    {p.description}
                  </li>
                ))}
              </ul>
              {g.fingering.length > 0 && (
                <>
                  <h3 className="side-h">Fingering</h3>
                  <ul className="fingering">
                    {g.fingering.map((f, i) => (
                      <li key={i}>
                        <span className="small muted">
                          Bar {f.bar} · {handsWord(f.hand)}
                        </span>
                        <span className="fing-notes">
                          {f.pitches.map((p, k) => (
                            <span key={k} className="fing">
                              <b>{f.fingers[k]}</b>
                              {noteName(p)}
                            </span>
                          ))}
                        </span>
                        {f.tip && <span className="small muted">{f.tip}</span>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
            <div>
              <h3 className="side-h">Your steps</h3>
              <ol className="step-list compact">
                {plan.map((s, i) => (
                  <li key={s.id} className={done.includes(s.id) ? 'done' : ''}>
                    <span className="step-mark">{done.includes(s.id) ? '✓' : i + 1}</span>
                    <span>{stepLabel(s)}</span>
                  </li>
                ))}
              </ol>
              {prefs.path === 'section' && <p className="small faint">You chose to go straight to the whole section.</p>}
            </div>
          </div>
        </div>
      </Portal>
      <Portal el={ctx.slots.bottom}>
        <div className="lesson-actions">
          <button type="button" className="btn primary large" onClick={onStart}>
            Start <Kbd>↵</Kbd>
          </button>
          <button type="button" className="btn large" onClick={() => l.toggle(view)}>
            {l.playing ? '❚❚ Pause' : l.state === 'paused' ? '▶ Carry on listening' : `▶ Listen to the section at ${rung}%`} <Kbd>Space</Kbd>
          </button>
        </div>
      </Portal>
      <Portal el={ctx.slots.status}>
        <span className="muted">The section at your tempo rung, {rung}%.</span>
      </Portal>
    </>
  );
}

// -- note by note --------------------------------------------------------------------------------------------
function NotesStep({ ctx, step, onFinished, onNext }: { ctx: Ctx; step: Step; onFinished: (r: StepResult) => void; onNext: () => void }) {
  const { transport, score, section, keys } = ctx;
  const view = useMemo(
    () => passageView(score, section, step.firstBar, step.lastBar, step.tempo, step.hands, WAIT_LEAD_IN),
    [score, section, step.firstBar, step.lastBar, step.tempo, step.hands],
  );
  const session = useMemo(() => new WaitSession(view.notes), [view]);
  const [, setTick] = useState(0);
  const rerender = () => setTick((n) => n + 1);
  const [finished, setFinished] = useState(false);
  const glide = useRef<{ from: number; to: number; t0: number; dur: number } | null>(null);
  const [octave, setOctave] = useState(keys.octave);

  const showCurrent = useCallback(() => {
    const stage = transport.stage;
    stage.targets.clear();
    const g = session.current;
    if (!g || session.done) return;
    const left = new Set(session.remaining());
    for (const n of g.notes) if (left.has(n.pitch)) stage.targets.set(n.pitch, n.hand);
  }, [transport, session]);

  const glideTo = useCallback(
    (to: number) => {
      const from = transport.clock.now();
      glide.current = { from, to, t0: performance.now(), dur: Math.max(140, Math.min(480, Math.abs(to - from) * 320)) };
    },
    [transport],
  );

  // set the stage: the passage, paused just before the first chord, which then glides to the line
  useEffect(() => {
    const stage = transport.stage;
    transport.pause();
    stage.mode = 'target';
    stage.label = '';
    stage.noteNames = true;
    stage.setNotes(view.notes, view.bars, view.range);
    transport.duration = view.duration;
    session.restart();
    setFinished(false);
    const first = session.current?.time ?? 0;
    transport.seek(Math.max(0, first - 0.8));
    glideTo(first);
    showCurrent();
    keys.fitTo(view.notes.map((n) => n.pitch));
    keys.onOctave = setOctave;
    setOctave(keys.octave);
    rerender();
    return () => {
      stage.noteNames = false;
      stage.targets.clear();
      stage.pressed.clear();
      glide.current = null;
    };
  }, [transport, view, session, glideTo, showCurrent, keys]);

  useEffect(
    () =>
      transport.loop.onUpdate(() => {
        const g = glide.current;
        if (!g || transport.clock.playing) return;
        const p = Math.min(1, (performance.now() - g.t0) / g.dur);
        transport.clock.seek(g.from + (g.to - g.from) * (1 - Math.pow(1 - p, 3)));
        if (p >= 1) glide.current = null;
      }),
    [transport],
  );

  const finish = useCallback(() => {
    setFinished(true);
    transport.stage.targets.clear();
    const ft = session.firstTry();
    onFinished({ kind: 'notes', wrong: session.wrong, clean: ft.clean, total: ft.total });
    // let the last notes fall through the line
    glideTo(Math.min(view.duration, (session.groups[session.groups.length - 1]?.time ?? 0) + 0.6));
  }, [transport, session, onFinished, glideTo, view.duration]);

  const l = useListen(transport, () => {
    transport.setAudioNotes([]);
    transport.duration = view.duration;
    transport.clock.seek(finished ? view.duration : (session.current?.time ?? 0));
  });

  // what the learner plays
  useEffect(() => {
    ctx.setSink((kind, pitch, velocity) => {
      if (ctx.source !== 'midi' || ctx.playInput) ctx.sound(kind, pitch, velocity);
      const stage = transport.stage;
      if (kind === 'off') {
        stage.pressed.delete(pitch);
        return;
      }
      if (l.listening || finished) return;
      const g = session.current;
      const hand = g?.notes.find((n) => n.pitch === pitch)?.hand ?? 'R';
      const v = session.noteOn(pitch);
      if (v.kind === 'hit') {
        stage.pressed.set(pitch, { verdict: 'good', hand });
        if (v.advanced) {
          if (session.done) finish();
          else glideTo(session.current!.time);
        }
        showCurrent();
      } else if (v.kind === 'wrong') stage.pressed.set(pitch, { verdict: 'wrong', hand: 'R' });
      rerender();
    });
    return () => ctx.setSink(null);
  });

  // the simulated pianist plays each chord for you, a beat apart
  const autoplay = useRef<() => void>(() => {});
  autoplay.current = () => {
    if (finished || l.listening) return;
    for (const p of session.remaining()) {
      ctx.sound('on', p, 80);
      window.setTimeout(() => ctx.sound('off', p, 0), 300);
      const v = session.noteOn(p);
      if (v.kind === 'hit' && v.advanced) {
        if (session.done) finish();
        else glideTo(session.current!.time);
      }
    }
    showCurrent();
    rerender();
  };
  useEffect(() => {
    if (ctx.source !== 'simulator') return;
    const iv = window.setInterval(() => autoplay.current(), 650);
    return () => window.clearInterval(iv);
  }, [ctx.source]);

  function again() {
    session.restart();
    setFinished(false);
    transport.stage.pressed.clear();
    transport.clock.seek(Math.max(0, (session.current?.time ?? 0) - 0.8));
    glideTo(session.current?.time ?? 0);
    showCurrent();
    rerender();
  }
  function showMe() {
    const left = session.remaining();
    left.forEach((p, k) => {
      window.setTimeout(() => ctx.sound('on', p, 70), k * 60);
      window.setTimeout(() => ctx.sound('off', p, 0), 700);
    });
  }

  // the play bar: listen from the place in the music, pause to practise from there, scrub to choose the place
  function pauseHere() {
    const t = transport.clock.now();
    const last = session.groups[session.groups.length - 1]?.time ?? 0;
    session.jumpTo(Math.min(t, last));
    setFinished(false);
    l.stop(); // puts the clock back on the chord now waited for
    transport.stage.pressed.clear();
    showCurrent();
    rerender();
  }
  function listenToggle() {
    if (l.listening) pauseHere();
    else void l.start(view, transport.clock.now());
  }
  function scrub(t: number) {
    if (l.listening) {
      transport.seek(t);
      return;
    }
    // scrubbing never finishes the passage: the last chord is still to play
    const last = session.groups[session.groups.length - 1]?.time ?? 0;
    session.jumpTo(Math.min(t, last));
    setFinished(false);
    glide.current = null;
    transport.stage.pressed.clear();
    transport.clock.seek(session.current?.time ?? 0);
    showCurrent();
    rerender();
  }

  useStepKeys(finished ? onNext : null, finished ? again : listenToggle);

  const cur = session.current;
  const ft = session.firstTry();
  const clean = finished && session.wrong === 0;
  const keysRange = `${noteName(octave)}–${noteName(octave + KEYS_SPAN)}`;
  return (
    <>
      <Portal el={ctx.slots.bar}>
        <PlayBar
          transport={transport}
          playing={l.listening}
          onToggle={listenToggle}
          onSeek={scrub}
          playLabel={`Listen at ${step.tempo}%`}
          pauseLabel="Pause here"
          keys
          note={l.listening ? 'pause to practise from here' : 'drag to choose where to practise from'}
        />
      </Portal>
      <Portal el={ctx.slots.top}>
        <div className="lesson-card slim pop-in">
          <div className="lc-eyebrow">{stepEyebrow(step)}</div>
          <h2>{step.whole ? 'Join it up, note by note' : step.hands === 'both' ? 'Learn the notes' : `Learn the ${handsWord(step.hands)}`}</h2>
          <p className="muted">
            Play the lit keys. The music waits for you{step.hands === 'both' ? '' : ` (${handsWord(step.hands)} only)`}. Take your time and get each
            one right.
          </p>
          {step.tip && <p className="tip">{step.tip}</p>}
        </div>
      </Portal>
      <Portal el={ctx.slots.status}>
        {finished ? (
          <span className="sage-text">All {session.notesTotal} notes played</span>
        ) : (
          <span>
            {cur && (
              <>
                Next:{' '}
                <b>
                  {session
                    .remaining()
                    .sort((a, b) => a - b)
                    .map(noteName)
                    .join(' + ')}
                </b>{' '}
                ·{' '}
              </>
            )}
            {session.notesDone} of {session.notesTotal} notes
            {session.wrong > 0 && <span className="coral-text"> · {session.wrong} wrong {session.wrong === 1 ? 'key' : 'keys'}</span>}
            {ctx.source === 'virtual' && (
              <span className="faint">
                {' '}
                {IN_APP ? '· tap the lit keys' : `· keys A–; play ${keysRange} (Z / X move an octave), or click the keys`}
              </span>
            )}
          </span>
        )}
      </Portal>
      <Portal el={ctx.slots.bottom}>
        {finished ? (
          <div className={`result-banner ${clean ? 'good' : 'ok'} pop-in`}>
            <div>
              <b>{clean ? 'Every note right first time.' : `Done, with ${session.wrong} wrong ${session.wrong === 1 ? 'key' : 'keys'}.`}</b>
              <span className="muted">
                {' '}
                {ft.clean} of {ft.total} {ft.total === 1 ? 'chord' : 'notes and chords'} right first time.
                {!clean && ft.clean / Math.max(1, ft.total) < 0.8 ? ' Once more will make it stick.' : ''}
              </span>
            </div>
            <div className="lesson-actions tight">
              <button type="button" className="btn" onClick={again}>
                Again <Kbd>Space</Kbd>
              </button>
              <button type="button" className="btn primary" onClick={onNext}>
                Continue <Kbd>↵</Kbd>
              </button>
            </div>
          </div>
        ) : (
          <div className="lesson-actions">
            <button type="button" className="btn" onClick={listenToggle}>
              {l.listening ? '❚❚ Pause here' : `▶ Listen at ${step.tempo}%`} <Kbd>Space</Kbd>
            </button>
            <button type="button" className="btn ghost" onClick={showMe} disabled={!cur}>
              Play the next notes for me
            </button>
            <button type="button" className="btn ghost" onClick={again}>
              ⟲ Start again
            </button>
            <button type="button" className="btn ghost" onClick={onNext}>
              Skip this step
            </button>
          </div>
        )}
      </Portal>
    </>
  );
}

// -- in time -------------------------------------------------------------------------------------------------
function TimeStep({ ctx, step, onResult, onNext }: { ctx: Ctx; step: Step; onResult: (r: StepResult & { kind: 'time' }) => void; onNext: () => void }) {
  const { transport, score, section, socket, keys } = ctx;
  const [tempo, setTempo] = useState(step.tempo);
  useEffect(() => setTempo(step.tempo), [step.tempo]);
  const view = useMemo(
    () => passageView(score, section, step.firstBar, step.lastBar, tempo, step.hands, TAKE_LEAD_IN),
    [score, section, step.firstBar, step.lastBar, step.hands, tempo],
  );
  const [phase, setPhase] = useState<'ready' | 'starting' | 'running' | 'result'>('ready');
  const [paused, setPaused] = useState(false);
  const [result, setResult] = useState<TakeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const passMark = Math.max(0.5, ctx.thresholds.note_accuracy - 0.05);

  useEffect(() => {
    if (phaseRef.current === 'running' || phaseRef.current === 'starting') return;
    const stage = transport.stage;
    transport.pause();
    stage.mode = 'target';
    stage.label = '';
    stage.noteNames = false;
    stage.setNotes(view.notes, view.bars, view.range);
    transport.duration = view.duration;
    transport.seek(0);
  }, [transport, view]);

  // the count-in and the live readout follow the clock
  useEffect(() => {
    if (phase !== 'running') return;
    const iv = window.setInterval(() => setNow(transport.clock.now()), 100);
    return () => window.clearInterval(iv);
  }, [phase, transport]);

  useEffect(() => {
    const h = socket.handlers;
    const saved = { started: h.started, judgement: h.judgement, noteOff: h.noteOff, result: h.result, error: h.error, paused: h.paused, resumed: h.resumed };
    h.started = (m) => {
      const stage = transport.stage;
      stage.resetStates();
      transport.duration = m.end_time + 0.2;
      transport.clock.anchor(-(m.starts_in ?? 0), performance.now());
      setPaused(false);
      setPhase('running');
    };
    h.paused = (t) => {
      transport.clock.pause();
      transport.clock.seek(t);
      transport.stage.pressed.clear();
      setPaused(true);
    };
    h.resumed = (t) => {
      transport.clock.anchor(t, performance.now());
      setPaused(false);
    };
    h.judgement = (m) => {
      const stage = transport.stage;
      if (m.verdict === 'miss') {
        if (m.expected_id !== null) stage.setState(m.expected_id, 'miss', m.time);
        return;
      }
      if (m.verdict === 'wrong') {
        stage.flash(m.pitch, transport.clock.now());
        stage.pressed.set(m.pitch, { verdict: 'wrong', hand: m.hand ?? 'R' });
      } else {
        if (m.expected_id !== null) stage.setState(m.expected_id, m.verdict, m.time);
        stage.pressed.set(m.pitch, { verdict: m.verdict, hand: m.hand ?? 'R' });
      }
      if (ctx.source === 'simulator') {
        ctx.sound('on', m.pitch, m.velocity ?? 80);
        window.setTimeout(() => ctx.sound('off', m.pitch, 0), 250);
      }
    };
    h.noteOff = (pitch) => transport.stage.pressed.delete(pitch);
    h.result = (m) => {
      transport.clock.pause();
      setPaused(false);
      transport.stage.pressed.clear();
      const passed = step.whole ? m.progress.clean || m.summary.note_accuracy >= passMark : m.summary.note_accuracy >= passMark;
      setResult(m);
      setPhase('result');
      onResult({ kind: 'time', result: m, passed });
    };
    h.error = (message, context) => {
      saved.error?.(message, context);
      if (context === 'listen') return;
      setError(message);
      setPhase((p) => (p === 'running' || p === 'starting' ? 'ready' : p));
      transport.clock.pause();
    };
    return () => void Object.assign(h, saved);
  });
  // leaving the step mid-take ends the take
  useEffect(
    () => () => {
      if (phaseRef.current === 'running' || phaseRef.current === 'starting') socket.stop();
    },
    [socket],
  );

  // the computer keyboard (and clicks) during a take go to the server to be judged
  useEffect(() => {
    ctx.setSink((kind, pitch, velocity) => {
      if (ctx.source !== 'midi' || ctx.playInput) ctx.sound(kind, pitch, velocity);
      if (phaseRef.current !== 'running') return;
      if (ctx.source === 'virtual') socket.note(kind, pitch, velocity);
    });
    return () => ctx.setSink(null);
  });

  useEffect(() => {
    keys.fitTo(view.notes.map((n) => n.pitch));
  }, [keys, view]);

  const l = useListen(transport, () => transport.seek(0));
  function start() {
    if (l.listening) l.stop();
    setError(null);
    setResult(null);
    transport.stage.resetStates();
    transport.seek(0);
    setPhase('starting');
    socket.start({
      piece_id: ctx.piece.id,
      first_bar: step.firstBar,
      last_bar: step.lastBar,
      tempo_percent: tempo,
      hands: step.hands,
      source: ctx.source,
      port: ctx.port,
      lead_in: TAKE_LEAD_IN,
      session_step: step.id,
    });
  }
  const stop = () => socket.stop();
  const pauseToggle = () => (paused ? socket.resume() : socket.pause());

  const passed = result ? (step.whole ? result.progress.clean || result.summary.note_accuracy >= passMark : result.summary.note_accuracy >= passMark) : false;
  useStepKeys(
    phase === 'result' ? (passed ? onNext : start) : phase === 'ready' ? start : null,
    phase === 'running' ? pauseToggle : phase === 'starting' ? null : phase === 'result' ? (passed ? start : null) : () => l.toggle(view),
  );

  const countIn = phase === 'running' && !paused && now < TAKE_LEAD_IN ? Math.ceil(TAKE_LEAD_IN - now) : null;
  const live = phase === 'running' || phase === 'starting';
  const rung = step.whole ? step.tempo : null;
  return (
    <>
      <Portal el={ctx.slots.top}>
        <div className="lesson-card slim pop-in">
          <div className="lc-eyebrow">{stepEyebrow({ ...step, tempo })}</div>
          <h2>{step.whole ? 'Play the whole section' : 'Now play it in time'}</h2>
          <p className="muted">
            The notes fall at {tempo}% speed. After two seconds of count-in, play along with them.{' '}
            {step.whole
              ? `A clean run (${fmtPercent(ctx.thresholds.note_accuracy)} of notes, steady timing, at the tempo) moves the section up the tempo ladder.`
              : `Aim for ${fmtPercent(passMark)} of the notes.`}
          </p>
          {step.tip && <p className="tip">{step.tip}</p>}
        </div>
      </Portal>
      <Portal el={ctx.slots.bar}>
        {live ? (
          <PlayBar
            transport={transport}
            playing={phase === 'running' && !paused}
            onToggle={() => phase === 'running' && pauseToggle()}
            canSeek={false}
            seekHint="A scored take plays straight through: pause it, or stop it and start again"
            playLabel="Resume"
            pauseLabel="Pause"
            note={paused ? 'paused: practice run' : 'scoring'}
          />
        ) : (
          <PlayBar transport={transport} playing={l.playing} onToggle={() => l.toggle(view)} playLabel="Listen" keys note={phase === 'result' ? 'your take, judged' : `at ${tempo}%`} />
        )}
      </Portal>
      <Portal el={ctx.slots.overlay}>
        {countIn !== null && <div className="count-in numeral">{countIn}</div>}
        {paused && (
          <div className="paused-card">
            <b>Paused</b>
            <span>Space to carry on: the music runs back a second first. A paused run is practice and does not move the tempo ladder.</span>
          </div>
        )}
      </Portal>
      <Portal el={ctx.slots.status}>
        <span>
          {phase === 'running' && paused ? (
            <span className="muted">Paused · notes played now are not counted</span>
          ) : phase === 'running' ? (
            <>
              <span className="dot live" /> {ctx.source === 'midi' ? 'Listening to your piano' : ctx.source === 'simulator' ? 'The simulated pianist is playing' : IN_APP ? 'Tap the keys as the notes reach the line' : 'Play with keys A–; or click the keys'}
            </>
          ) : phase === 'starting' ? (
            'Starting…'
          ) : (
            <>
              {barsWord(step.firstBar, step.lastBar)} at {tempo}% · {SOURCE_LABEL[ctx.source].toLowerCase()}
            </>
          )}
          {error && <span className="coral-text"> · {error}</span>}
        </span>
      </Portal>
      <Portal el={ctx.slots.bottom}>
        {phase === 'result' && result ? (
          <TakeResultPanel result={result} passed={passed} whole={step.whole} passMark={passMark} onAgain={start} onNext={onNext} pieceId={ctx.piece.id} />
        ) : (
          <div className="lesson-actions">
            {live ? (
              <>
                <button type="button" className="btn large" onClick={pauseToggle} disabled={phase !== 'running'}>
                  {paused ? '▶ Resume' : '❚❚ Pause'} <Kbd>Space</Kbd>
                </button>
                <button type="button" className="btn ghost large" onClick={stop}>
                  ■ Stop
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn primary large" onClick={start}>
                  ● Start <Kbd>↵</Kbd>
                </button>
                <button type="button" className="btn large" onClick={() => l.toggle(view)}>
                  {l.playing ? '❚❚ Pause' : l.state === 'paused' ? '▶ Carry on listening' : '▶ Listen first'} <Kbd>Space</Kbd>
                </button>
                <span className="tempo-pick">
                  <span className="small faint">Tempo</span>
                  <Segmented<string>
                    label="Tempo"
                    value={String(tempo)}
                    onChange={(v) => setTempo(Number(v))}
                    options={[50, 70, 100].map((p) => ({ value: String(p), label: `${p}%${rung === p ? ' ·  your rung' : ''}` }))}
                  />
                </span>
                <button type="button" className="btn ghost" onClick={onNext}>
                  Skip this step
                </button>
              </>
            )}
          </div>
        )}
      </Portal>
    </>
  );
}

const EVENT_TEXT = (e: string) => e.replace(/^s(\d+) unlocked$/, 'Section $1 is open').replace(/^climbed to (\d+)%$/, 'Up the ladder: next time the section runs at $1%');

function TakeResultPanel({ result: r, passed, whole, passMark, onAgain, onNext, pieceId }: { result: TakeResult; passed: boolean; whole: boolean; passMark: number; onAgain: () => void; onNext: () => void; pieceId: string }) {
  const s = r.summary;
  const clean = r.progress.clean;
  const headline = whole ? (clean ? 'Clean run.' : passed ? 'Good. Not a clean run yet.' : 'Not yet.') : passed ? 'Nicely done.' : 'Not yet.';
  return (
    <div className={`result-panel ${passed ? (clean || !whole ? 'good' : 'ok') : 'bad'} pop-in`}>
      <div className="rp-head">
        <div>
          <b className="rp-headline">{headline}</b>
          <span className="muted">
            {' '}
            {passed ? '' : `You need ${fmtPercent(passMark)} of the notes to move on. `}
            {whole && !clean && r.progress.gate.length > 0 && `For a clean run: ${r.progress.gate.join('; ')}.`}
          </span>
        </div>
        <div className="lesson-actions tight">
          <button type="button" className={`btn${passed ? '' : ' primary'}`} onClick={onAgain}>
            Try again <Kbd>{passed ? 'Space' : '↵'}</Kbd>
          </button>
          <button type="button" className={`btn${passed ? ' primary' : ' ghost'}`} onClick={onNext}>
            {passed ? 'Continue' : 'Continue anyway'} {passed && <Kbd>↵</Kbd>}
          </button>
        </div>
      </div>
      <div className="rp-stats">
        <div>
          <span className="numeral medium">{fmtPercent(s.note_accuracy)}</span>
          <span className="stat-label">of notes</span>
        </div>
        <div>
          <span className="numeral medium">{fmtPercent(s.timing_error_beats)}</span>
          <span className="stat-label">of a beat, average timing</span>
        </div>
        <div>
          <span className="numeral medium">{Math.round(s.played_bpm)}</span>
          <span className="stat-label">bpm played</span>
        </div>
        <div>
          <span className="numeral medium brass">+{r.reward.xp.total}</span>
          <span className="stat-label">XP{r.reward.level_after > r.reward.level_before ? ` · level ${r.reward.level_after}!` : ''}</span>
        </div>
      </div>
      {r.feedback && (
        <div className="coach">
          <span className="small faint">Coach</span>
          <p>{r.feedback.diagnosis}</p>
          <p className="tip">{r.feedback.drill}</p>
          {r.feedback.hint && <p className="small muted">{r.feedback.hint}</p>}
        </div>
      )}
      {r.progress.events.length > 0 && (
        <ul className="events">
          {r.progress.events.map((e) => (
            <li key={e}>{EVENT_TEXT(e)}</li>
          ))}
        </ul>
      )}
      <a className="small muted" href={playHref(pieceId, { take: r.take_id })}>
        Watch this take over the score ›
      </a>
    </div>
  );
}

// -- done ----------------------------------------------------------------------------------------------------
function DoneStep(props: {
  ctx: Ctx;
  steps: Step[];
  results: Record<string, StepResult>;
  progress: SectionProgress | undefined;
  nextSection: GuideSection | undefined;
  onEnter: () => void;
  onAgain: () => void;
}) {
  const { ctx, steps, results, progress: p, nextSection: ns, onEnter, onAgain } = props;
  const { piece, section: g } = ctx;
  useEffect(() => {
    onEnter();
    ctx.transport.pause();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const goNext = () => (ns ? navigate(learnHref(piece.id, ns.id)) : navigate(pieceHref(piece.id)));
  useStepKeys(goNext, null);
  const whole = steps.find((s) => s.kind === 'time' && s.whole);
  const wholeResult = whole ? results[whole.id] : undefined;
  const played = steps.filter((s) => results[s.id]);
  const mastered = p?.status === 'mastered' || p?.status === 'retained';
  let nextText: string;
  if (mastered) nextText = p?.next_review ? `Mastered. It comes back for a quick review on ${p.next_review}.` : 'Mastered and retained.';
  else if (!p) nextText = '';
  else if (p.rung < 100) nextText = `Next time, run the whole section at ${p.rung}%. Each clean run moves it up the ladder: 50%, 70%, then 100%.`;
  else
    nextText = `${p.clean_days.length} of 2 clean days at full tempo. ${p.clean_days.length ? 'Come back another day for one more clean run to master it.' : 'Two clean runs at 100% on different days master it.'}`;
  return (
    <>
      <Portal el={ctx.slots.top}>
        <div className="lesson-card done-card pop-in">
          <div className="done-mark" aria-hidden="true">
            ✓
          </div>
          <div className="lc-eyebrow">{barsWord(g.first_bar, g.last_bar)}</div>
          <h2>{wholeResult?.kind === 'time' && wholeResult.result.progress.clean ? 'Section learnt: a clean run!' : 'Section lesson finished'}</h2>
          {played.length > 0 && (
            <ul className="done-list">
              {played.map((s) => {
                const r = results[s.id];
                return (
                  <li key={s.id}>
                    <span>{stepLabel(s)}</span>
                    <span className="muted">
                      {r.kind === 'notes'
                        ? r.wrong === 0
                          ? 'every note first time'
                          : `${r.wrong} wrong ${r.wrong === 1 ? 'key' : 'keys'}`
                        : `${fmtPercent(r.result.summary.note_accuracy)} of notes${r.result.progress.clean ? ' · clean' : ''}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {wholeResult?.kind === 'time' && wholeResult.result.progress.events.length > 0 && (
            <ul className="events">
              {wholeResult.result.progress.events.map((e) => (
                <li key={e}>{EVENT_TEXT(e)}</li>
              ))}
            </ul>
          )}
          {nextText && <p className="lc-lead">{nextText}</p>}
        </div>
      </Portal>
      <Portal el={ctx.slots.bottom}>
        <div className="lesson-actions">
          <button type="button" className="btn primary large" onClick={goNext}>
            {ns ? `Next section: ${barsWord(ns.first_bar, ns.last_bar).toLowerCase()} →` : 'Back to the course'} <Kbd>↵</Kbd>
          </button>
          <button type="button" className="btn large" onClick={onAgain}>
            ⟲ Learn this section again
          </button>
          {ns && (
            <a className="btn ghost large" href={pieceHref(piece.id)}>
              Back to the course
            </a>
          )}
        </div>
      </Portal>
    </>
  );
}
