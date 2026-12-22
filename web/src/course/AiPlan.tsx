// The course page's "AI plan" tab: how far a Full AI course has got while Claude Code writes it, and the plan
// itself (plan.json) once step 1 is done. Also the one-line progress shown on Library cards.
import { Check, ListChecks, TriangleAlert, Wand2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, type CoursePlanJson, type CourseProgress, type Generation, type StepId, type StepRun } from '../api';
import { IN_APP } from '../platform';
import { barsWord } from '../learn/steps';
import { plural } from '../format';
import { Difficulty, Empty, LoadError } from '../ui';

const STEP_NAME: Record<StepId, string> = {
  plan: 'Plan the course',
  generate: 'Write the course',
};
const STEP_WHAT: Record<StepId, string> = {
  plan: 'Sections at phrase boundaries, the teaching order, what each section works on and how it is split into mini-sections.',
  generate: 'From the plan: tips for every mini-section, drills, fingering and the tempo ladder.',
};

export const isBusy = (g: Generation) => g.status === 'pending' || g.status === 'running';

export function fmtSeconds(s: number | null | undefined): string {
  if (s == null) return '';
  const t = Math.max(0, Math.round(s));
  return t < 60 ? `${t} s` : `${Math.floor(t / 60)} min ${String(t % 60).padStart(2, '0')} s`;
}
const fmtCost = (c: number | null | undefined) => (c == null ? '' : c < 0.01 ? '<$0.01' : `$${c.toFixed(2)}`);
const pct = (f: number) => `${Math.round(f * 100)}%`;

/** What the running step is doing, in one line. */
export function phaseText(run: StepRun | null, p: CourseProgress | null): string {
  if (!run) return p?.state === 'queued' ? 'Waiting for another course to finish first' : 'Starting Claude Code';
  const retry = run.attempt > 1 ? ' (second try, after its first answer failed the checks)' : '';
  const n = run.sections.length;
  const expected = Math.max(run.sections_expected, n);
  const last = run.sections[n - 1];
  switch (run.phase) {
    case 'waiting':
      return `Starting Claude Code${retry}`;
    case 'thinking':
      return run.step === 'plan'
        ? `Claude is reading the notes and thinking about the structure${retry}`
        : `Claude is thinking through the plan before writing${retry}`;
    case 'writing':
      if (!n) return `Claude has started writing${retry}`;
      return `${run.step === 'plan' ? 'Planning' : 'Writing'} section ${n} of ${run.step === 'plan' ? '~' : ''}${expected}${last?.label ? `: ${last.label}` : ''}${retry}`;
    case 'checking':
      return `Checking the answer against the piece${retry}`;
  }
}

/** Library cards: a thin bar and one line while a course is being written. */
export function ProgressLine({ g }: { g: Generation }) {
  const p = g.progress;
  const run = p?.current ?? null;
  const step = run?.step ?? g.step;
  return (
    <div className="ai-line">
      <div className="progress-track small" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((p?.fraction ?? 0) * 100)}>
        <div className="progress-fill" style={{ width: pct(p?.fraction ?? 0.02) }} />
      </div>
      <span className="small muted">
        {step ? `Step ${step === 'plan' ? 1 : 2} of 2. ` : ''}
        {phaseText(run, p)}, {pct(p?.fraction ?? 0)}
      </span>
    </div>
  );
}

type StepState = 'waiting' | 'running' | 'done' | 'fallback' | 'failed';

function stepState(
  id: StepId,
  g: Generation,
): {
  state: StepState;
  model: string | null;
  elapsed: number | null;
  cost: number | null;
  sections: number | null;
} {
  const p = g.progress;
  const s = p?.steps[id];
  if (p?.current?.step === id)
    return {
      state: 'running',
      model: p.current.model,
      elapsed: p.current.elapsed_s,
      cost: null,
      sections: null,
    };
  if (s)
    return {
      state: s.status === 'running' ? 'failed' : s.status,
      model: s.model,
      elapsed: s.elapsed_s,
      cost: s.cost_usd,
      sections: s.sections,
    };
  if (p && p.state !== 'done' && p.state !== 'failed')
    return {
      state: 'waiting',
      model: id === 'plan' ? g.routed_plan_model : g.routed_model,
      elapsed: null,
      cost: null,
      sections: null,
    };
  // no run this session: what the stored plan and guide say
  if (id === 'plan' && g.plan)
    return {
      state: g.plan.generator === 'model' ? 'done' : g.plan.status === 'failed' ? 'failed' : 'fallback',
      model: g.plan.model,
      elapsed: null,
      cost: g.plan.cost_usd,
      sections: null,
    };
  if (id === 'generate' && g.generator === 'model')
    return {
      state: 'done',
      model: g.model,
      elapsed: null,
      cost: g.cost_usd,
      sections: null,
    };
  if (id === 'generate' && g.status === 'failed')
    return {
      state: 'failed',
      model: null,
      elapsed: null,
      cost: null,
      sections: null,
    };
  return {
    state: 'waiting',
    model: null,
    elapsed: null,
    cost: null,
    sections: null,
  };
}

