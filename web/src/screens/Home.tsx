import { ArrowRight, Check, Hand, Keyboard, Music, Play, RotateCcw, Target, Usb, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, type Home, type Starter, type Widget } from '../api';
import { fmtDay, fmtMinutes, fmtRelativeDay, fmtPercent, noteName, plural, weekdayInitial } from '../format';
import { useDataChanged } from '../fresh';
import { PlaySocket, type Source } from '../learn/input';
import { nextOf } from '../learn/course';
import { barsWord, DEFAULT_PREFS } from '../learn/steps';
import { coverAddress } from '../covers';
import { usePicture } from '../pictures';
import { IN_APP, TOUCH } from '../platform';
import { updateSettings, useSettings } from '../prefs';
import { PianoRoll } from '../roll';
import { drillHref, learnHref, navigate, pieceHref } from '../router';
import { sessionItems, startSession, type SessionItem } from '../session';
import { attempt, Difficulty, LoadError, Loading, PageHead, SectionStrip, useLoad } from '../ui';

const ALL: Widget[] = ['plan', 'goal', 'week', 'reviews', 'recent'];

export function HomeScreen() {
  const { data, error, reload } = useLoad(api.home);
  useDataChanged(reload);
  const widgets = useSettings()?.settings.appearance.widgets ?? ALL;
  if (error) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (!data) return <Loading />;
  if (data.pieces === 0) return <FirstRun />;
  const items = sessionItems(data);
  const show = (w: Widget) => widgets.includes(w);
  const played = data.profile.takes > 0;
  const plan = show('plan') && items.length > 0;
  const recent = show('recent') && data.recent.length > 1;
  const goal = show('goal') && played;
  const week = show('week') && played;
  const reviews = show('reviews') && data.reviews.length > 0;
  return (
    <div className="page">
      <Hero home={data} items={items} />
      <div className={(plan || recent) && (goal || week || reviews) ? 'grid main-side' : 'grid'}>
        {(plan || recent) && (
          <div className="grid">
            {widgets.map((w) => (w === 'plan' && plan ? <Plan key={w} items={items} /> : w === 'recent' && recent ? <Recent key={w} home={data} /> : null))}
          </div>
        )}
        <div className="grid">
          {widgets.map((w) => (w === 'goal' && goal ? <Goal key={w} home={data} /> : w === 'week' && week ? <Week key={w} home={data} /> : w === 'reviews' && reviews ? <Reviews key={w} home={data} /> : null))}
        </div>
      </div>
    </div>
  );
}

/** The piece in hand, its own notes drifting by, and one button that starts today's practice. */
function Hero({ home, items }: { home: Home; items: SessionItem[] }) {
  const library = useLoad(api.library);
  const entry = home.recent[0] ?? library.data?.pieces[0];
  const behind = usePicture(entry ? coverAddress(entry.piece.id, entry.piece.cover) : null);
  if (!entry) return <section className="hero" aria-busy="true" />;
  const { piece, sections, counts } = entry;
  const next = nextOf(entry);
  const minutes = items.reduce((n, i) => n + i.minutes, 0);
  const done = counts.mastered + counts.retained;
  const met = home.goal.done >= home.goal.target;
  return (
    <section className="hero" aria-label="Continue">
      {behind && <img className="hero-cover" src={behind} alt="" />}
      <PianoRoll piece={piece.id} first={next?.first_bar} last={next?.last_bar} moving />
      <div className="hero-text">
        <div className="grow">
          <h1>{piece.title}</h1>
          <p>
            {piece.composer && `${piece.composer}. `}
            {next ? `Section ${next.id.slice(1)} of ${sections.length}, ${barsWord(next.first_bar, next.last_bar).toLowerCase()}` : plural(sections.length, 'section')}
            {done > 0 && `, ${done} mastered`}
          </p>
          <SectionStrip sections={sections} />
        </div>
        <div className="row wrap">
          {items.length > 0 && home.profile.takes > 0 ? (
            <>
              <button type="button" className="btn primary large" onClick={() => startSession(items)}>
                <Play aria-hidden="true" /> {met ? 'Practise some more' : "Start today's session"}, {minutes} min
              </button>
              <a className="hero-link" href={learnHref(piece.id, next?.id)}>
                or carry on with the lesson
              </a>
            </>
          ) : (
            <a className="btn primary large" href={learnHref(piece.id, next?.id)}>
              <Play aria-hidden="true" /> Start section {next?.id.slice(1) ?? 1}
            </a>
          )}
        </div>
      </div>
    </section>
  );
}

