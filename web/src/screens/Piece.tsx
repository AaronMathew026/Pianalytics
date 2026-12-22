import { BookOpen, Check, ChevronDown, CircleCheck, Download, EllipsisVertical, Image, Pencil, Play, Star, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ClaudeInfo, type Generation, type GuideSection, type LessonPrefs, type SectionProgress, type TakeSummaryRow } from '../api';
import { AiPlanTab, isBusy, ProgressLine } from '../course/AiPlan';
import { CourseModelFields, FullCourseSteps, initialModels, trimModels } from '../course/CourseModels';
import { ModeDialog } from '../course/ModeDialog';
import { describePrefs } from '../course/PathPicker';
import { fmtDay, fmtDuration, fmtPercent, fmtRelativeDay, plural } from '../format';
import { useDataChanged } from '../fresh';
import { handsInFor, loadCourse, modeFor, nextOf, reviewDue, sectionMode, sectionSteps, type Course } from '../learn/course';
import { barsWord, lessonProgress, stepLabel, summaryText, type Step } from '../learn/steps';
import { IN_APP } from '../platform';
import { drillHref, learnHref, leaveTo, pieceHref, playHref, replaceRoute, type PieceTab } from '../router';
import { attempt, BackButton, Difficulty, LoadError, Loading, Menu, Modal, SectionStrip, StepMark, toast, useLoad, usePoll } from '../ui';
import { CoverArt, CoverEditor } from '../covers';
import { DeletePiece, EditPiece } from './Library';

/** One piece as a course: its sections in order, each with its lesson steps. */
export function PieceScreen({ piece, tab }: { piece: string; tab?: PieceTab }) {
  const { data, error, reload } = useLoad(() => loadCourse(piece), [piece]);
  useDataChanged(reload);
  if (error && !data)
    return (
      <div className="page">
        <BackButton fallback="#/library" fallbackLabel="Library" />
        <LoadError error={error} retry={reload} />
      </div>
    );
  if (!data) return <Loading />;
  return <CoursePage course={data} reload={reload} initialTab={tab} />;
}

