import { api } from '../api';
import { BackButton, Empty, LoadError, useLoad } from '../ui';

/** Recap: the review queue, re-tests and the weekly recap (filled in by step 6). */
export function RecapScreen() {
  const { data, error, reload } = useLoad(api.home);
  if (error) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (!data) return <div className="page" aria-busy="true" />;
  return (
    <div className="page">
      <BackButton fallback="#/" fallbackLabel="Home" />
      <div className="page-head">
        <div>
          <div className="eyebrow">Recap</div>
          <h1>Reviews and recap</h1>
          <p>Mastered sections come back after 1, 3 and 7 days.</p>
        </div>
      </div>
      {data.reviews_due === 0 ? (
        <Empty title="No reviews due" action={<a className="btn" href="#/library">Open the Library</a>}>
          {data.profile.takes === 0 ? 'Master a section and it will come back here for review.' : 'Nothing is due today. Keep learning new sections.'}
        </Empty>
      ) : (
        <section className="panel">
          <h2>{data.reviews_due} due today</h2>
        </section>
      )}
    </div>
  );
}
