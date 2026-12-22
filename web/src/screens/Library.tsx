import { Download, EllipsisVertical, FileMusic, Image, Music, Pencil, Play, Search, Star, Trash2, Upload } from 'lucide-react';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { api, type CardPart, type LibraryEntry, type Piece } from '../api';
import { ProgressLine } from '../course/AiPlan';
import { addFiles } from '../course/AddFiles';
import { fmtDuration, fmtRelativeDay, generationLabel, plural } from '../format';
import { useDataChanged } from '../fresh';
import { nextOf, reviewDue } from '../learn/course';
import { IN_APP, TOUCH } from '../platform';
import { CoverArt, CoverEditor } from '../covers';
import { updateSettings, useSettings } from '../prefs';
import { learnHref, navigate, pieceHref, playHref, useAddress } from '../router';
import { attempt, Confirm, Empty, LoadError, Loading, Menu, Modal, PageHead, SectionStrip, toast, useLoad, usePoll } from '../ui';
import { StarterList } from './Home';

type Sort = 'recent' | 'title' | 'added' | 'progress';
const SORTS: Record<Sort, string> = { recent: 'Last played', title: 'Title', added: 'Newest', progress: 'Progress' };
const mastered = (e: LibraryEntry) => (e.counts.mastered + e.counts.retained) / Math.max(1, e.sections.length);
const ORDER: Record<Sort, (a: LibraryEntry, b: LibraryEntry) => number> = {
  recent: (a, b) => (b.piece.last_played_at ?? '').localeCompare(a.piece.last_played_at ?? '') || b.piece.imported_at.localeCompare(a.piece.imported_at),
  title: (a, b) => a.piece.title.localeCompare(b.piece.title, undefined, { numeric: true, sensitivity: 'base' }),
  added: (a, b) => b.piece.imported_at.localeCompare(a.piece.imported_at),
  progress: (a, b) => mastered(b) - mastered(a),
};
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function LibraryScreen() {
  const { data, error, reload } = useLoad(api.library);
  useDataChanged(reload);
  // kept in the address, so coming back from a piece finds the list as it was
  const [view, setView] = useAddress({ q: '', sort: 'recent', show: '' });
  const query = view.q, filter = view.show || null; // 'star', 'due' or a tag
  const sort = (view.sort in SORTS ? view.sort : 'recent') as Sort;
  const setQuery = (q: string) => setView({ q });
  const setSort = (sort: Sort) => setView({ sort });
  const setFilter = (show: string | null) => setView({ show: show ?? '' });
  const [starters, setStarters] = useState(false);
  const [editing, setEditing] = useState<Piece | null>(null);
  const [deleting, setDeleting] = useState<Piece | null>(null);
  const [covering, setCovering] = useState<Piece | null>(null);
  const lib = useSettings()?.settings.library;
  const layout = lib?.layout ?? 'cards';
  const input = useRef<HTMLInputElement>(null);
  usePoll(reload, 2000, !!data?.pieces.some((p) => generationLabel(p.generation).busy)); // a course being written moves

  const q = useDeferredValue(plain(query.trim()));
  const tags = useMemo(() => [...new Set(data?.pieces.flatMap((e) => e.piece.tags) ?? [])].sort(), [data]);
  const due = data?.pieces.some((e) => e.sections.some((s) => reviewDue(s)));
  const starred = data?.pieces.some((e) => e.piece.favourite);
  const shown = useMemo(
    () =>
      (data?.pieces ?? [])
        .filter(({ piece: p, sections }) => {
          if (filter === 'star' && !p.favourite) return false;
          if (filter === 'due' && !sections.some((s) => reviewDue(s))) return false;
          if (filter?.startsWith('#') && !p.tags.includes(filter.slice(1))) return false;
          return !q || plain([p.title, p.composer, p.key ?? '', ...p.tags].join(' ')).includes(q);
        })
        .sort(ORDER[sort]),
    [data, q, sort, filter],
  );

  async function star(p: Piece) {
    if (await attempt(() => api.patchPiece(p.id, { favourite: !p.favourite }), 'Not saved')) reload();
  }
  async function remove(p: Piece) {
    setDeleting(null);
    if (await attempt(() => api.deletePiece(p.id), 'Not deleted')) {
      toast(`Deleted ${p.title}`);
      reload();
    }
  }

  if (error && !data) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (!data) return <Loading />;
  const chip = (id: string, label: string) => (
    <button key={id} type="button" className="badge" aria-pressed={filter === id} onClick={() => setFilter(filter === id ? null : id)}>
      {label}
    </button>
  );
  return (
    <div className="page">
      <PageHead
        title="Library"
        actions={
          <>
            <button type="button" className="btn" onClick={() => setStarters(true)}>
              <Music aria-hidden="true" /> Starter pieces
            </button>
            <button type="button" className="btn primary" onClick={() => input.current?.click()}>
              <Upload aria-hidden="true" /> Add MIDI files
            </button>
          </>
        }
      >
        {data.pieces.length > 0 && `${plural(data.pieces.length, 'piece')}. ${TOUCH ? '' : 'Drop MIDI files anywhere in the app to add them.'}`}
      </PageHead>
      <input ref={input} type="file" accept={IN_APP ? undefined : '.mid,.midi,.kar,audio/midi'} multiple hidden onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
      {data.pieces.length > 1 && (
        <div className="toolbar">
          <div className="search">
            <Search aria-hidden="true" />
            <input className="input" type="search" placeholder="Title, composer, key or tag" aria-label="Search the library" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <select className="input" style={{ width: 'auto' }} aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            {(Object.keys(SORTS) as Sort[]).map((s) => (
              <option key={s} value={s}>
                {SORTS[s]}
              </option>
            ))}
          </select>
          <select className="input" style={{ width: 'auto' }} aria-label="Show as" value={layout} onChange={(e) => updateSettings({ library: { layout: e.target.value as 'cards' | 'covers' | 'list' } })}>
            <option value="cards">Cards</option>
            <option value="covers">Covers</option>
            <option value="list">List</option>
          </select>
          {(starred || due || tags.length > 0) && (
            <div className="row wrap" style={{ flexBasis: '100%' }}>
              {starred && chip('star', 'Favourites')}
              {due && chip('due', 'Due for review')}
              {tags.map((t) => chip(`#${t}`, t))}
            </div>
          )}
        </div>
      )}
      {data.pieces.length === 0 ? (
        <Empty
          icon={FileMusic}
          title="No pieces yet"
          action={
            <div className="row wrap">
              <button type="button" className="btn primary" onClick={() => setStarters(true)}>
                Choose a starter piece
              </button>
              <button type="button" className="btn" onClick={() => input.current?.click()}>
                Add MIDI files
              </button>
            </div>
          }
        >
          Start with one of the twelve pieces that come with Pianalytics, or add a MIDI file of your own. Each one becomes a course you learn a section at a time.
        </Empty>
      ) : shown.length === 0 ? (
        <Empty icon={Search} title="Nothing matches" action={<button type="button" className="btn" onClick={() => setView({ q: '', show: '' })}>Show everything</button>}>
          {query ? `No piece here has “${query}” in its title, composer, key or tags.` : 'No piece has this label any more.'}
        </Empty>
      ) : (
        <div className={`pieces as-${layout}`}>
          {shown.map((e) => (
            <PieceCard key={e.piece.id} entry={e} show={lib?.show ?? ['details', 'progress', 'tags', 'buttons']} covers={layout === 'covers'} onCover={() => setCovering(e.piece)} onStar={() => void star(e.piece)} onEdit={() => setEditing(e.piece)} onDelete={() => setDeleting(e.piece)} />
          ))}
        </div>
      )}
      <Starters open={starters} onClose={() => setStarters(false)} />
      <EditPiece piece={editing} tags={tags} onClose={() => setEditing(null)} onSaved={reload} />
      <CoverEditor piece={covering} onClose={() => setCovering(null)} />
      <DeletePiece piece={deleting} onClose={() => setDeleting(null)} onConfirm={remove} />
    </div>
  );
}

