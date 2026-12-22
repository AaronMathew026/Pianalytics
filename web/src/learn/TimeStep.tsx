// In time: a take at a tempo, judged live by the server, then what to do about it.
import { ArrowRight, Hammer, Minus, Music, Pause, Play, Plus, RotateCcw, SkipForward, Square, Timer } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TakeResult } from '../api';
import { fmtPercent, plural } from '../format';
import { TOUCH } from '../platform';
import { updateSettings } from '../prefs';
import { drillHref, navigate, playHref } from '../router';
import type { Session } from '../session';
import { Kbd, Segmented, toast } from '../ui';
import { beatsOf, countInFor } from '../viz/layout';
import { PlayBar } from '../viz/PlayBar';
import { coverage, KEY_LETTER, KEYS_SPAN } from './input';
import { midiText, passageView, Portal, useListen, useStepKeys, type Ctx, type StepResult } from './parts';
import { StepHead } from './StepHead';
import type { Hands, Step } from './steps';

const Sheet = lazy(() => import('../viz/Sheet'));
const VIEW = 'pianalytics.view';
const wantsSheet = () => {
  try {
    return localStorage.getItem(VIEW) === 'sheet';
  } catch {
    return false;
  }
};

type Phase = 'ready' | 'starting' | 'running' | 'judging' | 'result';
const TEMPO_MIN = 25, TEMPO_MAX = 150;

export interface DrillInfo {
  /** the tempo to work up to */
  target: number;
  session: Session | null;
}

