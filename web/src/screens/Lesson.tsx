// The lesson: one section, taught a step at a time. Each step plays a passage on the falling notes while Pianalytics
// listens to the piano: note by note (learn/NotesStep) or in time (learn/TimeStep). Progress is saved at every step,
// so leaving and coming back carries on from the same one. The same studio also runs a drill: any bars, hands and
// tempo on their own (a bar that went wrong, a step of today's session).
import { ArrowRight, Check, ChevronLeft, Play, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBackdrop } from '../backdrop';
import { PianoSound } from '../PianoSound';
import { api, type GuideSection, type LessonPrefs, type LessonState, type SectionProgress } from '../api';
import { describePrefs } from '../course/PathPicker';
import { ModeDialog } from '../course/ModeDialog';
import { fmtDay, fmtPercent, noteName, plural } from '../format';
import { handsInFor, loadCourse, modeFor, sectionMode, sectionSteps, type Course } from '../learn/course';
import { ComputerKeys, isTyping, PlaySocket, type Source } from '../learn/input';
import { NotesStep } from '../learn/NotesStep';
import { InputPicker, passageView, Portal, useListen, useStepKeys, useStudioFocus, type Ctx, type MidiState, type NoteSink, type Slots, type StepResult } from '../learn/parts';
import { summaryText, barsWord, handsWord, lessonProgress, resumeIndex, stepLabel, timeId, type Step } from '../learn/steps';
import { eventText, TimeStep } from '../learn/TimeStep';
import { refreshProfile } from '../me';
import { TOUCH } from '../platform';
import { updateSettings, useSettings } from '../prefs';
import { goBack, learnHref, leaveTo, navigate, pieceHref, type Drill } from '../router';
import { endSession, nextInSession, useSession } from '../session';
import { BackButton, Kbd, LoadError, Loading, StepMark, useLoad } from '../ui';
import { AudioStatus, PlayBar } from '../viz/PlayBar';
import { Transport } from '../viz/transport';

export function LessonScreen({ piece, section, step, drill }: { piece?: string; section?: string; step?: string; drill?: Drill }) {
  const { data, error, reload } = useLoad(async () => {
    let id = piece;
    if (!id) {
      const lib = await api.library();
      id = (lib.pieces.find((p) => p.piece.last_played_at) ?? lib.pieces[0])?.piece.id;
      if (!id) return navigate('#/'), null; // an empty library: Today shows how to begin
    }
    return loadCourse(id);
  }, [piece]);
  if (error)
    return (
      <div className="page">
        <BackButton fallback="#/library" fallbackLabel="Library" />
        <LoadError error={error} retry={reload} />
      </div>
    );
  if (!data) return <Loading />;
  const { sections } = data.guide;
  const has = (id?: string | null) => sections.find((s) => s.id === id)?.id;
  const inBar = drill && sections.find((s) => s.first_bar <= drill.first && drill.first <= s.last_bar)?.id;
  const sec = has(section) ?? inBar ?? has(data.entry.next_section) ?? sections[0].id;
  return <Lesson key={`${data.entry.piece.id}:${sec}`} course={data} sectionId={sec} startStep={step} drill={drill} />;
}