const MARK: Partial<Record<StepState, ReactNode>> = {
  done: <Check />,
  fallback: <ListChecks />,
  failed: <TriangleAlert />,
};
const STATE_TEXT: Record<StepState, string> = {
  waiting: 'Waiting',
  running: 'Running',
  done: 'Done',
  fallback: 'Rule-based',
  failed: 'Failed',
};

function StepRow({ id, n, g }: { id: StepId; n: number; g: Generation }) {
  const s = stepState(id, g);
  const run = g.progress?.current?.step === id ? g.progress.current : null;
  const facts = [
    STATE_TEXT[s.state],
    s.model,
    s.sections != null ? plural(s.sections, 'section') : null,
    s.elapsed != null ? fmtSeconds(s.elapsed) : null,
    s.cost != null ? fmtCost(s.cost) : null,
  ].filter(Boolean);
  return (
    <li className={`ai-step ${s.state}`}>
      <span className="ai-step-mark" aria-hidden="true">
        {s.state === 'running' ? <span className="dot pulse" /> : MARK[s.state] || n}
      </span>
      <div className="ai-step-body">
        <div className="ai-step-head">
          <b>
            Step {n}: {STEP_NAME[id]}
          </b>
          <span className="small muted">{facts.join(', ')}</span>
        </div>
        <div className="small faint">{STEP_WHAT[id]}</div>
        {run && (
          <>
            <div
              className="progress-track"
              role="progressbar"
              aria-label={`Step ${n}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(run.fraction * 100)}
            >
              <div className="progress-fill" style={{ width: pct(Math.max(run.fraction, 0.02)) }} />
            </div>
            <div className="small">{phaseText(run, g.progress)}</div>
            {run.sections.length > 0 && (
              <ol className="ai-sections">
                {run.sections.map((x, i) => (
                  <li key={x.id} className={i === run.sections.length - 1 && run.phase === 'writing' ? 'live' : 'done'}>
                    <span className="ai-sec-id">{x.id.slice(1)}</span>
                    <span>{x.label ?? <span className="faint">writing</span>}</span>
                  </li>
                ))}
              </ol>
            )}
            <div className="small faint">
              {run.chars > 0 ? `${run.chars.toLocaleString('en-GB')} characters written, ` : ''}
              {fmtSeconds(run.elapsed_s)} so far
            </div>
          </>
        )}
      </div>
    </li>
  );
}

function ProgressCard({ g }: { g: Generation }) {
  const p = g.progress;
  const busy = isBusy(g);
  const fraction = busy ? (p?.fraction ?? 0) : p?.state === 'done' ? 1 : (p?.fraction ?? 0);
  let head: string;
  if (busy) head = p?.state === 'queued' || g.status === 'pending' ? 'Queued' : `Building the Full AI course, ${pct(fraction)}`;
  else if (p?.state === 'failed' || g.status === 'failed') head = 'The last build failed';
  else if (g.generator === 'model') head = 'Full AI course ready';
  else head = 'Rule-based plan';
  return (
    <section className={`panel ai-card${busy ? ' busy' : ''}`} aria-live="polite">
      <div className="ai-card-head">
        <h2>{head}</h2>
        {p && <span className="small muted">{busy ? `${fmtSeconds(p.elapsed_s)} so far` : p.finished_at ? `took ${fmtSeconds(p.elapsed_s)}` : ''}</span>}
      </div>
      {busy && (
        <div
          className="progress-track big"
          role="progressbar"
          aria-label="Full AI course"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
        >
          <div className="progress-fill" style={{ width: pct(Math.max(fraction, 0.01)) }} />
        </div>
      )}
      {busy && (
        <p className="small muted" style={{ margin: '8px 0 0' }}>
          You can keep practising with the current course: it is replaced only when the new one has passed its checks.
        </p>
      )}
      {!busy && g.status === 'failed' && g.error && <p className="bad-text">{g.error}</p>}
      <ol className="ai-steps">
        <StepRow id="plan" n={1} g={g} />
        <StepRow id="generate" n={2} g={g} />
      </ol>
      {p && p.log.length > 0 && (
        <details className="ai-log" open={busy}>
          <summary className="small">Activity ({p.log.length})</summary>
          <ul>
            {p.log.map((e, i) => (
              <li key={i} className={e.tone}>
                <time className="faint">{new Date(e.at).toLocaleTimeString('en-GB')}</time> {e.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function PlanView({ plan }: { plan: CoursePlanJson }) {
  const byModel = plan.generator.kind === 'claude';
  return (
    <section className="ai-plan">
      <div className="panel-head">
        <h2>The plan</h2>
        <span className="small muted">
          {byModel ? `By ${plan.generator.model ?? 'Claude'}` : 'Made by rules'}, {plural(plan.sections.length, 'section')}
        </span>
      </div>
      <p className="ai-overview">{plan.overview}</p>
      <ol className="plan-sections">
        {plan.sections.map((s) => (
          <li key={s.id} className="panel plan-section">
            <div className="plan-head">
              <span className="ai-sec-id">{s.id.slice(1)}</span>
              <b>{s.title}</b>
              <span className="small muted">{barsWord(s.first_bar, s.last_bar)}</span>
              <Difficulty n={s.difficulty} />
            </div>
            <p className="small muted">{s.rationale}</p>
            <div className="plan-focus">
              {s.focus.map((f) => (
                <span key={f} className="badge">
                  {f.replace(/_/g, ' ')}
                </span>
              ))}
              <span className="small faint">tempo ladder {s.tempo_ladder.join('%, ')}%</span>
            </div>
            <div className="plan-cols">
              <div>
                <div className="small muted">Drills</div>
                <ul>
                  {s.drill_outlines.map((d, i) => (
                    <li key={i} className="small">
                      {d}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="small muted">Mini-sections</div>
                <ul>
                  {s.chunks.map((c) => (
                    <li key={c.first_bar} className="small">
                      <b>{barsWord(c.first_bar, c.last_bar)}</b>: {c.focus}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The tab: progress while Claude Code works (the course page polls the status), then the plan. */
export function AiPlanTab({ pieceId, generation: g, onBuild }: { pieceId: string; generation: Generation; onBuild: () => void }) {
  const [plan, setPlan] = useState<CoursePlanJson | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  // the plan, again whenever step 1 stores a new one
  const planStamp = `${g.plan?.updated_at ?? ''}|${g.plan?.status ?? ''}`;
  useEffect(() => {
    let live = true;
    api.coursePlan(pieceId).then(
      (r) => live && (setPlan(r.plan), setError(null)),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [pieceId, planStamp, tries]);

  if (error) return <LoadError error={error} retry={() => setTries((n) => n + 1)} />;
  const busy = isBusy(g);
  const everBuilt = busy || g.progress || g.plan || g.generator === 'model' || g.status === 'failed';
  if (!everBuilt)
    return (
      <Empty
        icon={Wand2}
        title="No AI plan yet"
        action={
          g.claude_available ? (
            <button type="button" className="btn primary" onClick={onBuild}>
              Build the Full AI course
            </button>
          ) : undefined
        }
      >
        This piece uses the quick guide, built on this device from the notes. Claude Code can plan the course (sections at phrase boundaries, the teaching
        order, drills) and then write it; you can watch both steps here as they happen.
        {!g.claude_available && (
          <> {IN_APP ? 'The Full AI course needs Claude Code, which runs on a computer.' : 'Install Claude Code and sign in, then restart Pianalytics.'}</>
        )}
      </Empty>
    );
  return (
    <div className="ai-tab">
      <ProgressCard g={g} />
      {!busy && g.claude_available && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn small" onClick={onBuild}>
            {g.generator === 'model' ? 'Rebuild the Full AI course' : 'Build the Full AI course'}
          </button>
        </div>
      )}
      {plan && (!busy || ['done', 'fallback'].includes(g.progress?.steps.plan?.status ?? '')) ? (
        <PlanView plan={plan} />
      ) : (
        busy && (
          <p className="small faint" style={{ marginTop: 20 }}>
            The plan appears here as soon as step 1 is finished.
          </p>
        )
      )}
    </div>
  );
}
