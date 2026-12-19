import { useRef, useState, type DragEvent } from 'react';
import { api, type LibraryEntry } from '../api';
import { ProgressLine } from '../course/AiPlan';
import { UploadDialog } from '../course/UploadDialog';
import { fmtDuration, fmtRelativeDay, generationLabel, nextSection } from '../format';
import { learnHref, pieceHref, playHref } from '../router';
import { BackButton, Empty, LoadError, SectionStrip, useLoad, usePoll } from '../ui';

export function LibraryScreen() {
  const { data, error, reload } = useLoad(api.library);
  const [pending, setPending] = useState<File[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const generating = !!data?.pieces.some((p) => generationLabel(p.generation).busy);
  usePoll(reload, 2000, generating); // quicker while a course is being written, so its progress moves

  // choosing files opens the dialog that asks how to write the course
  function upload(files: FileList | null) {
    if (!files?.length) return;
    setPending(Array.from(files));
    if (input.current) input.current.value = '';
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    upload(e.dataTransfer.files);
  }

  const uploadButton = (
    <>
      <input ref={input} type="file" accept=".mid,.midi,audio/midi" multiple hidden onChange={(e) => upload(e.target.files)} />
      <button className="btn primary" onClick={() => input.current?.click()}>
        Upload MIDI
      </button>
    </>
  );

  return (
    <div className="page" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      <BackButton fallback="#/" fallbackLabel="Home" />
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
        {data?.pieces.map((e) => <PieceCard key={e.piece.id} entry={e} />)}
      </div>
      <UploadDialog files={pending} onClose={() => setPending(null)} onDone={reload} />
    </div>
  );
}

function PieceCard({ entry }: { entry: LibraryEntry }) {
  const { piece, sections, counts, generation } = entry;
  const gen = generationLabel(generation);
  const next = nextSection(sections);
  const done = counts.mastered + counts.retained;
  const reviewsDue = sections.filter((s) => s.next_review && s.next_review <= new Date().toISOString().slice(0, 10)).length;
  return (
    <article className="panel piece-card" aria-label={piece.title}>
      <div className="pc-grid">
        <div style={{ minWidth: 0 }}>
          <h2 className="truncate">
            <a href={pieceHref(piece.id)} className="plain-link">
              {piece.title}
            </a>
          </h2>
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
        <div className="pc-actions">
          <a className="btn" href={playHref(piece.id)} title="Play the piece with the falling notes">
            <span aria-hidden="true">▶</span> Play
          </a>
          <a className="btn" href={pieceHref(piece.id)}>
            Course
          </a>
          <a className="btn primary" href={learnHref(piece.id, next?.id)}>
            {piece.last_played_at ? 'Continue' : 'Learn'}
          </a>
        </div>
      </div>
      <a className="pc-strip" href={pieceHref(piece.id)} aria-label={`${piece.title}: section map`}>
        <SectionStrip sections={sections} tall />
        <span className="small muted">
          {done} of {sections.length} sections mastered · {counts.learning} learning · {counts.locked} not started
        </span>
      </a>
      {gen.busy && (
        <a className="pc-progress plain-link" href={pieceHref(piece.id, 'plan')} title="See the AI plan's progress">
          <ProgressLine g={generation} />
        </a>
      )}
      {generation.status === 'failed' && generation.error && <p className="error-text" style={{ margin: '12px 0 0' }}>{generation.error}</p>}
    </article>
  );
}
