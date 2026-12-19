import type { ClaudeInfo, CourseModels } from '../api';

export const MODEL_SUGGESTIONS = ['opus', 'sonnet', 'haiku'];

/** The models for the Full AI course's two steps, prefilled from Settings (planner and generator roles). */
export function initialModels(c: ClaudeInfo | null): Required<CourseModels> {
  return { plan: c?.planner.model ?? '', generate: c?.generator.model ?? '' };
}

/** What the Full AI course does, step by step. */
export function FullCourseSteps() {
  return (
    <ol className="course-steps small">
      <li>
        <b>Plan.</b> Claude splits the piece at its phrase endings and decides how to teach each section: the problems to work on, the
        mini-sections it is learnt in, drill outlines and the tempo ladder.
      </li>
      <li>
        <b>Generate.</b> From that plan it writes the full course: fingering, drills, an introduction to each section and a tip for every
        mini-section.
      </li>
    </ol>
  );
}

export function CourseModelFields({ value, onChange }: { value: Required<CourseModels>; onChange: (v: Required<CourseModels>) => void }) {
  return (
    <div className="model-fields">
      <label className="field">
        <span>Step 1 · Plan with</span>
        <input
          className="input"
          list="model-suggestions"
          placeholder="Claude Code's default"
          value={value.plan}
          spellCheck={false}
          onChange={(e) => onChange({ ...value, plan: e.target.value })}
        />
      </label>
      <label className="field">
        <span>Step 2 · Generate with</span>
        <input
          className="input"
          list="model-suggestions"
          placeholder="Claude Code's default"
          value={value.generate}
          spellCheck={false}
          onChange={(e) => onChange({ ...value, generate: e.target.value })}
        />
      </label>
      <datalist id="model-suggestions">
        {MODEL_SUGGESTIONS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <p className="small faint model-note">
        Filled in from Settings (the planner and generator roles). The planning step does the thinking, so it suits the strongest model; a faster
        one can write the course from the plan.
      </p>
    </div>
  );
}

export function trimModels(m: Required<CourseModels>): CourseModels {
  return { plan: m.plan.trim() || undefined, generate: m.generate.trim() || undefined };
}
