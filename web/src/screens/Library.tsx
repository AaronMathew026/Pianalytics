import { useRef, useState, type DragEvent } from 'react';
import { api, ApiError, type LibraryEntry } from '../api';
import { fmtDuration, fmtRelativeDay, generationLabel, nextSection } from '../format';
import { learnHref } from '../router';
import { Difficulty, Empty, LoadError, SectionStrip, StatusBadge, toast, useLoad, usePoll } from '../ui';

export function LibraryScreen({ focus }: { focus?: string }) {
  const { data, error, reload } = useLoad(api.library);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const generating = !!data?.pieces.some((p) => generationLabel(p.generation).busy);
  usePoll(reload, 4000, generating);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    for (const f of Array.from(files)) {
      try {
        const r = await api.upload(f);
        toast(r.created ? `Imported "${r.piece.title}": ${r.sections} sections` : `"${r.piece.title}" is already in your library`);
      } catch (e) {
        toast(`${f.name}: ${e instanceof ApiError ? e.message : 'upload failed'}`, true);
      }
    }
    setBusy(false);
    if (input.current) input.current.value = '';
    reload();
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    upload(e.dataTransfer.files);
  }

  const uploadButton = (
    <>
      <input ref={input} type="file" accept=".mid,.midi,audio/midi" multiple hidden onChange={(e) => upload(e.target.files)} />
      <button className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Importing…' : 'Upload MIDI'}
      </button>
    </>
  );

  return (
    <div className="page" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      <div className="page-head">
        <div>
          <div className="eyebrow">Library</div>
          <h1>Your pieces</h1>
          <p>Every upload becomes a course, kept with its progress. Drop MIDI files anywhere on this page.</p>
        </div>
        {uploadButton}
      </div>
      {dragging && <div className="panel empty" style={{ borderStyle: 'dashed', borderColor: 'var(--brass)', marginBottom: 20 }}><h2>Drop to import</h2></div>}
      {error && <LoadError error={error} retry={reload} />}
      {data && data.pieces.length === 0 && (
        <Empty title="No pieces yet" action={<button className="btn primary" onClick={() => input.current?.click()}>Upload a MIDI file</button>}>
          Pianalytics reads the bars, hands, key and tempo, splits the piece into sections and builds a course you can learn a section at a
          time. Files up to 8 MB.
        </Empty>
      )}
      <div className="grid">
        {data?.pieces.map((e) => <PieceCard key={e.piece.id} entry={e} open={focus === e.piece.id} onChanged={reload} />)}
      </div>
    </div>
  );
}

function PieceCard({ entry, open: initiallyOpen, onChanged }: { entry: LibraryEntry; open: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(initiallyOpen);
  const { piece, sections, counts, generation } = entry;
  const gen = generationLabel(generation);
  const next = nextSection(sections);
  const done = counts.mastered + counts.retained;
  const reviewsDue = sections.filter((s) => s.next_review && s.next_review <= new Date().toISOString().slice(0, 10)).length;

  async function remove() {
    if (!window.confirm(`Delete "${piece.title}" and all its progress and takes? This cannot be undone.`)) return;
    try {
      await api.deletePiece(piece.id);
      toast(`Deleted "${piece.title}"`);
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'delete failed', true);
    }
  }

  return (
    <article className="panel" aria-label={piece.title}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 20, alignItems: 'start' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{piece.title}</h2>
          <div className="small muted" style={{ marginTop: 4 }}>
            {piece.bars} bars · {piece.key ?? 'key unknown'} · {piece.bpm ? `${Math.round(piece.bpm)} bpm` : 'tempo unknown'} · {fmtDuration(piece.duration_s)} ·{' '}
            {piece.notes.toLocaleString('en-GB')} notes
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            <span className={`badge ${gen.tone === 'plain' ? '' : gen.tone}`} title={generation.error ?? undefined}>
              {gen.busy && <span className="dot pulse" />}
              {gen.text}
            </span>
            <span className="badge">{piece.last_played_at ? `Played ${fmtRelativeDay(piece.last_played_at)}` : 'Not played yet'}</span>
            {reviewsDue > 0 && <span className="badge teal">{reviewsDue} review{reviewsDue === 1 ? '' : 's'} due</span>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <a className="btn" href="#/recap">Recap</a>
          <a className="btn primary" href={learnHref(piece.id, next?.id)}>Learn</a>
        </div>
      </div>
      <div style={{ margin: '20px 0 8px' }}>
        <SectionStrip sections={sections} tall />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <span className="small muted">
          {done} of {sections.length} sections mastered · {counts.learning} learning · {counts.locked} locked
        </span>
        <span style={{ display: 'flex', gap: 8 }}>
          <button className="btn ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide section map' : 'Section map'}
          </button>
          <button className="btn ghost small danger" onClick={remove}>Delete</button>
        </span>
      </div>
      {generation.status === 'failed' && generation.error && <p className="error-text" style={{ margin: '12px 0 0' }}>{generation.error}</p>}
      {open && (
        <table className="plain" style={{ marginTop: 16 }}>
          <thead>
            <tr>
              <th>Section</th>
              <th>Bars</th>
              <th>What it asks for</th>
              <th>Difficulty</th>
              <th>Status</th>
              <th>Next review</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sections.map((s) => (
              <tr key={s.id}>
                <td className="display" style={{ fontSize: 18 }}>{s.id}</td>
                <td className="muted">{s.first_bar}–{s.last_bar}</td>
                <td className="muted" style={{ maxWidth: 360 }}>{s.title}</td>
                <td><Difficulty n={s.difficulty} /></td>
                <td><StatusBadge s={s} /></td>
                <td className="muted">{s.next_review ?? '–'}</td>
                <td style={{ textAlign: 'right' }}>
                  {s.status !== 'locked' && <a className="btn small" href={learnHref(piece.id, s.id)}>Learn</a>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}
