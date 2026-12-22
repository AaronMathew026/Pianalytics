// Sight reading in time: a count-in, then a few new bars that do not wait. Each line is judged as you play it, and
// only the first go at a line counts: after that it is not sight reading any more.
import { Minus, Play, Plus, RotateCcw } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DrillResult } from '../api';
import { plural } from '../format';
import { useSettings } from '../prefs';
import { keep, Studio, Summary, useWidth, useWrong } from '../screens/Skills';
import { playClick } from '../viz/transport';
import { Keyboard, span, useKeys } from './keys';
import { keyLabel } from './theory';
import { phrase, readyFor, TIMED, TimedJudge, type Mark } from './timed';

const Sheet = lazy(() => import('../viz/Sheet'));
const LINES = 4;
const KEEP = 'pianalytics.reading-time';
const NONE: Map<number, Mark> = new Map();

function remembered(): number {
  try {
    return Math.min(TIMED.length - 1, Number(localStorage.getItem(KEEP)) || 0);
  } catch {
    return 0;
  }
}

export function ReadInTime({ mode }: { mode: ReactNode }) {
  const width = useWidth();
  const settings = useSettings()?.settings;
  const [level, setLevel] = useState(remembered);
  const [bpm, setBpm] = useState(TIMED[level].bpm);
  const [line, setLine] = useState(0);
  const [music, setMusic] = useState(() => phrase(level, bpm));
  const [phase, setPhase] = useState<'ready' | 'on' | 'over'>('ready');
  const [marks, setMarks] = useState<Map<number, Mark>>(NONE);
  const [count, setCount] = useState<number | null>(null);
  const [first, setFirst] = useState(true); // the first go at this line
  const [tally, setTally] = useState({ right: 0, onTime: 0, wrong: 0, total: 0, seconds: 0 });
  const [done, setDone] = useState<DrillResult | null | undefined>(undefined);
  const [wrong, showWrong] = useWrong();
  const zero = useRef(0); // when the first bar begins, on the page's clock
  const judge = useRef<TimedJudge | null>(null);
  const on = useRef(false);

  const keys = useKeys({
    note: (pitch, _, at) => {
      if (!on.current || !judge.current) return;
      const t = (at - zero.current - (keys.port ? (settings?.midi.latency_ms ?? 0) : 0)) / 1000;
      if (t < -music.beat * 0.4) return; // playing through the count-in
      if (judge.current.noteOn(pitch, t) === 'wrong') showWrong(pitch);
      setMarks(new Map(judge.current.marks));
    },
  });
  const position = useCallback(() => (on.current ? Math.max(0, (performance.now() - zero.current) / 1000) : 0), []);

  const fresh = (lv: number, tempo: number, at: number) => {
    on.current = false;
    setMusic(phrase(lv, tempo));
    setMarks(NONE);
    setCount(null);
    setFirst(true);
    setLine(at);
    setPhase('ready');
  };
  const begin = (lv = level, tempo = lv === level ? bpm : TIMED[lv].bpm) => {
    setLevel(lv);
    setBpm(tempo);
    try {
      localStorage.setItem(KEEP, String(lv));
    } catch {
      /* a private window: chosen again next time */
    }
    setTally({ right: 0, onTime: 0, wrong: 0, total: 0, seconds: 0 });
    setDone(undefined);
    fresh(lv, tempo, 0);
  };
  async function start() {
    await keys.sound?.resume();
    judge.current = new TimedJudge(music);
    setMarks(NONE);
    zero.current = performance.now() + 150 + music.beats * music.beat * 1000;
    on.current = true;
    setPhase('on');
  }

  // the beat, the notes that were missed, and the end
  const finish = useRef(() => {});
  finish.current = () => {
    on.current = false;
    const c = judge.current!.count(), seconds = music.score.duration + music.beats * music.beat;
    setCount(null);
    setPhase('over');
    if (!first) return;
    const now = { right: tally.right + c.right, onTime: tally.onTime + c.onTime, wrong: tally.wrong + c.wrong, total: tally.total + c.total, seconds: tally.seconds + seconds };
    setTally(now);
    setFirst(false);
  };
  useEffect(() => {
    if (phase !== 'on') return;
    const beat = music.beat, last = music.score.duration;
    let next = -music.beats;
    const iv = window.setInterval(() => {
      const t = (performance.now() - zero.current) / 1000, piano = keys.sound;
      while (next * beat < Math.min(last, t + 0.12)) {
        if (piano && next * beat > t - 0.1) playClick(piano.ctx, piano.audioTimeAt(zero.current + next * beat * 1000), next % music.beats === 0, settings?.practice.metronome_volume ?? 0.5);
        next++;
      }
      setCount(t < -0.02 ? Math.min(music.beats, Math.floor(t / beat) + music.beats + 1) : null);
      if (judge.current?.tick(t)) setMarks(new Map(judge.current.marks));
      if (t > last) finish.current();
    }, 30);
    return () => window.clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, music, keys.sound]);
  // a hidden page has no clock to play along with
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState !== 'hidden' || !on.current) return;
      on.current = false;
      setCount(null);
      setMarks(NONE);
      setPhase('ready');
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  function next() {
    if (line < LINES - 1) return fresh(level, bpm, line + 1);
    void keep('sight', tally.seconds, tally.right, tally.total, `In time, ${TIMED[level].label.toLowerCase()}`).then(setDone);
  }
  const l = TIMED[level];
  const range = useMemo(() => (width < 700 ? music.score.notes.map((n) => n.pitch) : (music.hand === 'both' ? (['L', 'R'] as const) : [music.hand]).flatMap((h) => l.span[h])), [music, width, l]);
  const [low, high] = useMemo(() => span(range, width), [range, width]);
  const c = phase === 'over' ? judge.current?.count() : undefined;
  const tempo = (d: number) => begin(level, Math.max(40, Math.min(120, bpm + d)));
  const good = tally.total ? tally.right / tally.total : 0, ready = readyFor(tally);
  return (
    <Studio
      title="Sight reading"
      sub={done === undefined ? `Line ${line + 1} of ${LINES}` : 'Finished'}
      keys={keys}
      options={
        <>
          {mode}
          <label className="field">
            <span>Level</span>
            <select className="input" value={level} onChange={(e) => begin(Number(e.target.value))} disabled={phase === 'on'}>
              {TIMED.map((x, i) => (
                <option key={i} value={i}>
                  {i + 1}. {x.label}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span>Tempo</span>
            <div className="tempo" role="group" aria-label="Tempo">
              <button type="button" className="btn ghost icon" onClick={() => tempo(-6)} disabled={phase === 'on' || bpm <= 40} aria-label="Slower">
                <Minus />
              </button>
              <span className="tabular" style={{ minWidth: 60, textAlign: 'center' }} aria-live="polite">
                {bpm} bpm
              </span>
              <button type="button" className="btn ghost icon" onClick={() => tempo(6)} disabled={phase === 'on' || bpm >= 120} aria-label="Faster">
                <Plus />
              </button>
            </div>
          </div>
        </>
      }
      piano={<Keyboard keys={keys} low={low} high={high} wrong={wrong} />}
    >
      {done !== undefined ? (
        <Summary
          title={`${tally.right} of ${tally.total} notes`}
          lines={[
            `${tally.onTime} of them on the beat${tally.wrong ? `, and ${plural(tally.wrong, 'wrong key')}` : ''}`,
            ready && level < TIMED.length - 1 ? 'Ready for the next level.' : good < 0.6 ? 'Take the tempo down, and keep going past mistakes: the beat matters more than any one note.' : tally.wrong > 0.1 * tally.total ? 'Find the first note before you start, then move by steps from it.' : 'Look one beat ahead of your hands.',
          ]}
          result={done}
          again={() => begin(ready ? Math.min(TIMED.length - 1, level + 1) : level)}
        />
      ) : (
        <>
          <div className="paper timed" style={{ height: music.score.bars.length > 2 && width < 1100 ? 408 : 214 }}>
            <Suspense fallback={<p className="small">Opening the staff</p>}>
              <Sheet score={music.score} firstBar={1} lastBar={music.score.bars.length} hands={music.hand === 'both' ? 'both' : music.hand} position={position} onSeek={() => undefined} marks={marks} note={false} />
            </Suspense>
            {count !== null && (
              <span className="count-in numeral" key={count} aria-hidden="true">
                {count}
              </span>
            )}
          </div>
          <p className="muted" role="status">
            {c
              ? `${c.right} of ${c.total} notes, ${c.onTime} on the beat${c.early > c.late + 1 ? '. You tend to run ahead' : c.late > c.early + 1 ? '. You tend to lag behind' : ''}${c.wrong ? `, ${c.wrong} wrong` : ''}`
              : phase === 'on'
                ? 'Keep going, whatever happens'
                : `${music.hand === 'both' ? 'Both hands' : music.hand === 'R' ? 'Right hand' : 'Left hand'}, ${keyLabel(music.score.key.split(' ')[0], 'major')}, ${music.beats} beats in a bar. Look it over first.`}
          </p>
          <div className="row wrap" style={{ justifyContent: 'center', minHeight: 'var(--row)' }}>
            {phase === 'ready' && (
              <button type="button" className="btn primary large" onClick={() => void start()} autoFocus>
                <Play aria-hidden="true" /> Start, after {music.beats} beats
              </button>
            )}
            {phase === 'over' && (
              <>
                <button type="button" className="btn" onClick={() => void start()}>
                  <RotateCcw aria-hidden="true" /> Same line again
                </button>
                <button type="button" className="btn primary" onClick={next} autoFocus>
                  {line < LINES - 1 ? 'Next line' : 'See the result'}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </Studio>
  );
}
