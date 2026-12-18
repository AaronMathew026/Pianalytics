import { api } from '../api';
import { nextSection } from '../format';
import { learnHref } from '../router';
import { Empty, LoadError, SectionStrip, StatusBadge, useLoad } from '../ui';

/** Learn: the falling-notes practice screen. Steps 3, 5 and 6 fill in the visualiser, live scoring and coach. */
export function LearnScreen({ piece, section }: { piece?: string; section?: string }) {
  const { data, error, reload } = useLoad(api.library);
  if (error) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (!data) return <div className="page" aria-busy="true" />;
  const entry = piece ? data.pieces.find((p) => p.piece.id === piece) : data.pieces.find((p) => p.piece.last_played_at) ?? data.pieces[0];
  if (!entry)
    return (
      <div className="page">
        <Empty title={piece ? 'That piece is not in your library' : 'Nothing to learn yet'} action={<a className="btn primary" href="#/library">Open the Library</a>}>
          Upload a MIDI file in the Library, then choose Learn on its card.
        </Empty>
      </div>
    );
  const current = entry.sections.find((s) => s.id === section) ?? nextSection(entry.sections);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Learn</div>
          <h1>{entry.piece.title}</h1>
          {current && <p>{current.id} · bars {current.first_bar}–{current.last_bar} · {current.title}</p>}
        </div>
        {current && <StatusBadge s={current} />}
      </div>
      <section className="panel">
        <SectionStrip sections={entry.sections} tall />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
          {entry.sections.map((s) => (
            <a key={s.id} className={`btn small${s.id === current?.id ? ' primary' : ''}`} href={learnHref(entry.piece.id, s.id)} aria-current={s.id === current?.id ? 'true' : undefined}>
              {s.id}
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
