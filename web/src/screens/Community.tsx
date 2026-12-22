// The people on the same Pianalytics Server: who practised how much, and pieces they share.
import { Download, Search, Share2, Trash2, UsersRound } from 'lucide-react';
import { useDeferredValue, useEffect, useState } from 'react';
import { api, type LibraryEntry, type SharedPiece } from '../api';
import { useCloud } from '../cloud';
import { fmtDuration, fmtMinutes, plural } from '../format';
import { navigate, pieceHref } from '../router';
import { attempt, Avatar, Confirm, Difficulty, Empty, LoadError, Loading, Modal, PageHead, Segmented, Switch, toast, useLoad } from '../ui';

type Period = 'week' | 'month' | 'all';

export default function CommunityScreen() {
  const cloud = useCloud();
  if (cloud === null) return <Loading />;
  if (!cloud.signed_in)
    return (
      <div className="page">
        <PageHead title="Community" />
        <Empty icon={UsersRound} title="Sign in to see who else is practising" action={<a className="btn primary" href="#/profile">Sign in</a>}>
          Everyone with an account on your Pianalytics Server can share pieces and compare their weeks.
        </Empty>
      </div>
    );
  return <Signed />;
}

function Signed() {
  const [period, setPeriod] = useState<Period>('week');
  const board = useLoad(() => api.cloud.leaderboard(period), [period]);
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim());
  const shared = useLoad(() => api.cloud.shared(query), [query]);
  const [sharing, setSharing] = useState(false);
  const [adding, setAdding] = useState<number | null>(null);
  const [removing, setRemoving] = useState<SharedPiece | null>(null);

  async function add(p: SharedPiece) {
    setAdding(p.id);
    await attempt(async () => {
      const r = await api.cloud.add(p.id);
      toast(r.created ? `${p.title} is in your library` : `${p.title} was already in your library`);
      navigate(pieceHref(r.piece.id));
    }, 'Not added');
    setAdding(null);
  }
  return (
    <div className="page">
      <PageHead
        title="Community"
        actions={
          <button type="button" className="btn" onClick={() => setSharing(true)}>
            <Share2 aria-hidden="true" /> Share a piece
          </button>
        }
      >
        Everyone with an account on your server.
      </PageHead>
      <div className="grid main-side">
        <section className="panel" aria-label="Shared pieces">
          <div className="panel-head">
            <h2>Shared pieces</h2>
          </div>
          <label className="search">
            <Search aria-hidden="true" />
            <input className="input" type="search" placeholder="Title, composer or person" aria-label="Search shared pieces" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {shared.error && !shared.data ? (
            <LoadError error={shared.error} retry={shared.reload} />
          ) : !shared.data ? (
            <p className="muted">Loading</p>
          ) : !shared.data.pieces.length ? (
            <p className="muted" style={{ marginTop: 16 }}>
              {query ? `Nothing matches "${query}".` : 'Nobody has shared a piece yet. Yours could be the first.'}
            </p>
          ) : (
            <ul className="list">
              {shared.data.pieces.map((p) => (
                <li key={p.id} className="row" style={{ padding: '14px 0', gap: 16 }}>
                  <div className="grow">
                    <b style={{ fontWeight: 500 }} dir="auto">{p.title}</b> <span className="small muted">{p.composer}</span>
                    <div className="small muted row wrap" style={{ gap: 8 }}>
                      {p.difficulty > 0 && <Difficulty n={p.difficulty} />}
                      <span>
                        {plural(p.bars, 'bar')}, {fmtDuration(p.duration_s)}, from {p.mine ? 'you' : p.display_name || p.username}
                      </span>
                      {p.has_course && <span className="badge">With a course</span>}
                    </div>
                    {p.note && <p className="small" dir="auto">{p.note}</p>}
                  </div>
                  {p.mine ? (
                    <button type="button" className="btn ghost icon" aria-label={`Stop sharing ${p.title}`} onClick={() => setRemoving(p)}>
                      <Trash2 />
                    </button>
                  ) : (
                    <button type="button" className="btn small" disabled={adding !== null} onClick={() => void add(p)} aria-label={`Add ${p.title} to your library`}>
                      <Download aria-hidden="true" /> {adding === p.id ? 'Adding' : 'Add'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="panel" aria-label="Practice table">
          <div className="panel-head">
            <h2>Practice</h2>
          </div>
          <Segmented<Period>
            label="Period"
            value={period}
            onChange={setPeriod}
            options={[
              { value: 'week', label: 'Week' },
              { value: 'month', label: 'Month' },
              { value: 'all', label: 'All time' },
            ]}
          />
          {board.error && !board.data ? (
            <p className="bad-text" role="alert">
              {board.error}{' '}
              <button type="button" className="btn small" onClick={board.reload}>
                Try again
              </button>
            </p>
          ) : board.data?.people.length ? (
            <ol className="list" style={{ marginTop: 8 }}>
              {board.data.people.map((r, i) => (
                <li key={r.username} className="person-row">
                  <span className="rank">{i + 1}</span>
                  <Avatar name={r.display_name || r.username} />
                  <span className="grow">
                    <span className="truncate" style={{ display: 'block', fontWeight: r.me ? 600 : 400 }}>
                      {r.display_name || r.username}
                      {r.me && ' (you)'}
                    </span>
                    <span className="small muted">
                      {fmtMinutes(r.seconds)} on {plural(r.days, 'day')}
                    </span>
                  </span>
                  <span className="tabular">{r.xp.toLocaleString('en-GB')} XP</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted" style={{ marginTop: 16 }}>{board.data ? 'Nobody has practised in this time yet.' : 'Loading'}</p>
          )}
          <p className="small faint" style={{ marginTop: 12 }}>
            To stay off this table, turn off "Show me in the community" on your <a href="#/profile">profile</a>.
          </p>
        </section>
      </div>
      <ShareDialog open={sharing} onClose={() => setSharing(false)} onShared={shared.reload} />
      <Confirm
        open={!!removing}
        title={`Stop sharing ${removing?.title ?? ''}?`}
        action="Stop sharing"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const p = removing!;
          setRemoving(null);
          if (await attempt(() => api.cloud.unshare(p.id), 'Still shared')) shared.reload();
        }}
      >
        It stays in your library, and with anyone who has already added it.
      </Confirm>
    </div>
  );
}

function ShareDialog({ open, onClose, onShared }: { open: boolean; onClose: () => void; onShared: () => void }) {
  const [library, setLibrary] = useState<LibraryEntry[] | null>(null);
  const [id, setId] = useState('');
  const [note, setNote] = useState('');
  const [difficulty, setDifficulty] = useState('0');
  const [course, setCourse] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setNote('');
    setError(null);
    api.library().then(
      (l) => (setLibrary(l.pieces), setId(l.pieces[0]?.piece.id ?? '')),
      (e: Error) => setError(e.message),
    );
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Share a piece">
      {library?.length === 0 ? (
        <p className="muted">Your library is empty. Add a piece first.</p>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await api.cloud.share(id, { note: note.trim(), difficulty: Number(difficulty), include_course: course });
              toast('Shared with everyone on your server');
              onShared();
              onClose();
            } catch (x) {
              setError(x instanceof Error ? x.message : 'could not be shared');
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="muted small">Anyone with an account on your server can add it to their library. Share only music you may pass on.</p>
          <label className="field">
            <span>Piece</span>
            <select className="input" value={id} onChange={(e) => setId(e.target.value)}>
              {library?.map((l) => (
                <option key={l.piece.id} value={l.piece.id}>
                  {l.piece.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>How hard is it?</span>
            <select className="input" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
              {['Not rated', 'First pieces', 'Easy', 'Medium', 'Hard', 'Very hard'].map((d, i) => (
                <option key={i} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>A note, if you like</span>
            <textarea className="input" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Switch checked={course} onChange={setCourse} label="Include the course" />
          {error && (
            <p className="bad-text" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" disabled={busy || !id}>
              {busy ? 'Sharing' : 'Share'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
