// Practice away from a piece: free play, sight reading, ear training, and scales, chords and arpeggios.
import { Circle, Ear, Eye, Music4, Piano as PianoIcon, Play, Square, X, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type DrillKind, type DrillResult } from '../api';
import { fmtDuration, fmtPercent, fmtRelativeDay, noteName, plural } from '../format';
import { syncNow } from '../cloud';
import { useStudioFocus } from '../learn/parts';
import { TOUCH } from '../platform';
import { leaveTo, navigate, pieceHref, type SkillTool } from '../router';
import { endSession, nextInSession, useSession } from '../session';
import { Keyboard, span, useKeys, type Keys } from '../skills/keys';
import { chordName, EAR, evenness, exercise, keyLabel, MAJOR_KEYS, MINOR_KEYS, PATTERNS, pc, question, READING, reading, spelled, type EarKind, type Hand, type Pattern, type Question } from '../skills/theory';
import { attempt, Modal, PageHead, Segmented, Switch, toast, useLoad } from '../ui';

const Staff = lazy(() => import('../skills/Staff'));
const TOOLS: { id: SkillTool; label: string; icon: LucideIcon; about: string }[] = [
  { id: 'free', label: 'Free play', icon: PianoIcon, about: 'Play anything. See the names of your chords and keep what you like as a piece.' },
  { id: 'sight', label: 'Sight reading', icon: Eye, about: 'Short lines on the staff, new every time. Read them and play them.' },
  { id: 'ear', label: 'Ear training', icon: Ear, about: 'Tell intervals and chords apart by ear, or play a tune back.' },
  { id: 'scales', label: 'Scales and chords', icon: Music4, about: 'Scales, arpeggios and inversions in every key, with fingering.' },
];

export function SkillsScreen({ tool }: { tool?: SkillTool }) {
  if (tool === 'free') return <FreePlay />;
  if (tool === 'sight') return <SightReading />;
  if (tool === 'ear') return <EarTraining />;
  if (tool === 'scales') return <Scales />;
  return <Overview />;
}

