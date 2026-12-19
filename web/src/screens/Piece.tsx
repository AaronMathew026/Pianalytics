import { useEffect, useMemo, useState } from 'react';
import { api, type Generation, type GuideSection, type LessonPrefs, type SectionProgress, type TakeSummaryRow } from '../api';
import { describePrefs, PathPicker } from '../course/PathPicker';
import { MODEL_SUGGESTIONS } from '../course/UploadDialog';
import { fmtDuration, fmtPercent, fmtRelativeDay } from '../format';
import { continueSection, handsInFor, loadCourse, reviewDue, sectionSteps, type Course } from '../learn/course';
import { DEFAULT_PREFS, lessonProgress, stepLabel, type Step } from '../learn/steps';
import { learnHref, navigate, playHref } from '../router';
import { BackButton, Difficulty, Empty, LoadError, Modal, SectionStrip, toast, useLoad, usePoll } from '../ui';

/** One piece as a course: its sections in order, each with its lesson steps, like a week of topics. */
export function PieceScreen({ piece }: { piece: string }) {
  const { data, error, reload } = useLoad(() => loadCourse(piece), [piece]);
  const busy = !!data && (data.entry.generation.status === 'pending' || data.entry.generation.status === 'running');
  usePoll(reload, 4000, busy);
  if (error)
    return (
      <div className="page">
        <BackButton fallback="#/library" fallbackLabel="Library" />
        {error.includes('no such piece') ? (
          <Empty title="That piece is not in your library" action={<a className="btn primary" href="#/library">Open the Library</a>}>
            It may have been deleted.
          </Empty>
        ) : (
          <LoadError error={error} retry={reload} />
        )}
      </div>
    );
  if (!data) return <div className="page" aria-busy="true" />;
  return <CoursePage course={data} reload={reload} />;
}

function CoursePage({ course, reload }: { course: Course; reload: () => void }) {
  const { entry, guide, lesson, score, takes } = course;
  const { piece, sections, counts, generation } = entry;
  const handsIn = useMemo(() => handsInFor(score), [score]);
  const prefs = lesson.prefs ?? DEFAULT_PREFS;
  const byId = new Map(sections.map((s) => [s.id, s]));
  const stepsOf = (id: string) => sectionSteps(guide.sections.find((g) => g.id === id)!, byId.get(id), lesson.prefs, handsIn);
  const next = continueSection(sections, lesson, stepsOf);
  const [open, setOpen] = useState<Set<string>>(() => new Set(next ? [next.id] : []));
  const [pathOpen, setPathOpen] = useState(false);
  const done = counts.mastered + counts.retained;
  const anyStarted = Object.keys(lesson.sections).length > 0;

  async function remove() {
    if (!window.confirm(`Delete "${piece.title}" and all its progress and takes? This cannot be undone.`)) return;
    try {
      await api.deletePiece(piece.id);
      toast(`Deleted "${piece.title}"`);
      navigate('#/library');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'delete failed', true);
    }
  }

  return (
    <div className="page course">
      <BackButton fallback="#/library" fallbackLabel="Library" />
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <nav className="crumbs eyebrow" aria-label="Breadcrumb">
            <a href="#/library">Library</a> <span aria-hidden="true">/</span> <span>Course</span>
          </nav>
          <h1 className="truncate">{piece.title}</h1>
          <p>
            {sections.length} sections · {piece.bars} bars · {piece.key ?? 'key unknown'} · {piece.bpm ? `${Math.round(piece.bpm)} bpm` : 'tempo unknown'} ·{' '}
            {fmtDuration(piece.duration_s)} · {done} mastered
          </p>
        </div>
      </div>
      <div className="course-actions">
        {next && (
          <a className="btn primary" href={learnHref(piece.id, next.id)}>
            <span aria-hidden="true">▶</span> {anyStarted ? 'Continue' : 'Start'} {reviewDue(next) ? 'review of' : ''} section {next.id.slice(1)} · bars {next.first_bar}–{next.last_bar}
          </a>
        )}
        <a className="btn" href={playHref(piece.id)}>
          <span aria-hidden="true">♪</span> Play the piece
        </a>
        <a className="btn" href="#/recap">
          Recap
        </a>
      </div>

      <CourseBanner pieceId={piece.id} generation={generation} createdAt={guide.generator.created_at} onChanged={reload} />

      <section className="path-row" aria-label="How you learn this piece">
        <div>
          <span className="small faint">How you learn this piece</span>
          <div>{lesson.prefs ? describePrefs(prefs) : 'Not chosen yet: you will be asked when you start'}</div>
        </div>
        <button type="button" className="btn small" onClick={() => setPathOpen(true)}>
          Change
        </button>
      </section>

      <div className="panel-head" style={{ marginTop: 28 }}>
        <h2>Sections</h2>
        <div style={{ flex: 1, maxWidth: 420 }}>
          <SectionStrip sections={sections} />
        </div>
      </div>
      <div className="section-list">
        {guide.sections.map((g, i) => {
          const p = byId.get(g.id);
          const steps = stepsOf(g.id);
          return (
            <SectionCard
              key={g.id}
              n={i + 1}
              pieceId={piece.id}
              guide={g}
              progress={p}
              steps={steps}
              done={lesson.sections[g.id]?.done ?? []}
              current={next?.id === g.id}
              open={open.has(g.id)}
              takes={takes.filter((t) => t.section_id === g.id)}
              onToggle={() =>
                setOpen((o) => {
                  const n = new Set(o);
                  if (n.has(g.id)) n.delete(g.id);
                  else n.add(g.id);
                  return n;
                })
              }
            />
          );
        })}
      </div>
      <div style={{ marginTop: 32, display: 'flex', justifyContent: 'flex-end' }}>
        <button className="btn ghost small danger" onClick={remove}>
          Delete this piece
        </button>
      </div>
      <PathDialog open={pathOpen} pieceId={piece.id} initial={prefs} onClose={() => setPathOpen(false)} onSaved={reload} />
    </div>
  );
}

