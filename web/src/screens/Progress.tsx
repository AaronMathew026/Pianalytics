import { Award, ChartNoAxesColumn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Progress, type Recap } from '../api';
import { AccuracyChart, Calendar, CalendarKey } from '../charts';
import { fmtDay, fmtMinutes, fmtPercent, plural } from '../format';
import { useDataChanged } from '../fresh';
import { drillHref, pieceHref } from '../router';
import { Bar, Empty, LoadError, Loading, PageHead, useLoad } from '../ui';
import { ReviewList } from './Home';

export default function ProgressScreen() {
  const { data, error, reload } = useLoad(api.overall);
  useDataChanged(reload);
  if (error && !data)
    return (
      <div className="page">
        <LoadError error={error} retry={reload} />
      </div>
    );
  if (!data) return <Loading />;
  const p = data.profile;
  const [week, before] = weeks(data);
  if (!p.takes && !data.days.length)
    return (
      <div className="page">
        <PageHead title="Progress" />
        <Empty icon={ChartNoAxesColumn} title="Nothing to show yet" action={<a className="btn primary" href="#/">Start practising</a>}>
          Your practice days, how accurate you are and the bars that give you trouble appear here after your first take.
        </Empty>
      </div>
    );
  return (
    <div className="page">
      <PageHead title="Progress">What you have practised, and what to do next.</PageHead>
      <div className="stats">
        <Stat label="This week" value={fmtMinutes(week)} note={fmtMinutes(Math.abs(week - before)) === '0 min' ? 'about the same as last week' : `${fmtMinutes(Math.abs(week - before))} ${week > before ? 'more' : 'less'} than last week`} />
        <Stat label="Days in a row" value={String(p.streak.current)} note={`best: ${plural(p.streak.best, 'day')}`} />
        <Stat label="Sections mastered" value={String(data.totals.sections)} note={data.totals.pieces ? `${plural(data.totals.pieces, 'whole piece')}` : 'no whole piece yet'} />
        <Stat label={`Level ${p.level.level}`} value={`${p.level.xp.toLocaleString('en-GB')} XP`} note={`${(p.level.next_level_at - p.level.xp).toLocaleString('en-GB')} to the next level`} />
      </div>
      <section className="panel" aria-label="Practice days">
        <div className="panel-head">
          <h2>Practice days</h2>
          <CalendarKey />
        </div>
        <Calendar days={data.days} today={data.today} />
        <Table
          head={['Day', 'Time', 'XP']}
          rows={[...data.days].reverse().filter((d) => d.sessions || d.seconds).slice(0, 60).map((d) => [fmtDay(d.day), fmtMinutes(d.seconds), String(d.xp)])}
        />
      </section>
      <div className="grid main-side" style={{ marginTop: 'var(--gap)' }}>
        <div className="stack">
          <section className="panel" aria-label="Notes hit">
            <h2>Notes hit</h2>
            <p className="small muted" style={{ marginBottom: 12 }}>
              Average of each day's takes, over 90 days
            </p>
            {data.accuracy.length > 1 ? (
              <>
                <AccuracyChart points={data.accuracy} />
                <Table head={['Day', 'Notes hit', 'Takes']} rows={[...data.accuracy].reverse().map((a) => [fmtDay(a.day), fmtPercent(a.accuracy), String(a.takes)])} />
              </>
            ) : (
              <p className="muted">The line starts after takes on two different days.</p>
            )}
          </section>
          <section className="panel" aria-label="Bars to work on">
            <h2>Bars to work on</h2>
            <p className="small muted">The ones that went wrong most in the last two weeks</p>
            {data.hardest.length ? (
              <ul className="list">
                {data.hardest.map((h) => (
                  <li key={`${h.piece_id}:${h.bar}`} className="row" style={{ padding: '10px 0', gap: 16 }}>
                    <span className="grow">
                      <a className="plain-link truncate" style={{ display: 'block' }} href={pieceHref(h.piece_id)}>
                        {h.piece_title}
                      </a>
                      <span className="small muted">
                        Bar {h.bar}: {fmtPercent(h.accuracy)} right in {plural(h.attempts, 'go', 'goes')}
                      </span>
                    </span>
                    <a className="btn small" href={drillHref(h.piece_id, { first: Math.max(1, h.bar - 1), last: h.bar, hands: 'both', tempo: 70 })} aria-label={`Practise bar ${h.bar} of ${h.piece_title}`}>
                      Practise
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted" style={{ marginTop: 12 }}>
                No bar stands out. A bar is listed after two goes with mistakes.
              </p>
            )}
          </section>
        </div>
        <div className="stack">
          <section className="panel" aria-label="Reviews">
            <h2>Due for review</h2>
            {data.reviews.length ? <ReviewList reviews={data.reviews} /> : <p className="muted">Nothing is due. Mastered sections come back here on their review days.</p>}
          </section>
          <WeekRecap />
        </div>
      </div>
      <section className="panel" style={{ marginTop: 'var(--gap)' }} aria-label="Achievements">
        <div className="panel-head">
          <h2>Achievements</h2>
          <span className="small muted">
            {data.achievements.filter((a) => a.earned).length} of {data.achievements.length}
          </span>
        </div>
        <div className="awards">
          {[...data.achievements]
            .sort((a, b) => Number(b.earned) - Number(a.earned) || b.current / b.target - a.current / a.target)
            .map((a) => (
              <div key={a.id} className={`award${a.earned ? ' earned' : ''}`}>
                <Award aria-label={a.earned ? 'Earned' : 'Not yet'} />
                <div className="grow">
                  <b style={{ fontWeight: 500 }}>{a.name}</b>
                  <div className="small muted">{a.how}</div>
                  {!a.earned && a.target > 1 && <Bar value={a.current / a.target} label={`${a.current} of ${a.target}`} />}
                </div>
              </div>
            ))}
        </div>
      </section>
    </div>
  );
}

const Stat = ({ label, value, note }: { label: string; value: string; note: string }) => (
  <div className="panel">
    <div className="small muted">{label}</div>
    <div className="numeral">{value}</div>
    <div className="small faint">{note}</div>
  </div>
);

/** Seconds practised in the last seven days, and in the seven before them. */
function weeks(data: Progress): [number, number] {
  const now = Date.parse(data.today);
  const sum = [0, 0];
  for (const d of data.days) {
    const k = Math.floor((now - Date.parse(d.day)) / 86400000 / 7);
    if (k === 0 || k === 1) sum[k] += d.seconds;
  }
  return sum as [number, number];
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  if (!rows.length) return null;
  return (
    <details className="as-table">
      <summary className="small muted">Show as a table</summary>
      <div className="table-scroll" style={{ maxHeight: 260, overflow: 'auto' }}>
        <table>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, k) => (
                  <td key={k}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The coach's note on a piece's last seven days, written when it is asked for. */
function WeekRecap() {
  const { data: home } = useLoad(api.home);
  const pieces = home?.recent.map((r) => r.piece) ?? [];
  const [id, setId] = useState('');
  const [recap, setRecap] = useState<Recap | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const piece = id || pieces[0]?.id || '';
  useEffect(() => {
    setRecap(null);
    setState('idle');
  }, [piece]);
  if (!pieces.length) return null;
  return (
    <section className="panel" aria-label="The week in a piece">
      <h2>The week in a piece</h2>
      <div className="row" style={{ margin: '12px 0' }}>
        <select className="input grow" style={{ minWidth: 0 }} aria-label="Piece" value={piece} onChange={(e) => setId(e.target.value)}>
          {pieces.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn"
          disabled={state === 'busy'}
          onClick={() => {
            setState('busy');
            api.recap(piece).then(
              (r) => (setRecap(r), setState('idle')),
              () => setState('failed'),
            );
          }}
        >
          {state === 'busy' ? 'Writing' : 'Sum it up'}
        </button>
      </div>
      <div aria-live="polite">
        {state === 'failed' && <p className="bad-text">That could not be written. Try again.</p>}
        {recap && (
          <>
            <p style={{ whiteSpace: 'pre-line' }}>{recap.text}</p>
            {recap.next_week.length > 0 && (
              <ul className="small muted" style={{ marginTop: 8, paddingLeft: 18 }}>
                {recap.next_week.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