function Lesson({ course, sectionId, startStep, drill }: { course: Course; sectionId: string; startStep?: string; drill?: Drill }) {
  const { entry, score, guide } = course;
  const piece = entry.piece;
  useBackdrop(piece);
  const settings = useSettings()?.settings ?? course.settings.settings;
  const session = useSession();
  const gs = guide.sections.find((s) => s.id === sectionId)!;
  const secIndex = guide.sections.indexOf(gs);
  const [progress, setProgress] = useState<SectionProgress | undefined>(() => entry.sections.find((s) => s.id === gs.id));
  const [lesson, setLesson] = useState<LessonState>(course.lesson);
  const [modeOpen, setModeOpen] = useState(false);
  const handsIn = useMemo(() => handsInFor(score), [score]);
  const mode = modeFor(lesson, gs.id);
  // rebuilt only when what they depend on changes in value: saving progress returns new (equal) objects
  const prefsKey = JSON.stringify(mode);
  const rungKey = `${progress?.status}:${progress?.rung}`;
  const steps = useMemo((): Step[] => {
    if (!drill) return sectionSteps(gs, progress, mode, handsIn);
    const last = Math.min(drill.last, score.bars.length), first = Math.min(drill.first, last);
    const whole = first === gs.first_bar && last === gs.last_bar;
    return [{ id: timeId(first, last), kind: 'time', firstBar: first, lastBar: last, hands: drill.hands, tempo: drill.tempo, whole, chunk: null, tip: null }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gs, rungKey, prefsKey, handsIn, drill, score]);
  const secLesson = lesson.sections[gs.id] ?? { mode: null, done: [], at: null, updated_at: null };
  const [stepId, setStepId] = useState<string>(() =>
    startStep && steps.some((s) => s.id === startStep) ? startStep : steps[resumeIndex(steps, secLesson.done, secLesson.at)].id,
  );
  const found = steps.findIndex((s) => s.id === stepId);
  const index = found >= 0 ? found : resumeIndex(steps, secLesson.done, secLesson.at);
  const step = steps[index];
  const [results, setResults] = useState<Record<string, StepResult>>({});
  const source: Source = settings.midi.default_source;
  const port = settings.midi.input_port;
  const [midi, setMidi] = useState<MidiState>({ state: 'off' });
  const [busy, setBusy] = useState(false);
  const [spoken, say] = useState('');

  // the canvas, transport, socket and computer keys live as long as the lesson
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [gear, setGear] = useState<{ transport: Transport; socket: PlaySocket; keys: ComputerKeys } | null>(null);
  const sink = useRef<NoteSink | null>(null);
  const setSink = useCallback((f: NoteSink | null) => void (sink.current = f), []);
  const [slots, setSlots] = useState<Slots>({ head: null, bottom: null, status: null, overlay: null, bar: null });
  // stable callback refs: a new function each render would detach and re-attach, setting state every time
  const slot = useMemo(() => {
    const make = (k: keyof Slots) => (el: HTMLElement | null) => setSlots((s) => (s[k] === el ? s : { ...s, [k]: el }));
    return { head: make('head'), bottom: make('bottom'), status: make('status'), overlay: make('overlay'), bar: make('bar') };
  }, []);
  const { volume, reverb } = settings.audio;
  const sounds = useRef({ volume, reverb });
  useEffect(() => {
    const transport = new Transport(canvasRef.current!);
    const socket = new PlaySocket();
    const keys = new ComputerKeys();
    void transport.initAudio(sounds.current.volume, sounds.current.reverb);
    setGear({ transport, socket, keys });
    (window as unknown as { __pianalytics?: unknown }).__pianalytics = { transport };
    return () => {
      transport.dispose();
      socket.dispose();
      keys.dispose();
    };
  }, []);
  useEffect(() => {
    sounds.current = { volume, reverb };
    gear?.transport.piano?.setVolume(volume);
    gear?.transport.piano?.setReverb(reverb);
  }, [gear, volume, reverb]);
  useStudioFocus();

  // the inputs all end up in the current step's sink
  useEffect(() => {
    if (!gear) return;
    const { keys, socket } = gear;
    keys.enabled = source === 'virtual';
    keys.onNote = (k, p, v) => sink.current?.(k, p, v);
    const h = socket.handlers;
    h.input = (k, p, v) => sink.current?.(k, p, v);
    h.midi = (state, p) => setMidi({ state, port: p });
    h.listening = (src, p) => src === 'midi' && p && setMidi({ state: 'connected', port: p });
    h.error = (message, context) => (context === 'listen' || context === 'connection') && setMidi({ state: 'error', message });
    h.closed = () => source === 'midi' && setMidi({ state: 'error', message: 'Pianalytics stopped answering. Trying again' });
  }, [gear, source]);

  // on the USB piano the server listens to the port and forwards every note, except in a take, which has the port
  useEffect(() => {
    if (!gear || source !== 'midi') return setMidi({ state: 'off' });
    if (busy) return;
    gear.socket.listen('midi', port);
    return () => gear.socket.unlisten();
  }, [gear, source, port, busy]);

  // clicks and taps on the drawn keys play them; each finger is its own key, for chords
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !gear || source !== 'virtual') return;
    const held = new Map<number, number>(); // pointer id -> pitch
    const down = (e: PointerEvent) => {
      const p = gear.transport.stage.pitchAt(e.clientX, e.clientY, e.pointerType === 'touch' ? 12 : 0);
      if (p === null) return;
      e.preventDefault();
      held.set(e.pointerId, p);
      sink.current?.('on', p, 80);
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
      for (const p of held.values()) sink.current?.('off', p, 0);
      c.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [gear, source]);

  // the keys on screen, the computer keyboard and the simulated pianist; the USB piano is always heard (audio/live.ts)
  const sound = useCallback<NoteSink>(
    (kind, pitch, velocity) => {
      const piano = gear?.transport.piano;
      if (!piano) return;
      if (source === 'virtual') return piano.ownNote(kind, pitch, velocity);
      if (kind === 'on') {
        void piano.resume();
        piano.noteOn(pitch, velocity);
      } else piano.noteOff(pitch);
    },
    [gear, source],
  );

  // where the learner is, saved as they go; steps finished meanwhile go in the same request
  const save = useCallback(
    (body: { at?: string; done?: string[]; reset?: boolean }) => void api.lessonProgress(piece.id, { section_id: gs.id, ...body }).then(setLesson, () => undefined),
    [piece.id, gs.id],
  );
  const chosen = sectionMode(lesson, gs.id) !== null;
  useEffect(() => {
    if (!drill && step.kind !== 'intro' && step.kind !== 'done') save({ at: step.id });
    say(`${stepLabel(step)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id]);

  const go = (i: number) => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // Enter and Space act on the new step
    gear?.transport.piano?.allOff();
    setStepId(steps[Math.max(0, Math.min(steps.length - 1, i))].id);
  };
  const next = () => {
    if (!drill) return go(index + 1);
    if (session) nextInSession();
    else leaveTo(learnHref(piece.id, gs.id));
  };
  const exit = () => {
    endSession();
    if (drill && session) leaveTo('#/');
    else if (drill) goBack(learnHref(piece.id, gs.id)); // to the lesson, or to Progress, where it was opened
    else leaveTo(pieceHref(piece.id));
  };
  async function begin() {
    if (!chosen) await api.saveSectionMode(piece.id, gs.id, mode).then(setLesson, () => undefined);
    save({ done: ['intro'], at: steps[index + 1]?.id });
    go(index + 1);
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        exit();
      } else if (e.code === 'Backspace' && index > 0 && !busy) go(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const record = (r: StepResult) => {
    setResults((m) => ({ ...m, [step.id]: r }));
    if (!drill && (r.kind === 'notes' || r.passed)) save({ done: [step.id] });
    if (r.kind === 'time' && r.result.progress.gated_run)
      api.progress(piece.id).then((p) => setProgress(p.sections.find((s) => s.id === gs.id)), () => undefined);
    void refreshProfile();
  };

  const work = steps.filter((s) => s.kind === 'notes' || s.kind === 'time');
  const ctx: Ctx | null = gear
    ? { piece, score, section: gs, ...gear, source, port, midi, settings, thresholds: course.settings.thresholds, slots, setSink, sound, setBusy, say }
    : null;
  const lp = lessonProgress(steps, secLesson.done);
  const intro = step.kind === 'intro', done = step.kind === 'done';
  const where = drill
    ? session
      ? `${session.at + 1} of ${session.items.length} in today's session`
      : 'Practice'
    : `Section ${secIndex + 1} of ${guide.sections.length}, ${barsWord(gs.first_bar, gs.last_bar).toLowerCase()}`;

  return (
    <div className="studio">
      <header className="studio-top">
        <button type="button" className="btn ghost icon" onClick={exit} title={drill ? 'Leave (Esc)' : 'Leave the lesson. Your place is saved (Esc)'} aria-label="Leave the lesson">
          <X />
        </button>
        {!drill && (
          <button type="button" className="btn ghost icon" onClick={() => go(index - 1)} disabled={index === 0 || busy} title="Back a step (Backspace)" aria-label="Back a step">
            <ChevronLeft />
          </button>
        )}
        <div className="studio-title">
          <h1 className="lesson-name truncate">{piece.title}</h1>
          <small className="truncate">
            {where}
            {!drill && !intro && !done && `, step ${work.indexOf(step) + 1} of ${work.length}`}
          </small>
          {!drill && (
            <ol className="lesson-keys" aria-label={`${lp.done} of ${lp.total} steps done`}>
              {work.map((s) => {
                const isDone = secLesson.done.includes(s.id);
                return (
                  <li key={s.id} className={`${isDone ? 'done' : ''}${s.id === step.id ? ' on' : ''}`}>
                    <button type="button" title={stepLabel(s)} aria-label={`${stepLabel(s)}${isDone ? ', done' : ''}`} aria-current={s.id === step.id ? 'step' : undefined} onClick={() => go(steps.indexOf(s))} />
                  </li>
                );
              })}
            </ol>
          )}
        </div>
        <InputPicker
          source={source}
          port={port}
          midi={midi}
          disabled={busy}
          onChange={(s, p) => {
            updateSettings({ midi: { default_source: s, input_port: p } });
            if (s === 'midi' && source === 'midi') gear?.socket.listen('midi', p);
          }}
        />
        <PianoSound compact />
        {!drill && (
          <button type="button" className="btn ghost icon" onClick={() => setModeOpen(true)} disabled={busy} title="How you learn this section" aria-label="How you learn this section">
            <SlidersHorizontal />
          </button>
        )}
      </header>
      <div className="sr-only" role="status">
        {spoken}
      </div>

      <div ref={slot.head} hidden={intro || done} />
      <div className={intro ? 'lesson-intro' : 'studio-main'} hidden={done}>
        {ctx && intro && <IntroInfo key={gs.id} ctx={ctx} steps={steps} done={secLesson.done} mode={mode} onMode={() => setModeOpen(true)} onStep={(s) => go(steps.indexOf(s))} />}
        <section className="stage-panel" aria-label="Falling notes" key="stage">
          <div ref={slot.bar} />
          <div className="stage-wrap">
            <canvas ref={canvasRef} className="stage" role="img" aria-label={`${barsWord(step.firstBar, step.lastBar)}, ${handsWord(step.hands)}`} />
            <div ref={slot.overlay} className="stage-overlay" />
          </div>
          <div className="stage-foot">
            <div ref={slot.status} />
            {gear && <AudioStatus transport={gear.transport} />}
          </div>
        </section>
      </div>
      {done && ctx && (
        <DoneInfo
          course={course}
          section={gs}
          steps={work}
          doneIds={secLesson.done}
          results={results}
          progress={progress}
          transport={ctx.transport}
          onAllDone={() => save({ done: ['done'] })}
          onStep={(s) => go(steps.indexOf(s))}
        />
      )}
      <div ref={slot.bottom} className="studio-bottom">
        {done && (
          <DoneActions
            next={guide.sections[secIndex + 1]}
            pieceId={piece.id}
            onAgain={() => {
              save({ reset: true, at: 'intro' });
              setResults({});
              setStepId('intro');
            }}
          />
        )}
      </div>

      {ctx && intro && <IntroStage ctx={ctx} steps={steps} onStart={() => void begin()} />}
      {ctx && step.kind === 'notes' && <NotesStep key={step.id} ctx={ctx} step={step} onFinished={record} onNext={next} />}
      {ctx && step.kind === 'time' && (
        <TimeStep key={step.id} ctx={ctx} step={step} drill={drill ? { target: session ? drill.tempo : 100, session } : undefined} locked={progress?.status === 'locked'} onResult={record} onNext={next} />
      )}
      <ModeDialog open={modeOpen} pieceId={piece.id} section={gs} initial={mode} onClose={() => setModeOpen(false)} onSaved={setLesson} />
    </div>
  );
}

// -- the start of a section --------------------------------------------------------------------------------------
function IntroInfo({ ctx, steps, done, mode, onMode, onStep }: { ctx: Ctx; steps: Step[]; done: string[]; mode: LessonPrefs; onMode: () => void; onStep: (s: Step) => void }) {
  const g = ctx.section;
  const plan = steps.filter((s) => s.kind === 'notes' || s.kind === 'time');
  return (
    <div className="info" key="info">
      <h2 className="info-title">{barsWord(g.first_bar, g.last_bar)}</h2>
      <p>{summaryText(g.summary)}</p>
      {g.intro && <p className="muted">{g.intro}</p>}
      {g.problems.length > 0 && (
        <>
          <h3>What to watch for</h3>
          <ul className="problems">
            {g.problems.map((p, i) => (
              <li key={i}>
                <span className="small muted">
                  {barsWord(p.first_bar, p.last_bar)}, {p.hand === 'both' ? 'both hands' : handsWord(p.hand as 'L' | 'R')}
                </span>
                {p.description}
              </li>
            ))}
          </ul>
        </>
      )}
      {g.fingering.length > 0 && (
        <>
          <h3>Fingering</h3>
          <ul className="fingering">
            {g.fingering.map((f, i) => (
              <li key={i}>
                <span className="small muted">
                  Bar {f.bar}, {handsWord(f.hand)}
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
      <div className="row between" style={{ marginTop: 20 }}>
        <h3 style={{ margin: 0 }}>Your steps</h3>
        <button type="button" className="btn ghost small" onClick={onMode}>
          Change
        </button>
      </div>
      <p className="small muted">{describePrefs(mode)}</p>
      <ol className="step-list">
        {plan.map((s, i) => {
          const isDone = done.includes(s.id);
          return (
            <li key={s.id}>
              <button type="button" className={isDone ? 'done' : ''} onClick={() => onStep(s)}>
                <StepMark done={isDone} n={i + 1} />
                <span>{stepLabel(s)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function IntroStage({ ctx, steps, onStart }: { ctx: Ctx; steps: Step[]; onStart: () => void }) {
  const { transport, score, section: g } = ctx;
  const rung = steps.find((s) => s.kind === 'time' && s.whole)?.tempo ?? 50;
  const view = useMemo(() => passageView(score, g, g.first_bar, g.last_bar, rung, 'both', 1), [score, g, rung]);
  const l = useListen(transport, () => transport.seek(0));
  useEffect(() => {
    l.stop();
    transport.pause();
    transport.setClicks([], 0);
    Object.assign(transport.stage, { mode: 'target', label: '', noteNames: false });
    transport.stage.setNotes(view.notes, view.bars, view.range);
    transport.duration = view.duration;
    transport.seek(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport, view]);
  // the keys can be tried out before starting
  useEffect(() => {
    ctx.keys.fitTo(view.notes.map((n) => n.pitch));
    ctx.setSink((kind, pitch, velocity) => {
      if (ctx.source !== 'midi') ctx.sound(kind, pitch, velocity);
      if (kind === 'on') transport.stage.pressed.set(pitch, { verdict: 'pending', hand: 'R' });
      else transport.stage.pressed.delete(pitch);
    });
    return () => ctx.setSink(null);
  });
  useStepKeys(onStart, () => l.toggle(view));
  return (
    <>
      <Portal el={ctx.slots.bar}>
        <PlayBar transport={transport} playing={l.playing} onToggle={() => l.toggle(view)} playLabel="Listen" keys />
      </Portal>
      <Portal el={ctx.slots.status}>
        <span>The section at {rung}% of its written speed</span>
      </Portal>
      <Portal el={ctx.slots.bottom}>
        <button type="button" className="btn primary large" onClick={onStart}>
          <Play aria-hidden="true" /> Start <Kbd>Enter</Kbd>
        </button>
        <button type="button" className="btn large" onClick={() => l.toggle(view)}>
          {l.playing ? 'Pause' : 'Listen first'} <Kbd>Space</Kbd>
        </button>
        {TOUCH && window.innerWidth < 500 && <span className="small muted">Wide passages are easier with the phone on its side.</span>}
      </Portal>
    </>
  );
}

// -- the end of a section -----------------------------------------------------------------------------------------
function DoneInfo(props: {
  course: Course;
  section: GuideSection;
  steps: Step[];
  doneIds: string[];
  results: Record<string, StepResult>;
  progress: SectionProgress | undefined;
  transport: Transport;
  onAllDone: () => void;
  onStep: (s: Step) => void;
}) {
  const { section: g, steps, doneIds, results, progress: p, transport, onAllDone, onStep } = props;
  const all = steps.every((s) => doneIds.includes(s.id));
  const said = useRef(false);
  useEffect(() => transport.pause(), [transport]);
  useEffect(() => {
    if (!all || said.current) return;
    said.current = true;
    onAllDone();
  }, [all, onAllDone]);
  const mastered = p?.status === 'mastered' || p?.status === 'retained';
  // only a run of the whole section with both its hands moves it on
  const clean = Object.values(results).some((r) => r.kind === 'time' && r.result.progress.clean && r.result.progress.gated_run);
  const oneHanded = steps.some((s) => { const r = results[s.id]; return s.whole && r?.kind === 'time' && r.hands !== s.hands; });
  const events = Object.values(results).flatMap((r) => (r.kind === 'time' ? r.result.progress.events : []));
  const nextText = !p
    ? ''
    : mastered
      ? p.next_review
        ? `Mastered. It comes back for a short review on ${fmtDay(p.next_review)}.`
        : 'Mastered, and kept through its reviews.'
      : p.rung < 100
        ? `The whole section now runs at ${p.rung}%. Each clean run${oneHanded ? ' with both hands' : ''} takes it up: 50%, 70%, then 100%.`
        : p.clean_days.length
          ? 'One clean run at full tempo is done. Another, on a different day, masters it.'
          : 'Two clean runs at full tempo, on different days, master it.';
  const missing = steps.filter((s) => !doneIds.includes(s.id));
  const after = props.course.guide.sections[props.course.guide.sections.indexOf(g) + 1];
  const opens = after && !clean && p?.status === 'learning' && p.rung === 50 ? ` A clean run of the whole section opens ${barsWord(after.first_bar, after.last_bar).toLowerCase()}.` : '';
  return (
    <div className="studio-body">
      <div className="inner pop-in">
        <span className="big-check" aria-hidden="true">
          <Check />
        </span>
        <h2 className="info-title">{!all ? 'The end of the section' : clean ? 'A clean run of the whole section' : 'Section finished'}</h2>
        <p className="muted">
          {barsWord(g.first_bar, g.last_bar)}. {!all ? `${plural(missing.length, 'step')} still to do.` : nextText}
          {opens}
        </p>
        {events.length > 0 && <p className="good-text">{[...new Set(events.map(eventText))].join('. ')}</p>}
        <ul className="done-list list">
          {steps.map((s) => {
            const r = results[s.id], ok = doneIds.includes(s.id);
            return (
              <li key={s.id}>
                <span className="row">
                  {ok ? <Check className="good-text" aria-label="done" /> : <span className="dot" />}
                  {stepLabel(r?.kind === 'time' ? { ...s, tempo: r.tempo } : s)}
                  {r?.kind === 'time' && r.hands !== s.hands && `, ${handsWord(r.hands)}`}
                </span>
                {r ? (
                  <span className="muted small tabular">
                    {r.kind === 'notes' ? (r.wrong === 0 ? 'every note first time' : plural(r.wrong, 'wrong key')) : `${fmtPercent(r.result.summary.note_accuracy)} of the notes${r.result.progress.clean ? ', clean' : ''}`}
                  </span>
                ) : (
                  !ok && (
                    <button type="button" className="btn ghost small" onClick={() => onStep(s)}>
                      Do it now
                    </button>
                  )
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function DoneActions({ next, pieceId, onAgain }: { next: GuideSection | undefined; pieceId: string; onAgain: () => void }) {
  const onward = () => (next ? navigate(learnHref(pieceId, next.id)) : leaveTo(pieceHref(pieceId)));
  useStepKeys(onward, null);
  return (
    <>
      <button type="button" className="btn primary large" onClick={onward}>
        {next ? `Next: ${barsWord(next.first_bar, next.last_bar).toLowerCase()}` : 'Back to the course'} <ArrowRight aria-hidden="true" /> <Kbd>Enter</Kbd>
      </button>
      <button type="button" className="btn large" onClick={onAgain}>
        <RotateCcw aria-hidden="true" /> Learn it again
      </button>
      {next && (
        <button type="button" className="btn ghost large" onClick={() => leaveTo(pieceHref(pieceId))}>
          Back to the course
        </button>
      )}
    </>
  );
}
