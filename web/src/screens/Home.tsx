import { api, type Home, type LibraryEntry } from '../api';
import { fmtInt, fmtPercent, fmtRelativeDay, nextSection, weekdayInitial } from '../format';
import { learnHref, pieceHref } from '../router';
import { Empty, LoadError, SectionStrip, useLoad } from '../ui';

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export function HomeScreen() {
  const { data, error, reload } = useLoad(api.home);
  if (error) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (!data) return <div className="page" aria-busy="true" />;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Home</div>
          <h1>{greeting()}</h1>
          <p>{data.profile.takes === 0 ? 'Your first take starts your streak.' : `${fmtInt(data.profile.takes)} takes so far.`}</p>
        </div>
        {data.reviews_due > 0 && (
          <a className="btn" href="#/recap">
            {data.reviews_due} review{data.reviews_due === 1 ? '' : 's'} due
          </a>
        )}
      </div>
      <Stats home={data} />
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)', marginTop: 20 }}>
        <Recent home={data} />
        <WeekPanel home={data} />
      </div>
    </div>
  );
}

function Stats({ home }: { home: Home }) {
  const { level, lifetime_score, streak } = home.profile;
  const toNext = level.next_level_at - level.xp;
  return (
    <div className="grid" style={{ gridTemplateColumns: '1.4fr 1fr 1fr' }}>
      <section className="panel" aria-label="Level">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
          <span className="numeral brass">{level.level}</span>
          <span className="display" style={{ fontSize: 22 }}>Level</span>
        </div>
        <div className="xpbar" style={{ margin: '18px 0 8px' }} role="progressbar" aria-valuemin={level.level_floor} aria-valuemax={level.next_level_at} aria-valuenow={level.xp} aria-label="XP towards the next level">
          <span style={{ width: `${Math.max(2, level.progress * 100)}%` }} />
        </div>
        <div className="small muted" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>{fmtInt(level.xp)} XP</span>
          <span>{fmtInt(toNext)} to level {level.level + 1}</span>
        </div>
      </section>
      <section className="panel" aria-label="Lifetime score">
        <div className="numeral">{fmtInt(lifetime_score)}</div>
        <div className="stat-label">Lifetime score</div>
      </section>
      <section className="panel" aria-label="Streak">
        <div className="numeral">
          {streak.current}
          <span className="display muted" style={{ fontSize: 22, marginLeft: 8 }}>{streak.current === 1 ? 'day' : 'days'}</span>
        </div>
        <div className="stat-label">
          Practice streak{streak.best > 0 && ` · best ${streak.best}`}
          {streak.current === 0 && streak.last_day && ` · last played ${fmtRelativeDay(streak.last_day)}`}
        </div>
      </section>
    </div>
  );
}

function Recent({ home }: { home: Home }) {
  if (home.pieces === 0)
    return (
      <Empty title="Your library is empty" action={<a className="btn primary" href="#/library">Upload a MIDI file</a>}>
        Upload a MIDI file and Pianalytics turns it into a course: sections, drills and a tempo ladder, kept for good.
      </Empty>
    );
  if (home.recent.length === 0)
    return (
      <Empty title="Nothing played yet" action={<a className="btn primary" href="#/library">Open the Library</a>}>
        {home.pieces === 1 ? 'Your piece is' : `Your ${home.pieces} pieces are`} ready. Pick one and play the first section.
      </Empty>
    );
  return (
    <section className="panel" aria-label="Recently played">
      <div className="panel-head">
        <h2>Recently played</h2>
        <a className="small muted" href="#/library">Library</a>
      </div>
      <div className="grid" style={{ gap: 0 }}>
        {home.recent.map((e, i) => (
          <RecentRow key={e.piece.id} entry={e} first={i === 0} />
        ))}
      </div>
    </section>
  );
}

function RecentRow({ entry, first }: { entry: LibraryEntry; first: boolean }) {
  const next = nextSection(entry.sections);
  const done = entry.counts.mastered + entry.counts.retained;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 16, alignItems: 'center', padding: '16px 0', borderTop: first ? 0 : '1px solid var(--hairline)' }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
          <h3 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <a href={pieceHref(entry.piece.id)} className="plain-link">
              {entry.piece.title}
            </a>
          </h3>
          <span className="small faint">{fmtRelativeDay(entry.piece.last_played_at)}</span>
        </div>
        <div className="small muted" style={{ margin: '4px 0 10px' }}>
          {done} of {entry.sections.length} sections mastered
          {next && ` · ${next.status === 'mastered' ? 'review due' : 'next'}: ${next.id}, bars ${next.first_bar}–${next.last_bar}`}
        </div>
        <SectionStrip sections={entry.sections} />
      </div>
      <a className={`btn${first ? ' primary' : ''}`} href={learnHref(entry.piece.id, next?.id)}>
        Continue
      </a>
    </div>
  );
}

function WeekPanel({ home }: { home: Home }) {
  const w = home.week;
  const max = Math.max(1, ...w.per_day.map((d) => d.takes));
  return (
    <section className="panel" aria-label="This week">
      <div className="panel-head">
        <h2>This week</h2>
        <a className="small muted" href="#/recap">Recap</a>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 72, marginBottom: 6 }} role="img" aria-label={`Takes per day: ${w.per_day.map((d) => d.takes).join(', ')}`}>
        {w.per_day.map((d) => (
          <div key={d.day} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <div style={{ width: '100%', height: `${Math.max(3, (d.takes / max) * 56)}px`, borderRadius: 3, background: d.takes ? 'var(--brass)' : 'var(--hairline)', opacity: d.takes ? 1 : 0.7 }} title={`${d.day}: ${d.takes} takes`} />
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8 }} aria-hidden="true">
        {w.per_day.map((d) => (
          <span key={d.day} className="small faint" style={{ flex: 1, textAlign: 'center' }}>{weekdayInitial(d.day)}</span>
        ))}
      </div>
      <hr className="rule" />
      {w.takes === 0 ? (
        <p className="muted small" style={{ margin: 0 }}>No takes in the last seven days.</p>
      ) : (
        <table className="plain" style={{ fontSize: 14 }}>
          <tbody>
            <tr><td className="muted">Takes</td><td style={{ textAlign: 'right' }}>{w.takes}</td></tr>
            <tr><td className="muted">Days practised</td><td style={{ textAlign: 'right' }}>{w.days_practised} of 7</td></tr>
            <tr><td className="muted">XP earned</td><td style={{ textAlign: 'right', color: 'var(--brass)' }}>{fmtInt(w.xp)}</td></tr>
            <tr><td className="muted">Clean runs</td><td style={{ textAlign: 'right' }}>{w.clean_runs}</td></tr>
            <tr><td className="muted">Mean note accuracy</td><td style={{ textAlign: 'right' }}>{fmtPercent(w.mean_accuracy, 1)}</td></tr>
          </tbody>
        </table>
      )}
    </section>
  );
}