function SectionCard(props: {
  n: number;
  pieceId: string;
  guide: GuideSection;
  progress: SectionProgress | undefined;
  steps: Step[];
  done: string[];
  current: boolean;
  open: boolean;
  takes: TakeSummaryRow[];
  onToggle: () => void;
}) {
  const { n, pieceId, guide: g, progress: p, steps, done, current, open, takes, onToggle } = props;
  const lp = lessonProgress(steps, done);
  const status = p?.status ?? 'locked';
  const mastered = status === 'mastered' || status === 'retained';
  const due = p ? reviewDue(p) : false;
  const action = due ? 'Review' : lp.finished || mastered ? 'Practise again' : lp.done > 0 || done.includes('intro') ? 'Continue' : 'Start';
  return (
    <article className={`section-card${current ? ' current' : ''}${open ? ' open' : ''}`} aria-label={`Section ${n}`}>
      <div className="sc-head">
        <span className={`sc-num ${status}`} aria-hidden="true">
          {mastered ? '✓' : n}
        </span>
        <button type="button" className="sc-main" onClick={onToggle} aria-expanded={open}>
          <span className="sc-title">
            <b>{g.first_bar === g.last_bar ? `Bar ${g.first_bar}` : `Bars ${g.first_bar}–${g.last_bar}`}</b>
            <Difficulty n={g.difficulty} />
            <span className="chev" aria-hidden="true">
              {open ? '▴' : '▾'}
            </span>
          </span>
          <span className="small muted">{g.summary}</span>
          <span className="small faint">
            {statusLine(p, due)} · {lp.done} of {lp.total} steps
          </span>
        </button>
        <div className="sc-actions">
          <a className={`btn small${current ? ' primary' : ''}`} href={learnHref(pieceId, g.id)}>
            {action}
          </a>
        </div>
      </div>
      {open && (
        <div className="sc-body">
          <ol className="step-list">
            {steps
              .filter((s) => s.kind !== 'done')
              .map((s, i) => {
                const isDone = done.includes(s.id);
                return (
                  <li key={s.id}>
                    <a href={learnHref(pieceId, g.id, s.id)} className={isDone ? 'done' : ''}>
                      <span className="step-mark" aria-label={isDone ? 'done' : undefined}>
                        {isDone ? '✓' : i + 1}
                      </span>
                      <span>{stepLabel(s)}</span>
                      {s.kind !== 'intro' && <span className={`step-kind ${s.kind}`}>{s.kind === 'notes' ? 'note by note' : 'in time'}</span>}
                      <span className="faint" aria-hidden="true">
                        ›
                      </span>
                    </a>
                  </li>
                );
              })}
          </ol>
          {takes.length > 0 && (
            <div className="sc-takes">
              <span className="small faint">Recent takes</span>
              {takes
                .slice(-3)
                .reverse()
                .map((t) => (
                  <a key={t.id} className="take-chip" href={playHref(pieceId, { take: t.id })} title="Replay this take over the score">
                    {fmtPercent(t.note_accuracy)} · bars {t.first_bar}–{t.last_bar} · {t.tempo_percent}% · {fmtRelativeDay(t.day)}
                    {t.clean && <span className="badge sage">clean</span>}
                  </a>
                ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function statusLine(p: SectionProgress | undefined, due: boolean): string {
  if (!p || p.status === 'locked') return 'Opens after a clean run of the section before (you can start it anyway)';
  if (due) return 'Review due today';
  if (p.status === 'retained') return 'Retained';
  if (p.status === 'mastered') return p.next_review ? `Mastered · next review ${p.next_review}` : 'Mastered';
  const days = p.clean_days.length;
  return `Learning · whole section at ${p.rung}%${p.rung === 100 && days ? ` · ${days} of 2 clean days` : ''}`;
}

function CourseBanner({ pieceId, generation: g, createdAt, onChanged }: { pieceId: string; generation: Generation; createdAt: string; onChanged: () => void }) {
  const [ask, setAsk] = useState(false);
  const busy = g.status === 'pending' || g.status === 'running';
  let body;
  if (busy)
    body = (
      <>
        <span className="dot pulse" />
        <div>
          <b>Claude Code is writing this course</b>
          {g.routed_model ? ` with ${g.routed_model}` : ''}.{' '}
          <span className="muted">
            The quick guide is ready, so you can start now. The sections may change when Claude's course arrives.
          </span>
        </div>
      </>
    );
  else if (g.generator === 'model')
    body = (
      <>
        <span className="banner-mark sage">✓</span>
        <div>
          <b>Written by Claude Code</b>
          {g.model ? ` (${g.model})` : ''} · {fmtRelativeDay(createdAt)}
          {g.status === 'failed' && <div className="error-text small">A later rewrite failed: {g.error}</div>}
        </div>
        {g.claude_available && (
          <button type="button" className="btn ghost small" onClick={() => setAsk(true)}>
            Rewrite with Claude
          </button>
        )}
      </>
    );
  else
    body = (
      <>
        <span className="banner-mark">♩</span>
        <div>
          <b>Quick guide</b> <span className="muted">· built on this computer from the notes, without AI.</span>
          {g.status === 'failed' && <div className="error-text small">Claude Code could not write it: {g.error}</div>}
          {!g.claude_available && (
            <div className="small faint">To have Claude Code write the course, install Claude Code and sign in, then restart Pianalytics.</div>
          )}
        </div>
        {g.claude_available && (
          <button type="button" className="btn small primary" onClick={() => setAsk(true)}>
            {g.status === 'failed' ? 'Try Claude again' : 'Ask Claude Code to write it'}
          </button>
        )}
      </>
    );
  return (
    <>
      <div className={`course-banner${busy ? ' busy' : ''}`} role="status">
        {body}
      </div>
      <ClaudeDialog open={ask} pieceId={pieceId} rewrite={g.generator === 'model'} onClose={() => setAsk(false)} onQueued={onChanged} />
    </>
  );
}

function ClaudeDialog({ open, pieceId, rewrite, onClose, onQueued }: { open: boolean; pieceId: string; rewrite: boolean; onClose: () => void; onQueued: () => void }) {
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      const r = await api.writeWithClaude(pieceId, model.trim() || undefined);
      toast(r.model === 'queued' || r.model === 'already queued' ? 'Claude Code is writing the course' : 'Claude Code is not available', r.model === 'unavailable');
      onQueued();
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not start Claude Code', true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={rewrite ? 'Rewrite the course with Claude Code' : 'Ask Claude Code to write the course'}>
      <p className="muted">
        Claude reads every bar. It splits the piece at real phrase endings and names the hard spots. It writes fingering and drills, plus a tip
        for every mini-section. This takes a minute or two in the background, and you can keep practising meanwhile. The run is billed to your
        Claude account. {rewrite ? '' : 'Your progress stays if the sections come out the same; if Claude splits the piece differently, the section progress starts again.'}
      </p>
      <label className="field" style={{ maxWidth: 320 }}>
        <span>Model</span>
        <input className="input" list="model-suggestions-2" placeholder="Claude Code's default" value={model} spellCheck={false} onChange={(e) => setModel(e.target.value)} />
        <datalist id="model-suggestions-2">
          {MODEL_SUGGESTIONS.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </label>
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={go} disabled={busy}>
          {busy ? 'Starting…' : 'Ask Claude'}
        </button>
      </div>
    </Modal>
  );
}

export function PathDialog({ open, pieceId, initial, onClose, onSaved }: { open: boolean; pieceId: string; initial: LessonPrefs; onClose: () => void; onSaved: (p: LessonPrefs) => void }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setDraft(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  async function save() {
    setBusy(true);
    try {
      await api.saveLessonPrefs(pieceId, draft);
      onSaved(draft);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not save', true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="How do you want to learn this piece?" wide>
      {open && <PathPickerWithReset initial={initial} onChange={setDraft} />}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={save} disabled={busy}>
          Save
        </button>
      </div>
    </Modal>
  );
}

/** Starts from `initial` each time it is mounted (the dialog mounts it on open). */
function PathPickerWithReset({ initial, onChange }: { initial: LessonPrefs; onChange: (p: LessonPrefs) => void }) {
  const [v, setV] = useState(initial);
  return (
    <PathPicker
      value={v}
      onChange={(p) => {
        setV(p);
        onChange(p);
      }}
    />
  );
}
