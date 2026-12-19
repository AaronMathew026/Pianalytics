import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ClaudeInfo, type Generation, type GuideSection, type LessonPrefs, type LessonState, type SectionProgress, type TakeSummaryRow } from '../api';
import { IN_APP } from '../platform';
import { CourseModelFields, FullCourseSteps, initialModels, trimModels } from '../course/CourseModels';
import { describePrefs, PathPicker } from '../course/PathPicker';
import { fmtDuration, fmtPercent, fmtRelativeDay } from '../format';
import { continueSection, handsInFor, loadCourse, modeFor, reviewDue, sectionMode, sectionSteps, type Course } from '../learn/course';
import { lessonProgress, stepLabel, type Step } from '../learn/steps';
import { learnHref, navigate, pieceHref, playHref, type PieceTab } from '../router';
import { AiPlanTab, isBusy, ProgressLine } from '../course/AiPlan';
import { BackButton, Difficulty, Empty, LoadError, Modal, SectionStrip, toast, useLoad, usePoll } from '../ui';

/** One piece as a course: its sections in order, each with its lesson steps, like a week of topics. */
export function PieceScreen({ piece, tab }: { piece: string; tab?: PieceTab }) {
  const { data, error, reload } = useLoad(() => loadCourse(piece), [piece]);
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
  return <CoursePage course={data} reload={reload} initialTab={tab} />;
}