function PieceCard({ entry, show, covers, onCover, onStar, onEdit, onDelete }: { entry: LibraryEntry; show: CardPart[]; covers: boolean; onCover: () => void; onStar: () => void; onEdit: () => void; onDelete: () => void }) {
  const { piece, sections, counts, generation } = entry;
  const gen = generationLabel(generation);
  const next = nextOf(entry);
  const done = counts.mastered + counts.retained;
  const due = sections.filter((s) => reviewDue(s)).length;
  return (
    <article className="piece-card" aria-label={piece.title}>
      <a className="piece-art" href={pieceHref(piece.id)} tabIndex={-1} aria-hidden="true">
        <CoverArt piece={piece} />
      </a>
      <div className="piece-info">
        <div>
          <h2 className="truncate" dir="auto" title={piece.title}>
            <a href={pieceHref(piece.id)} className="plain-link">
              {piece.title}
            </a>
          </h2>
          {show.includes('details') && (
            <p className="small muted truncate">
              {[piece.composer, piece.key, plural(piece.bars, 'bar'), fmtDuration(piece.duration_s)].filter(Boolean).join(', ')}
            </p>
          )}
        </div>
        {show.includes('progress') && !covers && <SectionStrip sections={sections} />}
        {show.includes('progress') && !covers && <p className="small muted">
          {done} of {plural(sections.length, 'section')} mastered{piece.last_played_at ? `, played ${fmtRelativeDay(piece.last_played_at)}` : ', not played yet'}
        </p>}
        {(due > 0 || (show.includes('tags') && piece.tags.length > 0) || gen.failed) && (
          <div className="row wrap">
            {due > 0 && <span className="badge accent">{plural(due, 'review')} due</span>}
            {gen.failed && <span className="badge bad" title={generation.error ?? undefined}>AI course failed</span>}
            {show.includes('tags') && piece.tags.map((t) => (
              <span key={t} className="badge">
                {t}
              </span>
            ))}
          </div>
        )}
        {gen.busy && (
          <a className="plain-link" href={pieceHref(piece.id, 'plan')}>
            <ProgressLine g={generation} />
          </a>
        )}
      </div>
      <div className="piece-foot">
        {show.includes('buttons') && (
          <>
            <a className="btn small" href={learnHref(piece.id, next?.id)}>
              {due > 0 ? 'Review' : piece.last_played_at ? 'Continue' : 'Learn'}
            </a>
            <a className="btn small ghost listen" href={playHref(piece.id)} aria-label="Listen">
              <Play aria-hidden="true" /> <span>Listen</span>
            </a>
          </>
        )}
        <span className="grow" />
        <button type="button" className="btn ghost small icon star" aria-pressed={piece.favourite} aria-label={`Favourite: ${piece.title}`} onClick={onStar}>
          <Star />
        </button>
        <Menu label={`More for ${piece.title}`} icon={EllipsisVertical}>
          <button type="button" onClick={onEdit}>
            <Pencil aria-hidden="true" /> Edit details
          </button>
          <button type="button" onClick={onCover}>
            <Image aria-hidden="true" /> Change the cover
          </button>
          {!IN_APP && (
            <a href={`/api/pieces/${piece.id}/midi`} download>
              <Download aria-hidden="true" /> Download the MIDI file
            </a>
          )}
          <button type="button" className="bad-text" onClick={onDelete}>
            <Trash2 aria-hidden="true" /> Delete
          </button>
        </Menu>
      </div>
    </article>
  );
}

