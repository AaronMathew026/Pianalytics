// Note by note: the music waits at each note or chord until the right keys are played.
import { Ear, RotateCcw, SkipForward } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { noteName, plural } from '../format';
import { TOUCH } from '../platform';
import { Kbd } from '../ui';
import { PlayBar } from '../viz/PlayBar';
import { isTyping, KEY_LETTER, octaveFor } from './input';
import { handRange, midiText, passageView, Portal, useListen, useStepKeys, type Ctx, type StepResult } from './parts';
import { StepHead } from './StepHead';
import { handsWord, type Step } from './steps';
import { WaitSession } from './wait';

const LEAD_IN = 1.0;
const TOGETHER_MS = 250; // on a real piano, a chord's keys go down within this, or are all held

export function NotesStep({ ctx, step, onFinished, onNext }: { ctx: Ctx; step: Step; onFinished: (r: StepResult) => void; onNext: () => void }) {
  const { transport, score, section, keys } = ctx;
  const view = useMemo(
    () => passageView(score, section, step.firstBar, step.lastBar, step.tempo, step.hands, LEAD_IN),
    [score, section, step.firstBar, step.lastBar, step.tempo, step.hands],
  );
  const session = useMemo(() => new WaitSession(view.notes, ctx.source === 'midi' ? TOGETHER_MS : null), [view, ctx.source]);
  const [apart, setApart] = useState(false);
  const [, setTick] = useState(0);
  const rerender = () => setTick((n) => n + 1);
  const [finished, setFinished] = useState(false);
  const glide = useRef<{ from: number; to: number; t0: number; dur: number } | null>(null);
  const typed = ctx.source === 'virtual' && !TOUCH && ctx.settings.stage.key_letters;

  const showCurrent = useCallback(() => {
    const stage = transport.stage;
    stage.targets.clear();
    const g = session.current;
    if (!g || session.done) return;
    const left = session.remaining();
    for (const n of g.notes) if (left.includes(n.pitch)) stage.targets.set(n.pitch, n.hand);
    // follow the hand: the computer keyboard's octave, and on a phone the keys that are shown
    const octave = octaveFor(left, [...g.pitches], keys.octave);
    if (octave !== keys.octave) keys.setOctave(octave);
    stage.setRange(handRange([...g.pitches], view.range, stage.canvas.clientWidth, stage.keyRange));
  }, [transport, session, keys, view]);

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
    transport.setClicks([], 0);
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
    keys.fitTo([...(session.current?.pitches ?? [])]);
    showCurrent();
    rerender();
    return () => {
      stage.noteNames = false;
      stage.targets.clear();
      stage.pressed.clear();
      glide.current = null;
    };
  }, [transport, view, session, glideTo, showCurrent, keys]);

  // the letter to press, written on each lit key
  useEffect(() => {
    transport.stage.keyText = typed ? (p) => KEY_LETTER[p - keys.octave] : null;
    return () => void (transport.stage.keyText = null);
  }, [transport, keys, typed]);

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

  const lastTime = () => session.groups[session.groups.length - 1]?.time ?? 0;
  const finish = () => {
    setFinished(true);
    transport.stage.targets.clear();
    const ft = session.firstTry();
    if (session.complete && ctx.source !== 'simulator') onFinished({ kind: 'notes', wrong: session.wrong, clean: ft.clean, total: ft.total });
    ctx.say(session.complete ? `Done. ${ft.clean} of ${ft.total} notes right first time.` : `The end. You played ${ft.total} of ${session.notesTotal} notes.`);
    glideTo(Math.min(view.duration, lastTime() + 0.6)); // let the last notes fall through the line
  };

  const l = useListen(transport, () => {
    transport.setAudioNotes([]);
    transport.duration = view.duration;
    transport.clock.seek(finished ? view.duration : (session.current?.time ?? 0));
    showCurrent();
  });

  const strike = (pitch: number) => {
    const g = session.current;
    const hand = g?.notes.find((n) => n.pitch === pitch)?.hand;
    const v = session.noteOn(pitch, performance.now());
    setApart(v.kind === 'apart');
    if (v.kind === 'hit') {
      transport.stage.pressed.set(pitch, { verdict: 'good', hand: hand ?? 'R' });
      transport.stage.burst(pitch, hand ?? 'R');
      if (v.advanced) {
        if (session.done) finish();
        else glideTo(session.current!.time);
      }
      showCurrent();
    } else {
      transport.stage.pressed.set(pitch, { verdict: v.kind === 'wrong' ? 'wrong' : 'pending', hand: hand ?? 'R' });
      if (v.kind === 'apart') showCurrent();
    }
    rerender();
  };

  // what the learner plays
  useEffect(() => {
    ctx.setSink((kind, pitch, velocity) => {
      if (ctx.source !== 'midi' || ctx.settings.audio.play_input) ctx.sound(kind, pitch, velocity);
      if (kind === 'off') {
        transport.stage.pressed.delete(pitch);
        session.noteOff(pitch);
      } else if (l.listening || finished) transport.stage.pressed.set(pitch, { verdict: 'pending', hand: 'R' });
      else strike(pitch);
    });
    return () => ctx.setSink(null);
  });

  // the simulated pianist plays each chord for you, a beat apart
  const autoplay = useRef<() => void>(() => {});
  autoplay.current = () => {
    if (finished || l.listening || document.visibilityState === 'hidden') return;
    for (const p of session.remaining()) {
      ctx.sound('on', p, 80);
      window.setTimeout(() => (ctx.sound('off', p, 0), transport.stage.pressed.delete(p)), 300);
      transport.stage.pressed.set(p, { verdict: 'good', hand: session.current?.notes.find((n) => n.pitch === p)?.hand ?? 'R' });
    }
    session.shown();
    if (session.done) finish();
    else glideTo(session.current!.time);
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
    glide.current = null;
    transport.clock.seek(Math.max(0, (session.current?.time ?? 0) - 0.8));
    glideTo(session.current?.time ?? 0);
    showCurrent();
    rerender();
  }
  function hear() {
    session.remaining().forEach((p, k) => {
      window.setTimeout(() => ctx.sound('on', p, 70), k * 60);
      window.setTimeout(() => ctx.sound('off', p, 0), 700);
    });
  }
  /** Practise from here: the chord at `t` is the next to play. */
  function goTo(t: number) {
    glide.current = null;
    session.jumpTo(Math.min(t, lastTime())); // the last chord is always still to play
    setFinished(false);
    transport.stage.pressed.clear();
    if (l.listening) l.stop();
    transport.clock.seek(session.current?.time ?? 0);
    showCurrent();
    rerender();
  }
  function listenToggle() {
    if (l.listening) return goTo(transport.clock.now());
    glide.current = null;
    transport.stage.targets.clear();
    void l.start(view, transport.clock.now());
  }

  const primaryNext = finished && session.complete;
  useStepKeys(finished ? (primaryNext ? onNext : again) : null, finished ? again : listenToggle);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'ArrowUp' && !e.repeat && !finished && !isTyping(e.target) && (e.preventDefault(), hear());
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const ft = session.firstTry();
  const left = session.remaining().sort((a, b) => a - b);
  const midiOff = ctx.source === 'midi' && ctx.midi.state !== 'connected';
  return (
    <>
      <Portal el={ctx.slots.bar}>
        <PlayBar transport={transport} playing={l.listening} onToggle={listenToggle} onSeek={(t) => (l.listening ? transport.seek(t) : goTo(t))} playLabel="Listen" pauseLabel="Practise from here" keys />
      </Portal>
      <Portal el={ctx.slots.head}>
        <StepHead step={step} title={step.whole ? 'Join it up, note by note' : step.hands === 'both' ? 'Learn the notes' : `Learn the ${handsWord(step.hands)}`}>
          Play the lit keys. The music waits until you find each one.
        </StepHead>
      </Portal>
      <Portal el={ctx.slots.status}>
        {l.listening ? (
          <span>Listening. Press Space to practise from here.</span>
        ) : midiOff && !finished ? (
          <span className="bad-text">{midiText(ctx.midi) || 'Looking for your piano'}</span>
        ) : finished ? (
          <span className="good-text">The end of the passage</span>
        ) : (
          <span>
            Next: <b>{left.map(noteName).join(' + ')}</b>
            <span className="tabular">
              {' '}
              ({session.notesDone + 1} of {session.notesTotal})
            </span>
            {apart ? (
              <span className="bad-text"> Right notes. Now press them together.</span>
            ) : session.stuck >= 3 ? (
              <span> Not that one: look for the {left.length > 1 ? 'lit keys' : 'lit key'}.</span>
            ) : (
              session.wrong > 0 && <span className="bad-text"> {plural(session.wrong, 'wrong key')}</span>
            )}
          </span>
        )}
      </Portal>
      <Portal el={ctx.slots.bottom}>
        {finished ? (
          <div className="result">
            <div className="result-line">
              <div className="grow">
                <b className="head">
                  {ctx.source === 'simulator' ? 'That is how it goes' : !session.complete ? `You played ${ft.total} of ${session.notesTotal} notes` : ft.clean === ft.total ? 'Every note right first time' : 'You played it through'}
                </b>
                <p className="muted small">
                  {ctx.source === 'simulator'
                    ? 'The simulated pianist played this. Choose what you play on, at the top, to do it yourself.'
                    : !session.complete
                      ? 'Play it from the start to finish this step.'
                      : `${ft.clean} of ${ft.total} notes right first time.${ft.clean / Math.max(1, ft.total) < 0.8 ? ' Once more will help it stick.' : ''}`}
                </p>
              </div>
              <button type="button" className={`btn large${primaryNext ? '' : ' primary'}`} onClick={again}>
                <RotateCcw aria-hidden="true" /> {session.complete ? 'Again' : 'From the start'} <Kbd>{primaryNext ? 'Space' : 'Enter'}</Kbd>
              </button>
              <button type="button" className={`btn large${primaryNext ? ' primary' : ' ghost'}`} onClick={onNext}>
                {primaryNext ? 'Continue' : 'Skip'} {primaryNext && <Kbd>Enter</Kbd>}
              </button>
            </div>
          </div>
        ) : (
          <>
            <button type="button" className="btn large" onClick={hear} disabled={!left.length || l.listening} title="Hear the notes to play now (↑)">
              <Ear aria-hidden="true" /> Hear it
            </button>
            <button type="button" className="btn ghost large" onClick={again}>
              <RotateCcw aria-hidden="true" /> From the start
            </button>
            <span className="grow" />
            {typed && <span className="small muted wide-only">The letters are on your computer keyboard. Z and X move an octave.</span>}
            <button type="button" className="btn ghost large" onClick={onNext}>
              Skip <SkipForward aria-hidden="true" />
            </button>
          </>
        )}
      </Portal>
    </>
  );
}