function CoursePage({ course, reload, initialTab }: { course: Course; reload: () => void; initialTab?: PieceTab }) {
  const { entry, guide, lesson, score, takes } = course;
  const { piece, sections, counts } = entry;
  // the course's status, polled on its own (cheap) while Claude Code writes it, so the banner, the tab and the
  // progress card move together; the page's data is reloaded once, when the run ends
  const [generation, setGeneration] = useState(entry.generation);
  const wasBusy = useRef(isBusy(entry.generation));
  useEffect(() => {
    setGeneration(entry.generation);
    wasBusy.current = isBusy(entry.generation);
  }, [entry.generation]);
  const busy = isBusy(generation);
  usePoll(
    () =>
      void api.generation(piece.id).then(
        (g) => {
          setGeneration(g);
          if (wasBusy.current && !isBusy(g)) reload(); // the new course (or the failure) is in
          wasBusy.current = isBusy(g);
        },
        () => undefined,
      ),
    1500,
    busy,
  );
  const [tab, setTab] = useState<PieceTab>(initialTab ?? 'guide');
  const [ask, setAsk] = useState(false);
  const [editing, setEditing] = useState(false);
  const [covering, setCovering] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [modeOf, setModeOf] = useState<GuideSection | null>(null);
  function showTab(t: PieceTab) {
    setTab(t);
    replaceRoute(pieceHref(piece.id, t));
  }
  const handsIn = useMemo(() => handsInFor(score), [score]);
  const byId = new Map(sections.map((s) => [s.id, s]));
  const next = nextOf(entry);
  const [open, setOpen] = useState<Set<string>>(() => new Set(next ? [next.id] : []));
  const done = counts.mastered + counts.retained;
  const started = Object.values(lesson.sections).some((s) => s.done.length > 0);

  async function tick(g: GuideSection, known: boolean) {
    if (await attempt(() => api.setKnown(piece.id, g.id, known), 'Not saved')) {
      toast(known ? `Section ${g.id.slice(1)} is marked as known` : `Section ${g.id.slice(1)} is back in your course`, false, known ? { label: 'Undo', run: () => void tick(g, false) } : undefined);
      reload();
    }
  }
  const tabs: { id: PieceTab; label: string }[] = [
    { id: 'guide', label: 'Sections' },
    { id: 'plan', label: 'AI plan' },
  ];
  return (
    <div className="page">
      <BackButton fallback="#/library" fallbackLabel="Library" />
      <div className="page-head piece-head">
        <button type="button" className="piece-thumb" onClick={() => setCovering(true)} aria-label="Change the cover" title="Change the cover">
          <CoverArt piece={piece} />
        </button>
        <div className="grow">
          <h1 dir="auto">{piece.title}</h1>
          <p>
            {[
              piece.composer,
              piece.key,
              plural(piece.bars, 'bar'),
              fmtDuration(piece.duration_s),
              piece.bpm && `${Math.round(piece.bpm)} bpm`,
            ]
              .filter(Boolean)
              .join(', ')}
          </p>
          {piece.tags.length > 0 && (
            <div className="row wrap" style={{ marginTop: 8 }}>
              {piece.tags.map((t) => (
                <span key={t} className="badge">
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="row wrap">
          <button
            type="button"
            className="btn ghost icon star"
            aria-pressed={piece.favourite}
            aria-label="Favourite"
            onClick={async () => (await attempt(() => api.patchPiece(piece.id, { favourite: !piece.favourite }), 'Not saved')) && reload()}
          >
            <Star />
          </button>
          <Menu label="More" icon={EllipsisVertical}>
            <button type="button" onClick={() => setEditing(true)}>
              <Pencil aria-hidden="true" /> Edit details
            </button>
            <button type="button" onClick={() => setCovering(true)}>
              <Image aria-hidden="true" /> Change the cover
            </button>
            {!IN_APP && (
              <a href={`/api/pieces/${piece.id}/midi`} download>
                <Download aria-hidden="true" /> Download the MIDI file
              </a>
            )}
            <button type="button" className="bad-text" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden="true" /> Delete
            </button>
          </Menu>
          <a className="btn large" href={playHref(piece.id)}>
            <Play aria-hidden="true" /> Listen
          </a>
          {next && (
            <a className="btn primary large" href={learnHref(piece.id, next.id)}>
              {reviewDue(next) ? 'Review' : started ? 'Continue' : 'Start'} section {next.id.slice(1)}
            </a>
          )}
        </div>
      </div>

      <SectionStrip sections={sections} tall />
      <p className="small muted" style={{ margin: '8px 0 24px' }}>
        {done} of {plural(sections.length, 'section')} mastered. Two clean runs at full tempo, on different days, master a section.
      </p>

      <CourseBanner generation={generation} createdAt={guide.generator.created_at} onBuild={() => setAsk(true)} onShowProgress={tab === 'plan' ? undefined : () => showTab('plan')} />

      <div className="tabs" role="tablist" aria-label="Course views">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-controls={`panel-${t.id}`}
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => showTab(t.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              const other = tabs[1 - tabs.findIndex((x) => x.id === tab)].id;
              showTab(other);
              document.getElementById(`tab-${other}`)?.focus();
            }}
          >
            {t.label}
            {t.id === 'plan' && busy && <span className="badge accent">{Math.round((generation.progress?.fraction ?? 0) * 100)}%</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'plan' ? (
          <AiPlanTab pieceId={piece.id} generation={generation} onBuild={() => setAsk(true)} />
        ) : (
          <div className="section-list">
            {guide.sections.map((g) => (
              <SectionCard
                key={g.id}
                pieceId={piece.id}
                guide={g}
                progress={byId.get(g.id)}
                steps={sectionSteps(g, byId.get(g.id), modeFor(lesson, g.id), handsIn)}
                done={lesson.sections[g.id]?.done ?? []}
                mode={sectionMode(lesson, g.id) ?? modeFor(lesson, g.id)}
                known={Boolean(lesson.sections[g.id]?.known_on)}
                onTick={(known) => void tick(g, known)}
                onChangeMode={() => setModeOf(g)}
                current={next?.id === g.id}
                open={open.has(g.id)}
                takes={takes.filter((t) => t.section_id === g.id)}
                onToggle={() =>
                  setOpen((o) => {
                    const n = new Set(o);
                    if (!n.delete(g.id)) n.add(g.id);
                    return n;
                  })
                }
              />
            ))}
          </div>
        )}
      </div>
      <FullCourseDialog open={ask} pieceId={piece.id} rebuild={generation.generator === 'model'} onClose={() => setAsk(false)} onQueued={() => (reload(), showTab('plan'))} />
      <ModeDialog open={modeOf !== null} pieceId={piece.id} section={modeOf} initial={modeFor(lesson, modeOf?.id ?? '')} onClose={() => setModeOf(null)} onSaved={reload} />
      <CoverEditor piece={covering ? piece : null} onClose={() => setCovering(false)} />
      <EditPiece piece={editing ? piece : null} tags={[]} onClose={() => setEditing(false)} onSaved={reload} />
      <DeletePiece
        piece={deleting ? piece : null}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          setDeleting(false);
          if (!(await attempt(() => api.deletePiece(piece.id), 'Not deleted'))) return;
          toast(`Deleted ${piece.title}`);
          leaveTo('#/library');
        }}
      />
    </div>
  );
}

function SectionCard(props: {
  pieceId: string;
  guide: GuideSection;
  progress: SectionProgress | undefined;
  steps: Step[];
  done: string[];
  mode: LessonPrefs;
  known: boolean;
  onTick: (known: boolean) => void;
  onChangeMode: () => void;
  current: boolean;
  open: boolean;
  takes: TakeSummaryRow[];
  onToggle: () => void;
}) {
  const { pieceId, guide: g, progress: p, steps, done, mode, known, onTick, onChangeMode, current, open, takes, onToggle } = props;
  const n = g.id.slice(1);
  const lp = lessonProgress(steps, done);
  const status = p?.status ?? 'locked';
  const mastered = status === 'mastered' || status === 'retained';
  const due = p ? reviewDue(p) : false;
  return (
    <article className={`section-card${current ? ' current' : ''}${open ? ' open' : ''}`} aria-label={`Section ${n}`}>
      <div className="sc-head">
        <span className={`sc-num ${status}`}>{mastered ? <Check aria-label="Mastered" /> : n}</span>
        <button type="button" className="sc-main" onClick={onToggle} aria-expanded={open}>
          <span className="sc-title">
            <b>{barsWord(g.first_bar, g.last_bar)}</b>
            <Difficulty n={g.difficulty} />
            <ChevronDown aria-hidden="true" />
          </span>
          <span className="small muted">{summaryText(g.summary)}</span>
          <span className="small faint">
            {known ? 'Marked as known' : statusLine(p, due)}
            {!known && lp.done > 0 && `, ${lp.done} of ${plural(lp.total, 'step')} done`}
          </span>
        </button>
        <a className={`btn small${current ? ' primary' : ''}`} href={due ? drillHref(pieceId, { first: g.first_bar, last: g.last_bar, hands: 'both', tempo: 100 }, g.id) : learnHref(pieceId, g.id)}>
          {due ? 'Review' : lp.finished || mastered ? 'Practise' : lp.done > 0 ? 'Continue' : 'Start'}
        </a>
      </div>
      {open && (
        <div className="sc-body">
          <div className="sc-row">
            <span>
              <span className="muted">How you learn it:</span> {describePrefs(mode)}
            </span>
            <button type="button" className="btn ghost small" onClick={onChangeMode}>
              Change
            </button>
          </div>
          {(known || !mastered) && (
            <div className="sc-row">
              <span className="muted">{known ? 'Marked as known, so it counts as finished.' : 'Already play these bars well?'}</span>
              <button type="button" className="btn ghost small" onClick={() => onTick(!known)}>
                {known ? 'Learn it after all' : 'Mark as known'}
              </button>
            </div>
          )}
          <ol className="step-list" style={{ marginTop: 8 }}>
            {steps
              .filter((s) => s.kind === 'notes' || s.kind === 'time')
              .map((s, i) => {
                const ok = done.includes(s.id);
                return (
                  <li key={s.id}>
                    <a href={learnHref(pieceId, g.id, s.id)} className={ok ? 'done' : ''}>
                      <StepMark done={ok} n={i + 1} />
                      <span>{stepLabel(s)}</span>
                    </a>
                  </li>
                );
              })}
          </ol>
          {takes.length > 0 && (
            <>
              <h3 style={{ margin: '16px 0 4px' }}>Recent takes</h3>
              <ul className="list">
                {takes
                  .slice(-3)
                  .reverse()
                  .map((t) => (
                    <li key={t.id} className="sc-row">
                      <span className="tabular">
                        {fmtPercent(t.note_accuracy)} of the notes, {barsWord(t.first_bar, t.last_bar).toLowerCase()} at {t.tempo_percent}%{t.clean && <span className="good-text"> clean</span>}
                      </span>
                      <a className="muted" href={playHref(pieceId, { take: t.id })}>
                        Watch, {fmtRelativeDay(t.day)}
                      </a>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </div>
      )}
    </article>
  );
}

function statusLine(p: SectionProgress | undefined, due: boolean): string {
  if (!p || p.status === 'locked') return 'Opens after a clean run of the section before, or start it now';
  if (due) return 'Due for review today';
  if (p.status === 'retained') return 'Mastered, and kept through its reviews';
  if (p.status === 'mastered') return p.next_review ? `Mastered, next review ${fmtDay(p.next_review)}` : 'Mastered';
  return `Whole section at ${p.rung}%${p.rung === 100 && p.clean_days.length ? `, ${p.clean_days.length} of 2 clean days` : ''}`;
}

function CourseBanner({ generation: g, createdAt, onBuild, onShowProgress }: { generation: Generation; createdAt: string; onBuild: () => void; onShowProgress?: () => void }) {
  const full = g.generator === 'model';
  if (isBusy(g))
    return (
      <div className="course-banner" role="status">
        <span className="dot pulse" />
        <div>
          <b>{g.status === 'pending' ? 'The Full AI course is queued' : g.step === 'plan' ? 'Claude Code is planning the course' : 'Claude Code is writing the course'}</b>
          <ProgressLine g={g} />
        </div>
        {onShowProgress && (
          <button type="button" className="btn ghost small" onClick={onShowProgress}>
            See progress
          </button>
        )}
      </div>
    );
  // nothing to say about a plain quick guide where there is no Claude Code: it is simply the course
  if (!full && !g.claude_available && g.status !== 'failed') return null;
  return (
    <div className="course-banner">
      {full ? <CircleCheck className="good-text" aria-hidden="true" /> : <BookOpen className="muted" aria-hidden="true" />}
      <div>
        <b>{full ? 'Full AI course' : 'Quick guide'}</b>{' '}
        <span className="muted">{full ? `written by ${g.model ?? 'Claude'}, ${fmtRelativeDay(createdAt)}` : 'made on this device from the notes. Claude Code can write a fuller course.'}</span>
        {g.status === 'failed' && <div className="bad-text small">The last run failed: {g.error}</div>}
      </div>
      {g.claude_available && (
        <button type="button" className="btn ghost small" onClick={onBuild}>
          {full ? 'Write it again' : 'Full AI course'}
        </button>
      )}
    </div>
  );
}

function FullCourseDialog({ open, pieceId, rebuild, onClose, onQueued }: { open: boolean; pieceId: string; rebuild: boolean; onClose: () => void; onQueued: () => void }) {
  const [claude, setClaude] = useState<ClaudeInfo | null>(null);
  const [models, setModels] = useState(initialModels(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    let live = true;
    api.claude().then(
      (c) => live && (setClaude(c), setModels(initialModels(c))),
      (e: Error) => live && setError(e.message),
    );
    return () => void (live = false);
  }, [open]);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.buildFullCourse(pieceId, trimModels(models));
      if (r.course === 'queued' || r.course === 'already queued') {
        onQueued();
        onClose();
      } else setError('Claude Code is not available on this computer.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Claude Code could not be started');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={rebuild ? 'Write the course again' : 'Full AI course'} wide>
      <p className="muted">Claude Code writes the course in two steps, in the background, while you keep practising.</p>
      <FullCourseSteps />
      <p className="small faint">
        Both runs are billed to your Claude account. Your progress stays if the sections come out the same. If the piece is divided differently, section progress
        starts again.
      </p>
      {claude && <CourseModelFields value={models} onChange={setModels} />}
      {error && (
        <p className="bad-text" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={go} disabled={busy || !claude}>
          {busy ? 'Starting' : 'Write the course'}
        </button>
      </div>
    </Modal>
  );
}