function Overview() {
  const { data } = useLoad(api.overall);
  return (
    <div className="page">
      <PageHead title="Exercises">Reading, listening and technique, a few minutes at a time.</PageHead>
      <div className="tools">
        {TOOLS.map((t) => {
          const s = data?.skills[t.id];
          return (
            <a key={t.id} className="tool" href={`#/skills/${t.id}`}>
              <t.icon aria-hidden="true" />
              <h2>{t.label}</h2>
              <p className="muted">{t.about}</p>
              <span className="small faint">
                {!data ? ' ' : !s?.sessions ? 'Not tried yet' : `${s.total ? `${fmtPercent(s.correct / s.total)} right so far` : plural(Math.max(1, Math.round(s.seconds / 60)), 'minute')}, last ${fmtRelativeDay(s.last)}`}
              </span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

// -- the shell every exercise shares --------------------------------------------------------------------------------
function Studio({ title, sub, keys, options, children, piano }: { title: string; sub: ReactNode; keys: Keys; options?: ReactNode; children: ReactNode; piano: ReactNode }) {
  const session = useSession();
  useStudioFocus();
  const exit = () => (endSession(), leaveTo('#/skills'));
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('dialog[open]') && exit();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);
  const s = keys.status;
  return (
    <div className="studio">
      <header className="studio-top">
        <button type="button" className="btn ghost icon" onClick={exit} title="Close (Esc)" aria-label="Close">
          <X />
        </button>
        <div className="studio-title">
          <h1 className="lesson-name">{title}</h1>
          <small>{sub}</small>
        </div>
        <span className="small muted row status-audio">
          {s?.state === 'error' ? (
            <>
              No sound: {s.error}
              <button type="button" className="btn ghost small" onClick={() => void keys.sound?.load()}>
                Try again
              </button>
            </>
          ) : s?.state === 'loading' ? (
            `Loading the piano sound, ${Math.round((100 * s.loaded) / Math.max(1, s.total))}%`
          ) : keys.port ? (
            <>
              <span className="dot live" /> {keys.port}
            </>
          ) : null}
        </span>
        {session && (
          <button type="button" className="btn" onClick={nextInSession}>
            Next in the session
          </button>
        )}
      </header>
      {options && <div className="player-tools">{options}</div>}
      <div className="drill">{children}</div>
      {piano}
    </div>
  );
}

/** Keeps the finished exercise: experience, the day's goal, the streak. */
async function keep(kind: DrillKind, seconds: number, correct = 0, total = 0, label = ''): Promise<DrillResult | null> {
  let r: DrillResult | null = null;
  await attempt(async () => (r = await api.drill({ kind, seconds: Math.max(1, Math.round(seconds)), correct, total, label })), 'Not saved');
  void syncNow();
  return r;
}

function Summary({ title, lines, result, again }: { title: string; lines: ReactNode[]; result: DrillResult | null; again: () => void }) {
  const again_ = useRef<HTMLButtonElement>(null);
  useEffect(() => again_.current?.focus(), []);
  return (
    <div className="result pop-in stack" role="status" style={{ justifyItems: 'center' }}>
      <h2 className="prompt">{title}</h2>
      {lines.map((l, i) => (
        <p key={i} className="muted">
          {l}
        </p>
      ))}
      {result && (
        <p className="small faint">
          +{result.xp.total} XP{result.level_after > result.level_before && `. You reached level ${result.level_after}`}
        </p>
      )}
      <button ref={again_} type="button" className="btn primary large" onClick={again}>
        Another round
      </button>
    </div>
  );
}

function useWidth() {
  const [w, set] = useState(window.innerWidth);
  useEffect(() => {
    const f = () => set(window.innerWidth);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return w;
}
/** A wrong key lights up red for a moment. */
function useWrong(): [number | null, (p: number) => void] {
  const [wrong, set] = useState<number | null>(null);
  const t = useRef(0);
  return [
    wrong,
    useCallback((p: number) => {
      set(p);
      window.clearTimeout(t.current);
      t.current = window.setTimeout(() => set(null), 350);
    }, []),
  ];
}

// -- free play --------------------------------------------------------------------------------------------------------
interface Taken {
  pitch: number;
  start: number;
  end: number;
  velocity: number;
}
function FreePlay() {
  const width = useWidth();
  const [shift, setShift] = useState(0);
  const [recording, setRecording] = useState<number | null>(null);
  const [taken, setTaken] = useState<Taken[]>([]);
  const [saving, setSaving] = useState(false);
  const [clock, setClock] = useState(0);
  const open = useRef(new Map<number, Taken>());
  const rec = useRef<{ from: number; notes: Taken[] } | null>(null);
  const played = useRef({ seconds: 0, last: 0 });
  const [last, setLast] = useState<string | null>(null);

  const keys = useKeys({
    note: (pitch, velocity, at) => {
      const p = played.current;
      p.seconds += Math.min(5, (at - p.last) / 1000 || 0); // pauses do not count as practice
      p.last = at;
      if (rec.current) {
        const n = { pitch, velocity: Math.max(1, velocity), start: (at - rec.current.from) / 1000, end: 0 };
        open.current.set(pitch, n);
        rec.current.notes.push(n);
      }
    },
    off: (pitch, at) => {
      const n = open.current.get(pitch);
      if (n && rec.current) n.end = Math.max(n.start + 0.05, (at - rec.current.from) / 1000);
      open.current.delete(pitch);
    },
  });
  const base = useMemo(() => span([], width), [width]);
  const room = [Math.max(24, Math.min(96 - (base[1] - base[0]), base[0] + shift)), 0];
  room[1] = room[0] + base[1] - base[0];
  const held = [...keys.held].sort((a, b) => a - b);
  const chord = chordName(held);
  useEffect(() => {
    if (chord && held.length > 2) setLast(chord);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chord]);
  useEffect(() => {
    if (recording === null) return;
    const t = window.setInterval(() => setClock((performance.now() - recording) / 1000), 250);
    return () => window.clearInterval(t);
  }, [recording]);
  // kept when leaving: what was really played, from half a minute up
  useEffect(() => () => void (played.current.seconds >= 30 && keep('free', played.current.seconds)), []);

  function toggle() {
    if (recording === null) {
      const from = performance.now();
      rec.current = { from, notes: [] };
      open.current.clear();
      setClock(0);
      return setRecording(from);
    }
    const now = (performance.now() - recording) / 1000;
    const notes = rec.current!.notes.map((n) => (n.end ? n : { ...n, end: Math.max(now, n.start + 0.05) }));
    rec.current = null;
    setRecording(null);
    if (notes.length) setTaken(notes);
    else toast('Nothing was played, so there is nothing to keep');
  }
  return (
    <Studio
      title="Free play"
      sub={keys.port ? 'Play anything' : TOUCH ? 'Plug in a piano, or play the keys below' : 'Play the keys below, or the letters A to ; on your keyboard'}
      keys={keys}
      piano={<Keyboard keys={keys} low={room[0]} high={room[1]} onShift={(by) => setShift((s) => s + by)} />}
    >
      <div className="prompt" aria-live="polite" style={{ minHeight: '1.2em' }}>
        {chord ?? (held.length ? held.map((p) => spelled(p)).join(' ') : <span className="faint">{last ?? 'Play a chord'}</span>)}
      </div>
      <p className="muted" style={{ minHeight: '1.5em' }}>
        {held.length ? held.map(noteName).join(', ') : last ? 'Your last chord' : 'Its name shows here'}
        {keys.pedal && ', pedal down'}
      </p>
      <button type="button" className={`btn large${recording !== null ? ' primary' : ''}`} onClick={toggle}>
        {recording !== null ? <Square aria-hidden="true" /> : <Circle aria-hidden="true" />}
        {recording !== null ? `Stop recording, ${fmtDuration(clock)}` : 'Record'}
      </button>
      <SaveRecording notes={taken} open={taken.length > 0} busy={saving} setBusy={setSaving} onClose={() => setTaken([])} play={(on) => (on ? void replay(keys, taken) : keys.stopDemo())} />
    </Studio>
  );
}
async function replay(keys: Keys, notes: Taken[]) {
  const s = keys.sound;
  if (!s) return;
  keys.stopDemo();
  await s.resume();
  const t0 = s.ctx.currentTime + 0.05 - Math.min(...notes.map((n) => n.start));
  s.send(notes.flatMap((n) => [{ type: 'on', note: n.pitch, velocity: n.velocity, when: t0 + n.start }, { type: 'off', note: n.pitch, when: t0 + n.end }]));
}
function SaveRecording({ notes, open, busy, setBusy, onClose, play }: { notes: Taken[]; open: boolean; busy: boolean; setBusy: (b: boolean) => void; onClose: () => void; play: (on: boolean) => void }) {
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setTitle(`Recording, ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`);
    setError(null);
  }, [open]);
  const close = () => (play(false), onClose());
  return (
    <Modal open={open} onClose={close} title="Keep this recording">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const r = await api.saveRecording(title.trim() || 'Recording', notes);
            close();
            navigate(pieceHref(r.piece.id));
          } catch (x) {
            setError(x instanceof Error ? x.message : 'could not be saved');
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="muted">
          {plural(notes.length, 'note')} in {fmtDuration(Math.max(0, ...notes.map((n) => n.end)))}. It becomes a piece in your library, to replay or to learn.
        </p>
        <label className="field">
          <span>Title</span>
          <input className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {error && (
          <p className="bad-text" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={() => play(true)}>
            <Play aria-hidden="true" /> Listen
          </button>
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={close}>
            Discard
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Saving' : 'Save to library'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// -- sight reading ----------------------------------------------------------------------------------------------------
const LINES = 4, LENGTH = 8;
const remember = (k: string, v?: number): number => {
  try {
    if (v !== undefined) localStorage.setItem(`pianalytics.${k}`, String(v));
    return Number(localStorage.getItem(`pianalytics.${k}`)) || 0;
  } catch {
    return v ?? 0;
  }
};
function SightReading() {
  const width = useWidth();
  const [level, setLevel] = useState(() => Math.min(READING.length - 1, remember('reading')));
  const [line, setLine] = useState(0);
  const [music, setMusic] = useState(() => reading(level, LENGTH));
  const [at, setAt] = useState(0);
  const [bad, setBad] = useState<Set<number>>(new Set());
  const [tally, setTally] = useState({ right: 0, seconds: 0 });
  const [done, setDone] = useState<DrillResult | null | undefined>(undefined);
  const started = useRef(0);
  const [wrong, showWrong] = useWrong();

  const begin = (lv = level) => {
    setLevel(remember('reading', lv));
    setLine(0);
    setTally({ right: 0, seconds: 0 });
    setMusic(reading(lv, LENGTH));
    setAt(0);
    setBad(new Set());
    setDone(undefined);
    started.current = 0;
  };
  const keys = useKeys({
    note: (pitch, _, t) => {
      if (done !== undefined || at >= LENGTH) return;
      if (!started.current) started.current = t;
      if (pitch !== music.notes[at]) {
        showWrong(pitch);
        return setBad((b) => new Set(b).add(at));
      }
      if (at < LENGTH - 1) return setAt(at + 1);
      const right = tally.right + LENGTH - bad.size, seconds = tally.seconds + (t - started.current) / 1000;
      setTally({ right, seconds });
      setAt(LENGTH);
      started.current = 0;
      if (line < LINES - 1)
        window.setTimeout(() => {
          setLine(line + 1);
          setMusic(reading(level, LENGTH));
          setAt(0);
          setBad(new Set());
        }, 450);
      else void keep('sight', seconds, right, LINES * LENGTH, READING[level].label).then((r) => setDone(r));
    },
  });
  const [low, high] = useMemo(() => span(READING[level].clefs.flatMap((h) => READING[level].span[h]), width), [level, width]);
  const [phoneLow, phoneHigh] = width < 700 ? span(music.notes, width) : [low, high];
  const total = LINES * LENGTH;
  const rate = tally.right / total;
  return (
    <Studio
      title="Sight reading"
      sub={done === undefined ? `Line ${line + 1} of ${LINES}` : 'Finished'}
      keys={keys}
      options={
        <label className="field">
          <span>Level</span>
          <select className="input" value={level} onChange={(e) => begin(Number(e.target.value))}>
            {READING.map((l, i) => (
              <option key={i} value={i}>
                {i + 1}. {l.label}
              </option>
            ))}
          </select>
        </label>
      }
      piano={<Keyboard keys={keys} low={phoneLow} high={phoneHigh} wrong={wrong} hint={done === undefined && level < 2 && line === 0 && at === 0 ? new Set([music.notes[0]]) : undefined} />}
    >
      {done !== undefined ? (
        <Summary
          title={`${tally.right} of ${total} at the first try`}
          lines={[
            `${Math.round((total / Math.max(1, tally.seconds)) * 60)} notes a minute`,
            rate >= 0.9 && level < READING.length - 1 ? 'That level is comfortable. Try the next one.' : rate < 0.6 ? 'Look a note ahead, and take all the time you need.' : 'Keep your eyes on the page and feel for the keys.',
          ]}
          result={done}
          again={() => begin(rate >= 0.9 ? Math.min(READING.length - 1, level + 1) : level)}
        />
      ) : (
        <>
          <div className="paper line">
            <Suspense fallback={<p className="small">Opening the staff</p>}>
              <Staff notes={music.notes} hand={music.hand} keyName={music.key} at={at} wrong={bad} />
            </Suspense>
          </div>
          <p className="muted">
            {music.hand === 'R' ? 'Right' : 'Left'} hand, {keyLabel(music.key, 'major')}
          </p>
        </>
      )}
    </Studio>
  );
}

// -- ear training -------------------------------------------------------------------------------------------------------
const QUESTIONS = 10;
function EarTraining() {
  const width = useWidth();
  const [kind, setKind] = useState<EarKind>('intervals');
  const [level, setLevel] = useState(() => Math.min(2, remember('ear')));
  const [n, setN] = useState(0);
  const [q, setQ] = useState<Question | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [heard, setHeard] = useState<number[]>([]);
  const [missed, setMissed] = useState(false);
  const [right, setRight] = useState(0);
  const [done, setDone] = useState<DrillResult | null | undefined>(undefined);
  const from = useRef(performance.now());
  const busy = useRef(0);
  const [wrong, showWrong] = useWrong();

  const play = (x: Question) => {
    const end = performance.now() + 900 * x.play.length;
    busy.current = end;
    void keys.demo(x.play, kind === 'echo' ? 480 : 750, kind === 'chords' ? 1800 : undefined);
  };
  function ask(k = kind, lv = level, first = false) {
    const next = question(k, lv, Math.random, q ?? undefined);
    setQ(next);
    setSaid(null);
    setHeard([]);
    setMissed(false);
    if (first) {
      setN(0);
      setRight(0);
      setDone(undefined);
      from.current = performance.now();
    }
    play(next);
  }
  function finish(ok: boolean) {
    const score = right + Number(ok);
    setRight(score);
    if (n < QUESTIONS - 1) return;
    void keep('ear', (performance.now() - from.current) / 1000, score, QUESTIONS, EAR[kind].label).then(setDone);
  }
  const keys = useKeys({
    note: (pitch) => {
      if (kind !== 'echo' || !q?.tune || said) return;
      const want = q.tune[heard.length];
      if (pc(pitch) !== pc(want)) {
        showWrong(pitch);
        return setMissed(true);
      }
      const now = [...heard, pitch];
      setHeard(now);
      if (now.length === q.tune.length) {
        setSaid(missed ? 'later' : q.answer);
        finish(!missed);
      }
    },
  });
  function answer(a: string) {
    if (!q || said) return;
    setSaid(a);
    finish(a === q.answer);
  }
  const next = () => {
    setN(n + 1);
    ask();
  };
  const change = (k: EarKind, lv: number) => {
    setKind(k);
    setLevel(remember('ear', lv));
    keys.stopDemo();
    setQ(null);
    setSaid(null);
    setN(0);
    setRight(0);
    setDone(undefined);
  };
  const [low, high] = useMemo(() => span(q?.tune ?? q?.play.flat() ?? [], width), [q, width]);
  const show = said && q ? new Set(q.tune ? [] : q.play.flat()) : undefined;
  return (
    <Studio
      title="Ear training"
      sub={!q ? EAR[kind].label : done !== undefined ? 'Finished' : `Question ${n + 1} of ${QUESTIONS}`}
      keys={keys}
      options={
        <>
          <div className="field">
            <span>Listen for</span>
            <Segmented<EarKind> label="Listen for" value={kind} onChange={(k) => change(k, level)} options={(Object.keys(EAR) as EarKind[]).map((k) => ({ value: k, label: EAR[k].label }))} />
          </div>
          <div className="field">
            <span>Level</span>
            <Segmented
              label="Level"
              value={String(level)}
              onChange={(v) => change(kind, Number(v))}
              options={[
                { value: '0', label: 'Easy' },
                { value: '1', label: 'Medium' },
                { value: '2', label: 'Hard' },
              ]}
            />
          </div>
        </>
      }
      piano={<Keyboard keys={keys} low={low} high={high} wrong={wrong} hint={show} />}
    >
      {done !== undefined ? (
        <Summary
          title={`${right} of ${QUESTIONS}`}
          lines={[right >= 9 && level < 2 ? 'Ready for the next level.' : right < 6 ? 'Sing the notes back before you answer: it helps you hear them.' : 'A few minutes a day is what trains the ear.']}
          result={done}
          again={() => ask(kind, level, true)}
        />
      ) : !q ? (
        <>
          <p>{EAR[kind].about}</p>
          <button type="button" className="btn primary large" onClick={() => ask(kind, level, true)} disabled={!keys.sound}>
            <Play aria-hidden="true" /> Start
          </button>
        </>
      ) : (
        <>
          <p className="prompt" role="status" style={{ minHeight: '1.2em' }}>
            {said ? (kind === 'echo' ? (missed ? 'Got there' : 'That is it') : said === q.answer ? said : `It was: ${q.answer.toLowerCase()}`) : kind === 'echo' ? `${heard.length} of ${q.tune!.length}` : 'What was that?'}
          </p>
          {kind !== 'echo' && (
            <div className="answers">
              {q.choices.map((c) => (
                <button key={c} type="button" className={`btn${said && c === q.answer ? ' right' : said === c ? ' wrong' : ''}`} onClick={() => answer(c)} disabled={!!said && c !== q.answer && said !== c}>
                  {c}
                </button>
              ))}
            </div>
          )}
          <div className="row">
            <button type="button" className="btn" onClick={() => play(q)}>
              <Play aria-hidden="true" /> Hear it again
            </button>
            {kind === 'echo' && !said && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setMissed(true);
                  void keys.demo([[q.tune![heard.length]]]);
                }}
              >
                Give me the next note
              </button>
            )}
            {said && n < QUESTIONS - 1 && (
              <button type="button" className="btn primary" onClick={next} autoFocus>
                Next
              </button>
            )}
          </div>
        </>
      )}
    </Studio>
  );
}

// -- scales, arpeggios and chords -----------------------------------------------------------------------------------------
function Scales() {
  const width = useWidth();
  const [pattern, setPattern] = useState<Pattern>('major');
  const [key, setKey] = useState('C');
  const [hand, setHand] = useState<Hand>('R');
  const [octaves, setOctaves] = useState(1);
  const [help, setHelp] = useState(true);
  const stops = useMemo(() => exercise(key, pattern, octaves, hand), [key, pattern, octaves, hand]);
  const [at, setAt] = useState(0);
  const [done, setDone] = useState<DrillResult | null | undefined>(undefined);
  const [wrong, showWrong] = useWrong();
  const run = useRef({ hit: new Set<number>(), bad: new Set<number>(), times: [] as number[], from: 0 });
  const [report, setReport] = useState({ right: 0, even: null as ReturnType<typeof evenness> });
  const reset = () => {
    run.current = { hit: new Set(), bad: new Set(), times: [], from: 0 };
    setAt(0);
    setDone(undefined);
  };
  useEffect(reset, [stops]);

  const keys = useKeys({
    note: (pitch, _, t) => {
      const r = run.current, i = r.times.length;
      if (done !== undefined || i >= stops.length) return;
      r.from ||= t;
      const want = stops[i].notes.map((n) => n.pitch);
      if (!want.includes(pitch)) {
        // the last chord's key again, a moment late, is not a mistake
        if (i > 0 && t - r.times[i - 1] < 120 && stops[i - 1].notes.some((n) => n.pitch === pitch)) return;
        r.bad.add(i);
        return showWrong(pitch);
      }
      r.hit.add(pitch);
      if (r.hit.size < want.length) return;
      r.hit.clear();
      r.times.push(t);
      setAt(i + 1);
      if (i + 1 < stops.length) return;
      const right = stops.length - r.bad.size;
      setReport({ right, even: evenness(r.times) });
      void keep('scales', (t - r.from) / 1000, right, stops.length, `${keyLabel(key, pattern)}, ${PATTERNS[pattern].label.toLowerCase()}`).then(setDone);
    },
  });
  const minor = PATTERNS[pattern].minor;
  const [low, high] = useMemo(() => span(stops.flatMap((s) => s.notes.map((n) => n.pitch)), width), [stops, width]);
  const stop = stops[at];
  const fingers = new Map(stop?.notes.flatMap((n) => (n.finger ? [[n.pitch, n.finger] as const] : [])));
  const choose = (p: Pattern) => {
    const names: readonly string[] = PATTERNS[p].minor ? MINOR_KEYS : MAJOR_KEYS;
    if (!names.includes(key)) setKey(names.find((k) => k[0] === key[0]) ?? names[0]);
    setPattern(p);
  };
  return (
    <Studio
      title="Scales and chords"
      sub={`${keyLabel(key, pattern)}, ${PATTERNS[pattern].label.toLowerCase()}`}
      keys={keys}
      options={
        <>
          <label className="field">
            <span>Practise</span>
            <select className="input" value={pattern} onChange={(e) => choose(e.target.value as Pattern)}>
              {(Object.keys(PATTERNS) as Pattern[]).map((p) => (
                <option key={p} value={p}>
                  {PATTERNS[p].label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Key</span>
            <select className="input" value={key} onChange={(e) => setKey(e.target.value)}>
              {(minor ? MINOR_KEYS : MAJOR_KEYS).map((k) => (
                <option key={k} value={k}>
                  {keyLabel(k, pattern)}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span>Hands</span>
            <Segmented<Hand>
              label="Hands"
              value={hand}
              onChange={setHand}
              options={[
                { value: 'L', label: 'Left' },
                { value: 'both', label: 'Both' },
                { value: 'R', label: 'Right' },
              ]}
            />
          </div>
          {pattern !== 'chords' && (
            <div className="field">
              <span>Octaves</span>
              <Segmented label="Octaves" value={String(octaves)} onChange={(v) => setOctaves(Number(v))} options={[{ value: '1', label: 'One' }, { value: '2', label: 'Two' }]} />
            </div>
          )}
          <div className="field">
            <span>Help</span>
            <div className="row" style={{ minHeight: 'var(--row)' }}>
              <Switch checked={help} onChange={setHelp} label="Show the keys" />
            </div>
          </div>
        </>
      }
      piano={<Keyboard keys={keys} low={low} high={high} wrong={wrong} hint={help && done === undefined ? new Set(stop?.notes.map((n) => n.pitch)) : undefined} fingers={help && done === undefined ? fingers : undefined} />}
    >
      {done !== undefined ? (
        <Summary
          title={report.right === stops.length ? 'Every note right' : `${report.right} of ${stops.length} right first time`}
          lines={
            report.even
              ? [`About ${report.even.bpm} notes a minute`, report.even.spread < 0.06 ? 'Very even.' : report.even.spread < 0.14 ? 'Fairly even. Listen for the notes after the thumb passes.' : 'Uneven in places. Slow down until every note is the same length.']
              : []
          }
          result={done}
          again={reset}
        />
      ) : (
        <>
          <div className="prompt" aria-live="polite">
            {stop ? [...new Set(stop.notes.map((n) => spelled(n.pitch, minor ? `${key}m` : key)))].join(' ') : ''}
          </div>
          <p className="muted">
            {at === 0 ? 'Play it at your own speed, as evenly as you can.' : `${at} of ${stops.length}`}
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={() => void keys.demo(stops.map((s) => s.notes.map((n) => n.pitch)), pattern === 'chords' ? 700 : 320)} disabled={!keys.sound}>
              <Play aria-hidden="true" /> Hear it
            </button>
            {at > 0 && (
              <button type="button" className="btn ghost" onClick={reset}>
                From the start
              </button>
            )}
          </div>
        </>
      )}
    </Studio>
  );
}