export function TimeStep({ ctx, step, drill, locked, onResult, onNext }: { ctx: Ctx; step: Step; drill?: DrillInfo; /** the section before has no clean run yet */ locked?: boolean; onResult: (r: StepResult & { kind: 'time' }) => void; onNext: () => void }) {
  const { transport, score, section, socket, keys, settings } = ctx;
  const [tempo, setTempo] = useState(step.tempo);
  const passMark = Math.max(0.5, ctx.thresholds.note_accuracy - 0.05);
  // the computer keyboard is an octave and a half: where both hands do not fit on it, one hand is the step
  const oneHand = useMemo(() => {
    if (TOUCH || ctx.source !== 'virtual' || step.hands !== 'both') return null;
    const of = (h: Hands) => coverage(score.notes.filter((n) => n.bar >= step.firstBar && n.bar <= step.lastBar && (h === 'both' || n.hand === h)).map((n) => n.pitch));
    // a note out of reach would be called missed, so both hands need every note; a whole section, enough for a clean run
    if (of('both') >= (step.whole ? ctx.thresholds.note_accuracy : 1)) return null;
    const [R, L] = [of('R'), of('L')];
    return Math.max(R, L) < passMark ? null : R >= L ? 'R' : 'L';
  }, [ctx.source, step, score, passMark, ctx.thresholds.note_accuracy]);
  const [hands, setHands] = useState<Hands>(oneHand ?? step.hands);
  useEffect(() => setHands(oneHand ?? step.hands), [oneHand, step.hands]);
  const [sheet, setSheet] = useState(wantsSheet);
  const [marks, setMarks] = useState<Map<number, string>>(new Map());
  const [phase, setPhase] = useState<Phase>('ready');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [rungMoved, setRungMoved] = useState<number | null>(null);
  // a clean run raises the rung while its result is on screen: the new tempo applies from the next take
  useEffect(() => {
    if (phaseRef.current === 'result') setRungMoved(step.tempo);
    else setTempo(step.tempo);
  }, [step.tempo]);

  const count = useMemo(() => countInFor(score.bars[step.firstBar - 1], tempo, settings.practice.count_in), [score, step.firstBar, tempo, settings.practice.count_in]);
  const view = useMemo(() => passageView(score, section, step.firstBar, step.lastBar, tempo, hands, count.seconds), [score, section, step.firstBar, step.lastBar, hands, tempo, count]);
  const [paused, setPaused] = useState(false);
  const [result, setResult] = useState<TakeResult | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [beat, setBeat] = useState(-1);
  const live = phase === 'starting' || phase === 'running' || phase === 'judging';
  const { setBusy } = ctx;
  useEffect(() => {
    setBusy(live);
    return () => setBusy(false);
  }, [live, setBusy]);

  // the clicks: the count-in always, the bars when the metronome is on
  const clicksFor = useCallback(
    (countIn: boolean) => {
      const before = Array.from({ length: countIn ? count.beats : 0 }, (_, k) => ({ time: k * count.beat, accent: k % count.perBar === 0 }));
      transport.setClicks([...before, ...(settings.practice.metronome ? beatsOf(view.bars) : [])], settings.practice.metronome_volume);
    },
    [transport, count, view, settings.practice.metronome, settings.practice.metronome_volume],
  );

  // between takes the bar rests just before the first note, not at the empty start of the count-in
  const rest = Math.max(0, (view.notes[0]?.start ?? 0) - 0.8);
  const l = useListen(transport, () => transport.seek(rest));
  const listenRef = useRef(l);
  listenRef.current = l;
  useEffect(() => {
    if (live) return;
    const stage = transport.stage;
    const was = listenRef.current.state === 'playing';
    listenRef.current.stop();
    transport.pause();
    stage.mode = 'target';
    stage.label = '';
    stage.noteNames = false;
    stage.setNotes(view.notes, view.bars, view.range);
    transport.duration = view.duration;
    transport.seek(rest);
    if (was) void listenRef.current.start(view); // changed while listening: hear the new one
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport, view]);
  useEffect(() => clicksFor(live), [clicksFor, live]);
  useEffect(() => () => transport.setClicks([], 0), [transport]);

  // the count-in follows the clock; and if the end is long past with no verdict, the take is lost
  const endAt = useRef(0);
  const lost = useCallback(
    (why: string) => {
      transport.clock.pause();
      transport.stage.pressed.clear();
      transport.duration = view.duration;
      transport.seek(rest);
      setPaused(false);
      setPhase('ready');
      setNote({ text: why, bad: true });
    },
    [transport, view, rest],
  );
  useEffect(() => {
    if (phase !== 'running' && phase !== 'judging') return;
    const iv = window.setInterval(() => {
      const now = transport.clock.now();
      setBeat(count.beats && now >= -0.05 && now < count.seconds - 0.02 ? Math.floor((now + 0.05) / count.beat) : -1);
      if (transport.clock.playing && now > endAt.current + 0.1) setPhase('judging');
      if (transport.clock.playing && now > endAt.current + 6) lost('No answer came back for that take. Try it again.');
    }, 50);
    return () => window.clearInterval(iv);
  }, [phase, transport, count, lost]);

  const passedBy = useCallback(
    (r: TakeResult) => !r.demo && !r.too_little && !r.summary.stopped_early && (hands === step.hands || hands === oneHand) && (r.progress.clean || r.summary.note_accuracy >= passMark),
    [hands, step.hands, oneHand, passMark],
  );

  useEffect(() => {
    const h = socket.handlers;
    const saved = { ...h };
    h.started = (m) => {
      transport.stage.resetStates();
      setMarks(new Map());
      transport.duration = m.end_time + 30; // the server says when it ends
      endAt.current = m.end_time;
      transport.clock.anchor(-(m.starts_in ?? 0), performance.now());
      setPaused(false);
      setPhase('running');
      ctx.say('The take has started.');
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
      if (m.expected_id !== null && m.verdict !== 'wrong') setMarks((now) => new Map(now).set(m.expected_id!, m.verdict));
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
    const over = () => {
      transport.clock.pause();
      transport.stage.pressed.clear();
      transport.duration = view.duration;
      setPaused(false);
    };
    h.result = (m) => {
      over();
      transport.seek(rest); // the start of the take, coloured with how each note went
      const passed = passedBy(m);
      setResult(m);
      setPhase('result');
      ctx.say(`${passed ? 'Passed' : 'Finished'}. ${fmtPercent(m.summary.note_accuracy)} of the notes. ${m.feedback?.diagnosis ?? ''}`);
      onResult({ kind: 'time', result: m, passed, tempo, hands });
    };
    h.discarded = () => {
      over();
      transport.seek(rest);
      setPhase('ready');
      setNote({ text: ctx.source === 'midi' ? 'No notes arrived from your piano, so nothing was kept.' : 'You did not play a note, so nothing was kept.' });
    };
    h.error = (message, context) => {
      if (context === 'listen') return saved.error?.(message, context);
      lost(message);
    };
    h.closed = () => {
      saved.closed?.();
      if (phaseRef.current !== 'ready' && phaseRef.current !== 'result') lost('The connection to Pianalytics was lost, so that take was not kept.');
    };
    return () => void Object.assign(h, { started: undefined, paused: undefined, resumed: undefined, judgement: undefined, noteOff: undefined, result: undefined, discarded: undefined }, saved);
  });
  // leaving mid-take drops it; hiding the page pauses it
  useEffect(() => {
    const hide = () => document.visibilityState === 'hidden' && phaseRef.current === 'running' && socket.pause();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      if (phaseRef.current !== 'ready' && phaseRef.current !== 'result') socket.cancel();
    };
  }, [socket]);

  // the computer keyboard, clicks and taps during a take go to the server to be judged
  useEffect(() => {
    ctx.setSink((kind, pitch, velocity) => {
      if (ctx.source !== 'midi' || settings.audio.play_input) ctx.sound(kind, pitch, velocity);
      if (phaseRef.current === 'running') {
        if (ctx.source === 'virtual') socket.note(kind, pitch, velocity);
      } else if (kind === 'on') transport.stage.pressed.set(pitch, { verdict: 'pending', hand: 'R' });
      else transport.stage.pressed.delete(pitch);
    });
    return () => ctx.setSink(null);
  });
  useEffect(() => keys.fitTo(view.notes.map((n) => n.pitch)), [keys, view]);
  // the letters stay on the keys this passage uses
  const typed = ctx.source === 'virtual' && !TOUCH && settings.stage.key_letters;
  useEffect(() => {
    const stage = transport.stage;
    stage.capKeys = [...new Set(view.notes.map((n) => n.pitch))];
    stage.keyText = typed ? (p) => KEY_LETTER[p - keys.octave] : null;
    return () => {
      stage.capKeys = [];
      stage.keyText = null;
    };
  }, [transport, keys, view, typed]);

  // a new take, perhaps with another tempo: the view changes first, then it starts
  const [asked, setAsked] = useState(0);
  function start(t = rungMoved ?? tempo) {
    setRungMoved(null);
    l.stop();
    setNote(null);
    setResult(null);
    setTempo(t);
    setPhase('ready');
    setAsked((n) => n + 1);
  }
  useEffect(() => {
    if (!asked) return;
    transport.stage.resetStates();
    transport.seek(0);
    void transport.piano?.resume();
    setPhase('starting');
    socket.start({ piece_id: ctx.piece.id, first_bar: step.firstBar, last_bar: step.lastBar, tempo_percent: tempo, hands, source: ctx.source, port: ctx.port, lead_in: count.seconds, session_step: step.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  function stop() {
    if (transport.clock.now() < count.seconds) {
      // before the music began there is nothing to judge
      socket.cancel();
      transport.clock.pause();
      transport.duration = view.duration;
      transport.seek(rest);
      setPaused(false);
      setPhase('ready');
    } else socket.stop();
  }
  const unplugged = ctx.source === 'midi' && ctx.midi.state === 'disconnected';
  const pauseToggle = () => (paused ? !unplugged && socket.resume() : socket.pause());

  // after a take: what to do next
  const r = result;
  const passed = r ? passedBy(r) : false;
  const trouble = r && !r.demo ? hardestBar(r) : null;
  const faster = passed && drill && tempo < drill.target ? Math.min(drill.target, tempo + 10) : null;
  const canFix = trouble && !(step.firstBar === step.lastBar) && !drill;
  const fix = () => trouble && navigate(drillHref(ctx.piece.id, { first: trouble.bar, last: trouble.bar, hands: trouble.hands, tempo: Math.max(40, tempo - 20) }, section.id));
  const enter: (() => void) | null = phase === 'result' ? (faster ? () => start(faster) : passed ? onNext : canFix ? fix : () => start()) : phase === 'ready' ? () => start() : null;
  const space: (() => void) | null = phase === 'running' ? pauseToggle : phase === 'result' ? () => start() : phase === 'ready' ? () => l.toggle(view) : null;
  useStepKeys(enter, space);

  const from = score.bars[step.firstBar - 1]?.start ?? 0;
  const scoreTime = useCallback(() => from + ((transport.clock.now() - view.leadIn) * tempo) / 100, [transport, view, tempo, from]);
  const reach = !TOUCH && ctx.source === 'virtual' && view.notes.some((n) => n.pitch < keys.octave || n.pitch > keys.octave + KEYS_SPAN);
  const both = step.hands === 'both' && new Set(score.notes.filter((n) => n.bar >= step.firstBar && n.bar <= step.lastBar).map((n) => n.hand)).size > 1;
  return (
    <>
      <Portal el={ctx.slots.head}>
        <StepHead step={{ ...step, hands }} title={drill ? 'Work on these bars' : step.whole ? 'Play the whole section' : 'Now play it in time'}>
          {drill
            ? `Slow enough to be easy, then a little faster each time, up to ${drill.target}%.`
            : step.whole && oneHand && hands === oneHand
              ? `Play the ${oneHand === 'R' ? 'right' : 'left'} hand along at ${tempo}%. Get ${fmtPercent(passMark)} of its notes to move on. The tempo goes up with clean runs of both hands.`
              : step.whole
              ? `Play along at ${tempo}%. A clean run is ${fmtPercent(ctx.thresholds.note_accuracy)} of the notes, evenly in time${locked ? '. This is practice until the section before has one: its clean run opens this section.' : ', and moves the section up to the next tempo.'}`
              : `Play along at ${tempo}%. Get ${fmtPercent(passMark)} of the notes to move on.`}
        </StepHead>
      </Portal>
      <Portal el={ctx.slots.bar}>
        <PlayBar
          transport={transport}
          playing={live ? !paused : l.playing}
          onToggle={() => (live ? phase === 'running' && pauseToggle() : l.toggle(view))}
          canSeek={!live}
          seekHint="A take plays straight through"
          playLabel={live ? 'Resume' : 'Listen'}
          keys={!live}
          length={live ? endAt.current || view.duration : undefined}
        />
      </Portal>
      <Portal el={ctx.slots.overlay}>
        {sheet && (
          <Suspense fallback={null}>
            <Sheet score={score} firstBar={step.firstBar} lastBar={step.lastBar} hands={hands} position={scoreTime} marks={marks} onSeek={(t) => !live && transport.seek(view.leadIn + ((t - from) * 100) / tempo)} />
          </Suspense>
        )}
        {beat >= 0 && !paused && phase === 'running' && (
          <div className="count-in numeral" key={beat}>
            {(beat % count.perBar) + 1}
          </div>
        )}
        {paused && (
          <div className="paused-card">
            <b>{unplugged ? 'Your piano was unplugged' : 'Paused'}</b>
            <span>{unplugged ? 'Plug it back in to carry on, or stop the take.' : 'The music runs back a second when you carry on. A run with a pause does not count as a clean one.'}</span>
          </div>
        )}
      </Portal>
      <Portal el={ctx.slots.status}>
        {note && phase === 'ready' ? (
          <span className={note.bad ? 'bad-text' : undefined} role="alert">
            {note.text}
          </span>
        ) : ctx.source === 'midi' && ctx.midi.state !== 'connected' && ctx.midi.state !== 'off' ? (
          <span className="bad-text">{midiText(ctx.midi)}</span>
        ) : phase === 'running' && !paused ? (
          <span>
            <span className="dot live" /> {ctx.source === 'midi' ? 'Listening to your piano' : ctx.source === 'simulator' ? 'The simulated pianist is playing' : TOUCH ? 'Tap the keys as the notes reach the line' : 'Play the keys A to ; as the notes reach the line'}
          </span>
        ) : phase === 'starting' || phase === 'judging' ? (
          <span>{phase === 'starting' ? 'Starting' : 'Checking your take'}</span>
        ) : oneHand && hands === oneHand && phase === 'ready' ? (
          <span>
            Both hands do not fit on the computer keyboard, so play the {oneHand === 'R' ? 'right' : 'left'} hand.{step.whole ? ' Clean runs of both need a piano.' : ''}
          </span>
        ) : reach && phase === 'ready' ? (
          <span>The computer keyboard reaches only some of these notes. {both ? 'Try one hand at a time.' : 'A piano plays them all.'}</span>
        ) : (
          <span>{phase === 'result' ? (sheet ? 'Your take: green was right, amber early or late, a cross missed' : 'Your take: right notes stay bright, missed ones are dashed') : ''}</span>
        )}
      </Portal>
      <Portal el={ctx.slots.bottom}>
        {phase === 'result' && r ? (
          <div className="result">
            <div className="result-line">
              <div className="grow">
                <b className="head">{headline(r, passed, step.whole, !!drill, tempo)}</b>
                <Facts r={r} />
              </div>
              {faster ? (
                <button type="button" className="btn primary large" onClick={() => start(faster)}>
                  Faster: {faster}% <Kbd>Enter</Kbd>
                </button>
              ) : passed ? null : canFix ? (
                <button type="button" className="btn primary large" onClick={fix}>
                  <Hammer aria-hidden="true" /> Work on bar {trouble.bar} <Kbd>Enter</Kbd>
                </button>
              ) : null}
              <button type="button" className={`btn large${!passed && !canFix ? ' primary' : ''}`} onClick={() => start()}>
                <RotateCcw aria-hidden="true" /> {rungMoved && rungMoved !== tempo ? `Again at ${rungMoved}%` : 'Try again'} <Kbd>{!passed && !canFix ? 'Enter' : 'Space'}</Kbd>
              </button>
              <button type="button" className={`btn large${passed && !faster ? ' primary' : ' ghost'}`} onClick={onNext}>
                {drill ? (drill.session ? (drill.session.at + 1 < drill.session.items.length ? 'Next' : 'Finish') : 'Back to the lesson') : passed ? 'Continue' : 'Skip'}
                {passed && !faster ? <Kbd>Enter</Kbd> : null}
              </button>
            </div>
            <Coach r={r} pieceId={ctx.piece.id} latency={settings.midi.latency_ms} whole={step.whole} />
          </div>
        ) : live ? (
          <>
            <button type="button" className="btn large" onClick={pauseToggle} disabled={phase !== 'running' || (paused && unplugged)}>
              {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />} {paused ? 'Carry on' : 'Pause'} <Kbd>Space</Kbd>
            </button>
            <button type="button" className="btn ghost large" onClick={stop} disabled={phase === 'judging'}>
              <Square aria-hidden="true" /> Stop
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn primary large" onClick={() => start()}>
              <Play aria-hidden="true" /> Start <Kbd>Enter</Kbd>
            </button>
            <TempoStepper value={tempo} onChange={setTempo} />
            {both && (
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
            )}
            <button type="button" className="btn ghost" aria-pressed={settings.practice.metronome} onClick={() => updateSettings({ practice: { metronome: !settings.practice.metronome } })}>
              <Timer aria-hidden="true" /> Metronome {settings.practice.metronome ? 'on' : 'off'}
            </button>
            <button
              type="button"
              className="btn ghost"
              aria-pressed={sheet}
              onClick={() => {
                setSheet(!sheet);
                try {
                  localStorage.setItem(VIEW, sheet ? 'falling' : 'sheet');
                } catch {
                  /* a private window: until the page closes */
                }
              }}
            >
              <Music aria-hidden="true" /> Sheet music
            </button>
            <span className="grow" />
            <button type="button" className="btn ghost large" onClick={onNext}>
              {drill && !drill.session ? 'Back to the lesson' : 'Skip'} <SkipForward aria-hidden="true" />
            </button>
          </>
        )}
      </Portal>
    </>
  );
}

export function TempoStepper({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const step = (d: number) => onChange(Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round((value + d) / 5) * 5)));
  return (
    <div className="tempo" role="group" aria-label="Tempo">
      <button type="button" className="btn ghost icon" onClick={() => step(-5)} disabled={value <= TEMPO_MIN} aria-label="Slower">
        <Minus />
      </button>
      <span className="tabular" style={{ minWidth: 44, textAlign: 'center' }} aria-live="polite">
        {value}%
      </span>
      <button type="button" className="btn ghost icon" onClick={() => step(5)} disabled={value >= TEMPO_MAX} aria-label="Faster">
        <Plus />
      </button>
    </div>
  );
}

/** The bar that went worst, and the hand that lost it. */
export function hardestBar(r: Pick<TakeResult, 'summary'>): { bar: number; hands: Hands; accuracy: number } | null {
  const worst = r.summary.bars.filter((b) => b.bar > 0 && b.expected > 0 && b.accuracy < 0.9).sort((a, b) => a.accuracy - b.accuracy || a.bar - b.bar)[0];
  if (!worst) return null;
  const lost = (h: 'L' | 'R') => (worst.miss_hands[h] ?? 0) + (worst.wrong_hands[h] ?? 0);
  const [L, R] = [lost('L'), lost('R')];
  return { bar: worst.bar, accuracy: worst.accuracy, hands: L > 2 * R ? 'L' : R > 2 * L ? 'R' : 'both' };
}

function headline(r: TakeResult, passed: boolean, whole: boolean, drill: boolean, tempo: number): string {
  if (r.demo) return 'That was the simulated pianist';
  if (r.too_little) return 'Only a few notes came through';
  if (r.summary.stopped_early) return 'Stopped early';
  if (r.progress.clean) return 'A clean run';
  if (passed) return drill ? `Good at ${tempo}%` : whole ? 'Good, though not a clean run yet' : 'You can play this in time';
  return 'Not there yet';
}

function Facts({ r }: { r: TakeResult }) {
  const s = r.summary;
  const bias = Math.round(s.bias_ms ?? 0), hits = s.good + s.early + s.late;
  return (
    <p className="small muted tabular">
      {fmtPercent(s.note_accuracy)} of the notes
      {hits < 3 ? '' : Math.abs(bias) >= 15 ? `, about ${Math.abs(bias)} ms ${bias > 0 ? 'late' : 'early'}` : ', on the beat'}
      {s.wrong > 0 && `, ${plural(s.wrong, 'wrong note')}`}
      {hits >= 3 && `, ${Math.round(s.played_bpm)} bpm`}
      {r.too_little && '. Too little to count as practice, so nothing was kept'}
      {!r.demo && r.reward.xp.total > 0 && `, +${r.reward.xp.total} XP`}
      {r.reward.level_after > r.reward.level_before && <b className="accent-text"> Level {r.reward.level_after}</b>}
    </p>
  );
}

export const eventText = (e: string) =>
  e.replace(/^section is locked$/, 'Practice only, until the section before has a clean run').replace(/^s(\d+) unlocked$/, 'Section $1 is open').replace(/^climbed to (\d+)%$/, 'Next time the section runs at $1%');

function Coach({ r, pieceId, latency, whole }: { r: TakeResult; pieceId: string; latency: number; whole: boolean }) {
  const [fixed, setFixed] = useState(false);
  const offset = r.steady_offset_ms;
  if (r.demo) return <p className="small muted">Nothing it plays counts for you. Choose what you play on, at the top, and press Try again.</p>;
  const events = r.progress.events.map(eventText);
  return (
    <div className="row wrap" style={{ gap: '4px 20px', alignItems: 'baseline' }}>
      {offset != null && Math.abs(offset) >= 20 && !fixed && (
        <p className="small" style={{ flexBasis: '100%' }}>
          Your last takes were all about {Math.abs(Math.round(offset))} ms {offset > 0 ? 'late' : 'early'}, and even. That is usually the equipment, not you.{' '}
          {offset > 0 && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                updateSettings({ midi: { latency_ms: Math.min(250, Math.round(latency + offset)) } });
                setFixed(true);
                toast('Allowed for from the next take');
              }}
            >
              Allow for it
            </button>
          )}
        </p>
      )}
      {events.length > 0 && <p className="small good-text">{events.join('. ')}</p>}
      {r.feedback && !r.progress.clean && (
        <p className="small" style={{ maxWidth: '90ch' }}>
          {r.feedback.diagnosis} <span className="muted">{r.feedback.drill}</span>
        </p>
      )}
      {whole && !r.progress.clean && r.progress.gate.length > 0 && <p className="small muted">For a clean run: {r.progress.gate.join('; ')}.</p>}
      {r.take_id && (
        <a className="small muted" href={playHref(pieceId, { take: r.take_id })}>
          Watch this take <ArrowRight aria-hidden="true" className="inline-icon" />
        </a>
      )}
    </div>
  );
}