function CoursePage({ course, reload, initialTab }: { course: Course; reload: () => void; initialTab?: PieceTab }) {
  const { entry, guide, lesson, score, takes } = course;
  const { piece, sections, counts } = entry;
  // the course's status, polled on its own (cheap) every 1.5 s while Claude Code writes it, so the banner, the tab
  // and the progress card move together; the page's data is reloaded once, when the run ends
  const [generation, setGeneration] = useState(entry.generation);
  const wasBusy = useRef(isBusy(entry.generation));
  useEffect(() => {
    setGeneration(entry.generation);
    wasBusy.current = isBusy(entry.generation);
  }, [entry.generation]);
  const busy = isBusy(generation);
  usePoll(
    () =>
      api.generation(piece.id).then(
        (next) => {
          setGeneration(next);
          if (wasBusy.current && !isBusy(next)) reload(); // the new course (or the failure) is in
          wasBusy.current = isBusy(next);
        },
        () => undefined,
      ),
    1500,
    busy,
  );
  // a course being written opens on its progress; a link can ask for either tab
  const [tab, setTab] = useState<PieceTab>(initialTab ?? (busy ? 'plan' : 'guide'));
  const [ask, setAsk] = useState(false);
  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);
  function showTab(t: PieceTab) {
    setTab(t);
    window.history.replaceState(null, '', pieceHref(piece.id, t)); // keep the tab on reload, without a new history entry
  }
  const handsIn = useMemo(() => handsInFor(score), [score]);
  const byId = new Map(sections.map((s) => [s.id, s]));
  const stepsOf = (id: string) => sectionSteps(guide.sections.find((g) => g.id === id)!, byId.get(id), modeFor(lesson, id), handsIn);
  const next = continueSection(sections, lesson, stepsOf);
  const [open, setOpen] = useState<Set<string>>(() => new Set(next ? [next.id] : []));
  const [modeOf, setModeOf] = useState<GuideSection | null>(null);
  const done = counts.mastered + counts.retained;
  const anyStarted = Object.keys(lesson.sections).length > 0;

  async function tick(g: GuideSection, n: number, known: boolean) {
    try {
      await api.setKnown(piece.id, g.id, known);
      toast(known ? `Section ${n} ticked as complete` : `Section ${n} is back in your course`);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not save', true);
    }
  }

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
            {fmtDuration(piece.duration_s)} · {done} complete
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

      <CourseBanner generation={generation} createdAt={guide.generator.created_at} onBuild={() => setAsk(true)} onShowProgress={() => showTab('plan')} />
      <FullCourseDialog
        open={ask}
        pieceId={piece.id}
        rebuild={generation.generator === 'model'}
        onClose={() => setAsk(false)}
        onQueued={() => {
          reload();
          showTab('plan');
        }}
      />

      <div className="tabs" role="tablist" aria-label="Course views">
        <button type="button" role="tab" id="tab-guide" aria-controls="panel-guide" aria-selected={tab === 'guide'} className={tab === 'guide' ? 'on' : ''} onClick={() => showTab('guide')}>
          {generation.generator === 'model' ? 'Full AI course' : 'Quick guide'}
        </button>
        <button type="button" role="tab" id="tab-plan" aria-controls="panel-plan" aria-selected={tab === 'plan'} className={tab === 'plan' ? 'on' : ''} onClick={() => showTab('plan')}>
          AI plan
          {busy && (
            <span className="badge brass tab-badge">
              <span className="dot pulse" />
              {Math.round((generation.progress?.fraction ?? 0) * 100)}%
            </span>
          )}
        </button>
      </div>

      {tab === 'plan' ? (
        <div role="tabpanel" id="panel-plan" aria-labelledby="tab-plan">
          <AiPlanTab pieceId={piece.id} generation={generation} onBuild={() => setAsk(true)} />
        </div>
      ) : (
        <div role="tabpanel" id="panel-guide" aria-labelledby="tab-guide">
          <div className="panel-head" style={{ marginTop: 20 }}>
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
                  mode={sectionMode(lesson, g.id)}
                  known={Boolean(lesson.sections[g.id]?.known_on)}
                  onTick={(known) => void tick(g, i + 1, known)}
                  onChangeMode={() => setModeOf(g)}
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
        </div>
      )}
      <div style={{ marginTop: 32, display: 'flex', justifyContent: 'flex-end' }}>
        <button className="btn ghost small danger" onClick={remove}>
          Delete this piece
        </button>
      </div>
      <ModeDialog
        open={modeOf !== null}
        pieceId={piece.id}
        section={modeOf}
        initial={modeOf ? modeFor(lesson, modeOf.id) : modeFor(lesson, '')}
        onClose={() => setModeOf(null)}
        onSaved={reload}
      />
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
  mode: LessonPrefs | null;
  known: boolean;
  onTick: (known: boolean) => void;
  onChangeMode: () => void;
  current: boolean;
  open: boolean;
  takes: TakeSummaryRow[];
  onToggle: () => void;
}) {
  const { n, pieceId, guide: g, progress: p, steps, done, mode, known, onTick, onChangeMode, current, open, takes, onToggle } = props;
  const lp = lessonProgress(steps, done);
  const status = p?.status ?? 'locked';
  const mastered = status === 'mastered' || status === 'retained';
  const due = p ? reviewDue(p) : false;
  const action = due ? 'Review' : lp.finished || mastered ? 'Practise again' : lp.done > 0 || done.includes('intro') ? 'Continue' : 'Start';
  return (
    <article className={`section-card${current ? ' current' : ''}${open ? ' open' : ''}`} aria-label={`Section ${n}`}>
      <div className="sc-head">
        <button
          type="button"
          role="checkbox"
          aria-checked={mastered}
          aria-label={known ? `Untick section ${n}` : mastered ? `Section ${n} mastered` : `Tick section ${n} as already complete`}
          className={`sc-num tick ${status}${known ? ' known' : ''}`}
          disabled={mastered && !known}
          onClick={() => onTick(!known)}
          title={known ? 'Ticked as already complete: click to untick and learn it' : mastered ? 'Mastered by playing it' : 'Already know this section? Tick it as complete'}
        >
          <span className="n">{mastered ? '✓' : n}</span>
          <span className="ck" aria-hidden="true">
            ✓
          </span>
        </button>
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
            {known ? 'Ticked as already complete' : `${statusLine(p, due)} · ${lp.done} of ${lp.total} steps`}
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
          <div className="sc-mode">
            <span className="small">
              <span className="faint">Teaching mode · </span>
              {mode ? describePrefs(mode) : <span className="muted">not chosen yet: you choose it when you open this section</span>}
            </span>
            <button type="button" className="btn ghost small" onClick={onChangeMode}>
              {mode ? 'Change' : 'Choose'}
            </button>
          </div>
          {(known || !mastered) && (
            <div className="sc-known">
              <span className="small faint">
                {known ? 'You ticked this section as already complete: it counts as finished and the next one is open.' : 'Already play this section well?'}
              </span>
              <button type="button" className="btn ghost small" onClick={() => onTick(!known)}>
                {known ? 'Untick and learn it' : '✓ Tick as complete'}
              </button>
            </div>
          )}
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

function CourseBanner({ generation: g, createdAt, onBuild, onShowProgress }: { generation: Generation; createdAt: string; onBuild: () => void; onShowProgress: () => void }) {
  const busy = g.status === 'pending' || g.status === 'running';
  const full = g.generator === 'model';
  let body;
  if (busy)
    body = (
      <>
        <span className="dot pulse" />
        <div>
          <b>
            {g.status === 'pending'
              ? 'The Full AI course is queued'
              : g.step === 'plan'
                ? 'Step 1 of 2: Claude Code is planning the course'
                : 'Step 2 of 2: Claude Code is writing the course from its plan'}
          </b>
          {g.step === 'plan' && g.routed_plan_model ? ` with ${g.routed_plan_model}` : ''}
          {g.step === 'generate' && g.routed_model ? ` with ${g.routed_model}` : ''}.{' '}
          <span className="muted">
            {full ? 'The current course stays in use until the new one arrives.' : 'The quick guide is ready, so you can start now. The sections may change when the full course arrives.'}
          </span>
          <ProgressLine g={g} />
        </div>
        <button type="button" className="btn ghost small" onClick={onShowProgress}>
          See progress
        </button>
      </>
    );
  else if (full)
    body = (
      <>
        <span className="banner-mark sage">✓</span>
        <div>
          <b>Full AI course</b>
          <span className="muted">
            {' '}
            · {g.plan?.generator === 'model' ? `planned by ${g.plan.model ?? 'Claude'}, ` : 'rule-based plan, '}written by {g.model ?? 'Claude'} · {fmtRelativeDay(createdAt)}
          </span>
          {g.plan?.status === 'failed' && <div className="small faint">The planning step failed, so the course was written from the rule-based plan.</div>}
          {g.status === 'failed' && <div className="error-text small">A later rebuild failed: {g.error}</div>}
        </div>
        {g.claude_available && (
          <button type="button" className="btn ghost small" onClick={onBuild}>
            Rebuild
          </button>
        )}
      </>
    );
  else
    body = (
      <>
        <span className="banner-mark">♩</span>
        <div>
          <b>Quick guide</b> <span className="muted">· a fast, rough guide built on this device from the notes, with no AI.</span>
          {g.status === 'failed' && <div className="error-text small">The Full AI course could not be built: {g.error}</div>}
          {!g.claude_available && (
            <div className="small faint">
              {IN_APP ? 'The Full AI course needs Claude Code, which runs on a computer.' : 'For the Full AI course, install Claude Code and sign in, then restart Pianalytics.'}
            </div>
          )}
        </div>
        {g.claude_available && (
          <button type="button" className="btn small primary" onClick={onBuild}>
            {g.status === 'failed' ? 'Try the Full AI course again' : 'Build the Full AI course'}
          </button>
        )}
      </>
    );
  return (
    <div className={`course-banner${busy ? ' busy' : ''}`} role="status">
      {body}
    </div>
  );
}

function FullCourseDialog({ open, pieceId, rebuild, onClose, onQueued }: { open: boolean; pieceId: string; rebuild: boolean; onClose: () => void; onQueued: () => void }) {
  const [claude, setClaude] = useState<ClaudeInfo | null>(null);
  const [models, setModels] = useState(initialModels(null));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    api.claude().then(
      (c) => live && (setClaude(c), setModels(initialModels(c))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [open]);
  async function go() {
    setBusy(true);
    try {
      const r = await api.buildFullCourse(pieceId, trimModels(models));
      const started = r.course === 'queued' || r.course === 'already queued';
      toast(started ? 'Claude Code is planning the course' : 'Claude Code is not available', !started);
      onQueued();
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not start Claude Code', true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={rebuild ? 'Rebuild the Full AI course' : 'Build the Full AI course'} wide>
      <p className="muted" style={{ marginTop: 0 }}>Claude Code builds the course in two steps, in the background, while you keep practising:</p>
      <FullCourseSteps />
      <p className="small faint">
        Two runs, billed to your Claude account. Your progress stays if the sections come out the same; if Claude splits the piece differently,
        the section progress starts again.
      </p>
      {claude && <CourseModelFields value={models} onChange={setModels} />}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={go} disabled={busy || !claude}>
          {busy ? 'Starting…' : rebuild ? 'Rebuild the course' : 'Build the course'}
        </button>
      </div>
    </Modal>
  );
}

/** Choose how one section is taught. */
export function ModeDialog(props: {
  open: boolean;
  pieceId: string;
  section: Pick<GuideSection, 'id' | 'first_bar' | 'last_bar'> | null;
  initial: LessonPrefs;
  onClose: () => void;
  onSaved: (s: LessonState) => void;
}) {
  const { open, pieceId, section, initial, onClose, onSaved } = props;
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setDraft(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  async function save() {
    if (!section) return;
    setBusy(true);
    try {
      onSaved(await api.saveSectionMode(pieceId, section.id, draft));
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not save', true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={section ? `How do you want to learn ${barsTitle(section)}?` : 'Teaching mode'} wide>
      <p className="small muted" style={{ marginTop: -4 }}>
        This section only. Every section keeps its own teaching mode, so a hard passage can go note by note while an easy one goes straight to the
        tempo ladder.
      </p>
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

export const barsTitle = (s: { first_bar: number; last_bar: number }) => (s.first_bar === s.last_bar ? `bar ${s.first_bar}` : `bars ${s.first_bar}–${s.last_bar}`);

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