const STEP_ICON: Record<SessionItem['kind'], LucideIcon> = { retrieval: Target, review: RotateCcw, drill: Hand, run: ArrowRight };

function Plan({ items }: { items: SessionItem[] }) {
  return (
    <section className="panel" aria-labelledby="plan-h">
      <div className="panel-head">
        <h2 id="plan-h">Today's session</h2>
        <span className="small muted">{items.reduce((n, i) => n + i.minutes, 0)} min</span>
      </div>
      <ol className="list plan-list">
        {items.map((it, i) => {
          const Icon = STEP_ICON[it.kind];
          return (
            <li key={it.href + i}>
              <a
                href={it.href}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                  e.preventDefault();
                  startSession(items, i); // carries on from here with the rest
                }}
              >
                <span className="mark">
                  <Icon aria-hidden="true" />
                </span>
                <span className="grow">
                  <b style={{ fontWeight: 500 }}>{it.title}</b>
                  <span className="small muted" style={{ display: 'block' }}>
                    {it.why}
                  </span>
                </span>
                <span className="small faint tabular">{it.minutes} min</span>
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Goal({ home }: { home: Home }) {
  const { goal, profile } = home;
  const part = Math.min(1, goal.target ? goal.done / goal.target : 0);
  const met = part >= 1;
  const unit = goal.kind === 'minutes' ? 'min' : 'XP';
  const R = 52;
  return (
    <section className="panel goal" aria-label="Daily goal">
      <svg className="ring" viewBox="0 0 112 112" role="img" aria-label={`${Math.round(part * 100)}% of today's goal`}>
        <circle cx="56" cy="56" r={R} />
        {part > 0 && <circle className={`fill${met ? ' met' : ''}`} cx="56" cy="56" r={R} pathLength={1} strokeDasharray="1" strokeDashoffset={1 - part} />}
      </svg>
      <div className="grow">
        <div className="numeral medium">
          {Math.floor(goal.done)} <span className="muted" style={{ fontSize: 'var(--t-lg)' }}>of {goal.target} {unit}</span>
        </div>
        <div className="stat-label">{met ? 'Goal met today' : 'Practised today'}</div>
        <p className="small muted" style={{ marginTop: 12 }}>
          {profile.streak.current > 0
            ? `${plural(profile.streak.current, 'day')} in a row${profile.streak.best > profile.streak.current ? `, best ${profile.streak.best}` : ''}`
            : profile.streak.last_day
              ? `Last played ${fmtRelativeDay(profile.streak.last_day)}`
              : ''}
        </p>
      </div>
    </section>
  );
}

function Week({ home }: { home: Home }) {
  const byDay = new Map(home.days.map((d) => [d.day, d]));
  const days = home.week.per_day.map((d) => ({ day: d.day, seconds: byDay.get(d.day)?.seconds ?? 0 }));
  const goalS = home.goal.kind === 'minutes' ? home.goal.target * 60 : 0;
  const max = Math.max(goalS, 60, ...days.map((d) => d.seconds));
  const total = days.reduce((n, d) => n + d.seconds, 0);
  return (
    <section className="panel" aria-label="The last seven days">
      <div className="panel-head">
        <h2>Last seven days</h2>
        <a className="small muted" href="#/progress">
          All progress
        </a>
      </div>
      <div className="week-bars">
        {days.map((d) => (
          <div key={d.day} className={d.day === home.today ? 'today' : ''} title={`${fmtDay(d.day)}: ${fmtMinutes(d.seconds)}`}>
            <div className="bar" role="img" aria-label={`${fmtDay(d.day)}: ${fmtMinutes(d.seconds)}`}>
              {d.seconds > 0 && <i style={{ height: `${Math.max(6, (d.seconds / max) * 100)}%` }} />}
            </div>
            <span aria-hidden="true">{weekdayInitial(d.day)}</span>
          </div>
        ))}
      </div>
      <p className="small muted" style={{ marginTop: 12 }}>
        {fmtMinutes(total)}
        {home.week.mean_accuracy != null && `, ${fmtPercent(home.week.mean_accuracy)} of notes right`}
        {home.week.clean_runs > 0 && `, ${plural(home.week.clean_runs, 'clean run')}`}
      </p>
    </section>
  );
}

export function ReviewList({ reviews }: { reviews: Home['reviews'] }) {
  return (
    <ul className="list">
      {reviews.map((r) => (
        <li key={r.piece_id + r.section_id} className="row" style={{ padding: '10px 0' }}>
          <span className="grow">
            <span className="truncate" style={{ display: 'block' }}>{r.piece_title}</span>
            <span className="small muted">
              Bars {r.first_bar}–{r.last_bar}, due {fmtRelativeDay(r.due_on)}
            </span>
          </span>
          <a className="btn small" href={drillHref(r.piece_id, { first: r.first_bar, last: r.last_bar, hands: 'both', tempo: 100 }, r.section_id)} aria-label={`Review ${r.piece_title}, bars ${r.first_bar} to ${r.last_bar}`}>
            Review
          </a>
        </li>
      ))}
    </ul>
  );
}

function Reviews({ home }: { home: Home }) {
  return (
    <section className="panel" aria-label="Reviews due">
      <div className="panel-head" style={{ marginBottom: 4 }}>
        <h2>Due for review</h2>
        <span className="small muted">{home.reviews.length}</span>
      </div>
      <ReviewList reviews={home.reviews.slice(0, 4)} />
    </section>
  );
}

function Recent({ home }: { home: Home }) {
  return (
    <section className="panel" aria-label="Recently played">
      <div className="panel-head" style={{ marginBottom: 4 }}>
        <h2>Recently played</h2>
        <a className="small muted" href="#/library">
          Library
        </a>
      </div>
      <ul className="list">
        {home.recent.slice(1).map((entry) => {
          const { piece, sections } = entry;
          const next = nextOf(entry);
          return (
            <li key={piece.id} className="row" style={{ gap: 16, padding: '14px 0' }}>
              <div className="grow stack" style={{ gap: 8 }}>
                <div className="row between">
                  <a href={pieceHref(piece.id)} className="plain-link truncate" style={{ fontWeight: 500 }}>
                    {piece.title}
                  </a>
                  <span className="small faint" style={{ whiteSpace: 'nowrap' }}>{fmtRelativeDay(piece.last_played_at)}</span>
                </div>
                <SectionStrip sections={sections} />
              </div>
              <a className="btn small" href={learnHref(piece.id, next?.id)} aria-label={`Continue ${piece.title}`}>
                Continue
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// -- the first five minutes -----------------------------------------------------------------------------------
const INPUTS: { value: Source; label: string; detail: string; icon: LucideIcon }[] = [
  { value: 'midi', label: 'A digital piano', detail: IN_APP ? 'Connected with a USB cable or adapter' : 'Connected to this computer with a USB cable', icon: Usb },
  { value: 'virtual', label: TOUCH ? 'This screen' : 'The computer keyboard', detail: TOUCH ? 'Tap the keys drawn on it' : 'Or the keys on the screen, with a mouse or a finger', icon: TOUCH ? Hand : Keyboard },
];

/** An empty library: say what you will play on, pick a piece that comes with the app, and play. */
function FirstRun() {
  const [source, setSource] = useState<Source | null>(null);
  const { data } = useLoad(api.starters);
  const [busy, setBusy] = useState<string | null>(null);
  const next = useRef<HTMLHeadingElement>(null);

  function choose(s: Source) {
    setSource(s);
    updateSettings({ midi: { default_source: s } });
    window.setTimeout(() => next.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  }
  async function begin(s: Starter) {
    setBusy(s.id);
    await attempt(async () => {
      const { piece } = await api.addStarter(s.id);
      await api.saveSectionMode(piece.id, 's1', DEFAULT_PREFS);
      navigate(learnHref(piece.id, 's1'));
    }, 'That piece could not be opened');
    setBusy(null);
  }
  return (
    <div className="page narrow">
      <PageHead title="What will you play on?">Pianalytics listens while you play and waits for you to find each note.</PageHead>
      <div className="choices" role="radiogroup" aria-label="What you play on">
        {INPUTS.map((i) => (
          <button key={i.value} type="button" role="radio" aria-checked={source === i.value} className="choice" onClick={() => choose(i.value)}>
            <span className="choice-head">
              <b>{i.label}</b>
              <i.icon aria-hidden="true" />
            </span>
            <span className="small muted">{i.detail}</span>
            {source === 'midi' && i.value === 'midi' && <PianoCheck />}
          </button>
        ))}
      </div>
      {source && (
        <section style={{ marginTop: 32 }} className="pop-in">
          <h2 ref={next}>Pick a first piece</h2>
          <p className="small muted">{source === 'virtual' && !TOUCH ? 'The ones that fit on the computer keyboard come first. ' : ''}You can add your own MIDI files in the Library at any time.</p>
          <StarterList starters={[...(data?.starters ?? [])].sort((a, b) => (source === 'virtual' && !TOUCH ? Number(b.fits) - Number(a.fits) : 0))} busy={busy} onPick={begin} action="Start" />
        </section>
      )}
    </div>
  );
}

/** Says when the piano is there, and shows the first key pressed: the quickest proof that it works. */
export function PianoCheck() {
  const [port, setPort] = useState<string | null>(null);
  const [note, setNote] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const s = new PlaySocket();
    s.handlers = {
      listening: (_, p) => setPort(p ?? null),
      midi: (state, p) => setPort(state === 'connected' ? (p ?? 'your piano') : null),
      input: (kind, pitch) => kind === 'on' && setNote(pitch),
      error: setError,
    };
    s.listen('midi', null);
    return () => s.dispose();
  }, []);
  return (
    <span className="small row" role="status">
      {note !== null ? (
        <>
          <Check className="good-text" aria-hidden="true" /> It works: that was {noteName(note)}
        </>
      ) : port ? (
        <>
          <span className="dot live" /> {port} is connected. Press any key.
        </>
      ) : (
        <>
          <span className="dot pulse" /> {error ?? 'Waiting for a piano. Switch it on and plug it in.'}
        </>
      )}
    </span>
  );
}

const LEVEL = ['', 'First notes', 'Easy', 'Moving on', 'A challenge', 'Hard'];
export function StarterList({ starters, busy, onPick, action }: { starters: Starter[]; busy: string | null; onPick: (s: Starter) => void; action: string }) {
  return (
    <ul className="list">
      {starters.map((s) => (
        <li key={s.id} className="row" style={{ gap: 16, padding: '12px 0' }}>
          <Music className="faint" aria-hidden="true" />
          <span className="grow">
            <b style={{ fontWeight: 500 }}>{s.title}</b> <span className="muted small">{s.composer}</span>
            <span className="small muted" style={{ display: 'block' }}>
              {s.about}
            </span>
          </span>
          <span title={LEVEL[s.level]}>
            <Difficulty n={s.level} />
          </span>
          {s.piece_id ? (
            <a className="btn small ghost" href={pieceHref(s.piece_id)}>
              <Check aria-hidden="true" /> In your library
            </a>
          ) : (
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => onPick(s)} aria-label={`${action} ${s.title}`}>
              {busy === s.id ? 'Opening' : action}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