function Starters({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useLoad(() => (open ? api.starters() : Promise.resolve(null)), [open]);
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Modal open={open} onClose={onClose} title="Starter pieces" wide>
      <p className="small muted">Traditional and public-domain music, easiest first, in our own arrangements.</p>
      <StarterList
        starters={data?.starters ?? []}
        busy={busy}
        action="Add"
        onPick={async (s) => {
          setBusy(s.id);
          await attempt(async () => {
            const { piece } = await api.addStarter(s.id);
            onClose();
            navigate(pieceHref(piece.id));
          }, 'Not added');
          setBusy(null);
        }}
      />
    </Modal>
  );
}

export function EditPiece({ piece, tags, onClose, onSaved }: { piece: Piece | null; tags: string[]; onClose: () => void; onSaved: () => void }) {
  return (
    <Modal open={piece !== null} onClose={onClose} title="Edit details">
      {piece && <EditForm piece={piece} tags={tags} onClose={onClose} onSaved={onSaved} />}
    </Modal>
  );
}

function EditForm({ piece, tags, onClose, onSaved }: { piece: Piece; tags: string[]; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(piece.title);
  const [composer, setComposer] = useState(piece.composer);
  const [labels, setLabels] = useState(piece.tags.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = labels.split(',').map((t) => t.trim()).filter(Boolean);
  const unused = tags.filter((t) => !current.includes(t));
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const long = current.find((t) => t.length > 40);
        if (long || current.length > 20) {
          setBusy(false);
          return setError(long ? `“${long.slice(0, 24)}…” is too long for a tag: 40 letters at most` : 'A piece can have 20 tags at most');
        }
        const ok = await attempt(() => api.patchPiece(piece.id, { title: title.trim(), composer: composer.trim(), tags: [...new Set(current)] }), 'Not saved');
        setBusy(false);
        if (ok) {
          onSaved();
          onClose();
        }
      }}
    >
      <label className="field">
        <span>Title</span>
        <input className="input" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      <label className="field">
        <span>Composer</span>
        <input className="input" maxLength={120} value={composer} onChange={(e) => setComposer(e.target.value)} />
      </label>
      <label className="field">
        <span>Tags, separated by commas</span>
        <input className="input" value={labels} placeholder="Exam, Christmas" onChange={(e) => (setLabels(e.target.value), setError(null))} />
      </label>
      {error && (
        <p className="bad-text small" role="alert">
          {error}
        </p>
      )}
      {unused.length > 0 && (
        <div className="row wrap">
          {unused.slice(0, 12).map((t) => (
            <button key={t} type="button" className="badge" onClick={() => setLabels([...current, t].join(', '))}>
              Add {t}
            </button>
          ))}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy || !title.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

export function DeletePiece({ piece, onClose, onConfirm }: { piece: Piece | null; onClose: () => void; onConfirm: (p: Piece) => void }) {
  return (
    <Confirm open={piece !== null} title="Delete this piece?" action="Delete" onClose={onClose} onConfirm={() => piece && onConfirm(piece)}>
      {piece?.title} goes, with its course, takes and progress, here and on every device signed in to your account. The XP you earned stays. This cannot be undone.
    </Confirm>
  );
}
