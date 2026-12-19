// Typed access to the Python server's HTTP API. Shapes mirror server/pianalytics/server.py.

export interface LevelInfo {
  level: number;
  xp: number;
  level_floor: number;
  next_level_at: number;
  progress: number;
}
export interface Profile {
  lifetime_score: number;
  takes: number;
  level: LevelInfo;
  streak: { current: number; best: number; last_day: string | null };
  created_at: string;
}
export interface Week {
  from: string;
  to: string;
  takes: number;
  days_practised: number;
  xp: number;
  score: number;
  clean_runs: number;
  mean_accuracy: number | null;
  per_day: { day: string; takes: number }[];
}
export interface Piece {
  id: string;
  sha256: string;
  title: string;
  source_file: string;
  bars: number;
  notes: number;
  duration_s: number;
  key: string | null;
  bpm: number | null;
  imported_at: string;
  last_played_at: string | null;
}
export type SectionStatus = 'locked' | 'learning' | 'mastered' | 'retained';
export interface SectionProgress {
  id: string;
  first_bar: number;
  last_bar: number;
  title: string;
  difficulty: number;
  status: SectionStatus;
  rung: number;
  clean_days: string[];
  mastered_on: string | null;
  next_review: string | null;
  lapses: number;
}
export type GenStatus = 'pending' | 'running' | 'done' | 'failed';
export interface Generation {
  status: GenStatus;
  generator: 'model' | 'fallback' | null;
  model: string | null;
  error: string | null;
  cost_usd: number | null;
  updated_at: string | null;
  model_role_enabled: boolean;
  /** while a Full AI course is being written: which step is running */
  step: 'plan' | 'generate' | null;
  routed_model: string | null;
  routed_plan_model: string | null;
  /** step 1 of the Full AI course (plan.json); null for a piece with only the quick guide */
  plan: { status: GenStatus; generator: 'model' | 'fallback' | null; model: string | null; error: string | null; cost_usd: number | null; updated_at: string | null } | null;
  queued: boolean;
  claude_available: boolean;
  /** the latest Full AI course run since the app started: null if there was none */
  progress: CourseProgress | null;
}
export type StepId = 'plan' | 'generate';
/** One model run as it streams: what it is doing and the sections written so far. */
export interface StepRun {
  step: StepId;
  attempt: number;
  model: string | null;
  phase: 'waiting' | 'thinking' | 'writing' | 'checking';
  started_at: string;
  elapsed_s: number;
  chars: number;
  sections_expected: number;
  sections: { id: string; label: string | null }[];
  fraction: number;
}
export interface StepSummary {
  status: 'running' | 'done' | 'fallback' | 'failed';
  model: string | null;
  elapsed_s: number | null;
  cost_usd: number | null;
  sections: number | null;
  attempts: number;
}
export interface CourseProgress {
  state: 'queued' | 'running' | 'done' | 'failed';
  started_at: string;
  finished_at: string | null;
  elapsed_s: number;
  /** 0..1 over both steps */
  fraction: number;
  current: StepRun | null;
  steps: Partial<Record<StepId, StepSummary>>;
  log: { at: string; text: string; tone: 'info' | 'good' | 'warn' | 'bad' }[];
}
/** plan.json: step 1 of a Full AI course. */
export interface CoursePlanJson {
  generator: { kind: 'claude' | 'fallback'; model: string | null; created_at: string; notes: string | null };
  overview: string;
  sections: {
    id: string;
    first_bar: number;
    last_bar: number;
    title: string;
    rationale: string;
    difficulty: number;
    focus: string[];
    drill_outlines: string[];
    chunks: { first_bar: number; last_bar: number; focus: string }[];
    tempo_ladder: number[];
  }[];
}
/** The Windows app's updater (server/pianalytics/updater.py); 'unsupported' elsewhere (Android updates natively). */
export interface UpdateStatus {
  state: 'unsupported' | 'idle' | 'checking' | 'up_to_date' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  current: string;
  latest?: string | null;
  error?: string | null;
  can_install?: boolean;
  auto?: boolean;
  checked_at?: number | null;
  release_page?: string;
}
export interface AppInfo {
  version: string;
  update: UpdateStatus;
}
export interface LibraryEntry {
  piece: Piece;
  sections: SectionProgress[];
  counts: Record<SectionStatus, number>;
  generation: Generation;
}
export interface Home {
  profile: Profile;
  week: Week;
  recent: LibraryEntry[];
  pieces: number;
  reviews_due: number;
}

export type Role = 'planner' | 'generator' | 'coach' | 'recap';
export interface RoleRouting {
  enabled: boolean;
  model: string;
  fallback: boolean;
}
export interface Settings {
  routing: Record<Role, RoleRouting>;
  audio: { volume: number; reverb: number; play_target: boolean; play_input: boolean };
  midi: { input_port: string | null; default_source: 'virtual' | 'simulator' | 'midi' };
  updates: { auto: boolean };
  theme: 'dark' | 'light';
  strictness: 'gentle' | 'standard' | 'strict';
}
export interface Thresholds {
  good_ms: number;
  outer_ms: number;
  note_accuracy: number;
  tempo_tolerance: number;
  timing_tolerance: number;
}
export interface SettingsPayload {
  settings: Settings;
  thresholds: Thresholds;
  meta: { roles: { id: Role; purpose: string }[]; strictness: Record<Settings['strictness'], Thresholds> };
}
export interface MidiPorts {
  available: boolean;
  ports: string[];
  error: string | null;
}
export interface UploadResult {
  piece: Piece;
  created: boolean;
  sections: number;
  course: CourseQueued | null;
  generation: Generation;
}
export type CourseQueued = 'queued' | 'already queued' | 'already written' | 'unavailable' | 'off';
export interface ClaudeInfo {
  available: boolean;
  planner: { enabled: boolean; model: string | null };
  generator: { enabled: boolean; model: string | null };
}
/** The upload dialog's two options: the Full AI course (Plan then Generate) or the quick guide (no generation). */
export type BuildChoice = 'full' | 'quick';
export interface CourseModels {
  plan?: string;
  generate?: string;
}

// score, guide and takes (Learn)
export interface ScoreJson {
  title: string;
  duration: number;
  initial_bpm: number;
  time_signature: string;
  bars: { number: number; start: number; end: number; numerator: number; denominator: number; bpm: number }[];
  notes: { id: number; pitch: number; start: number; end: number; velocity: number; hand: 'L' | 'R'; bar: number }[];
}
export interface GuideDrill {
  id: string;
  problem: number;
  instruction: string;
  first_bar: number;
  last_bar: number;
  hands: 'L' | 'R' | 'both';
  tempo_percent: 50 | 70 | 100;
}
export interface GuideChunk {
  first_bar: number;
  last_bar: number;
  tip: string;
}
export interface GuideFingering {
  bar: number;
  hand: 'L' | 'R';
  pitches: number[];
  fingers: number[];
  tip?: string | null;
}
export interface GuideSection {
  id: string;
  first_bar: number;
  last_bar: number;
  summary: string;
  intro?: string | null;
  difficulty: number;
  fingering: GuideFingering[];
  chunks: GuideChunk[];
  problems: { type: string; first_bar: number; last_bar: number; hand: string; description: string }[];
  tempo_ladder: { percent: 50 | 70 | 100; bpm: number }[];
  drills: GuideDrill[];
}
export interface GuideJson {
  piece: { title: string };
  generator: { kind: 'claude' | 'fallback'; model: string | null; created_at: string };
  sections: GuideSection[];
}

// lessons: each section's teaching mode, and where the learner is in its steps
export type LessonPath = 'guided' | 'chunks' | 'section' | 'notes';
export interface LessonPrefs {
  path: LessonPath;
  chunk_bars: 0 | 1 | 2 | 4;
  hands: 'together' | 'separate';
  tempo: 50 | 70 | 100;
}
export interface SectionLesson {
  /** the section's teaching mode, chosen inside Learn; null until chosen */
  mode: LessonPrefs | null;
  done: string[];
  at: string | null;
  updated_at: string | null;
  /** set when the learner ticked the section as already complete (the date); unticking clears it */
  known_on?: string | null;
}
export interface LessonState {
  /** the mode chosen most recently in any section: offered first for the next one */
  last_mode: LessonPrefs | null;
  sections: Record<string, SectionLesson>;
}
export interface TakeResult {
  type: 'result';
  take_id: string;
  summary: { note_accuracy: number; timing_error_beats: number; played_bpm: number; good: number; early: number; late: number; wrong: number; miss: number; expected: number };
  feedback: { diagnosis: string; drill: string; focus_bar: number | null; hint_level: number; hint: string | null; clean: boolean; demo: { first_bar: number; last_bar: number; tempo_percent: number; hands: ('L' | 'R')[] } | null } | null;
  progress: { clean: boolean; gate: string[]; events: string[]; gated_run: boolean; section_id: string | null };
  reward: { score: number; xp: { total: number; parts: { reason: string; xp: number }[] }; level_before: number; level_after: number; streak: number };
}
export interface TakeSummaryRow {
  id: string;
  created_at: string;
  day: string;
  section_id: string | null;
  label: string | null;
  source: string;
  first_bar: number;
  last_bar: number;
  tempo_percent: number;
  hands: string;
  whole_section: boolean;
  clean: boolean;
  note_accuracy: number;
  timing_error_beats: number;
  played_bpm: number;
  target_bpm: number;
  score: number;
  xp: number;
  feedback: { diagnosis: string; drill: string } | null;
}
export type JudgedVerdict = 'good' | 'early' | 'late' | 'wrong' | 'miss';
export interface TakeRecord extends TakeSummaryRow {
  passage: { first_bar: number; last_bar: number; tempo_percent: number; lead_in: number; hands: 'L' | 'R' | 'both'; start: number; end_time: number };
  played: { pitch: number; on: number; off: number; velocity: number; verdict: JudgedVerdict; hand: 'L' | 'R' | null; expected_id: number | null }[];
  judgements: { verdict: JudgedVerdict; pitch: number; time: number; expected_id: number | null; hand: 'L' | 'R' | null }[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
  ) {
    super(typeof detail === 'string' ? detail : `request failed (${status})`);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const body = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new ApiError(r.status, typeof body === 'object' && body && 'detail' in body ? body.detail : body);
  return body as T;
}

/** Deep-partial update for PATCH /api/settings. */
export type SettingsPatch = { [K in keyof Settings]?: Settings[K] extends object ? Partial<{ [J in keyof Settings[K]]: Partial<Settings[K][J]> | Settings[K][J] }> : Settings[K] };

export const api = {
  home: () => request<Home>('/api/home'),
  library: () => request<{ pieces: LibraryEntry[] }>('/api/library'),
  settings: () => request<SettingsPayload>('/api/settings'),
  patchSettings: (patch: SettingsPatch) =>
    request<SettingsPayload>('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }),
  midiPorts: () => request<MidiPorts>('/api/midi/ports'),
  upload: (file: File, build?: BuildChoice, models: CourseModels = {}) => {
    const form = new FormData();
    form.append('file', file);
    const q = new URLSearchParams();
    if (build) q.set('build', build);
    if (build === 'full' && models.plan) q.set('plan_model', models.plan);
    if (build === 'full' && models.generate) q.set('generate_model', models.generate);
    return request<UploadResult>(`/api/pieces${q.size ? `?${q}` : ''}`, { method: 'POST', body: form });
  },
  claude: () => request<ClaudeInfo>('/api/claude'),
  app: () => request<AppInfo>('/api/app'),
  checkUpdate: () => request<{ update: UpdateStatus }>('/api/app/update/check', { method: 'POST' }),
  installUpdate: () => request<{ update: UpdateStatus }>('/api/app/update/install', { method: 'POST' }),
  lesson: (id: string) => request<LessonState>(`/api/pieces/${encodeURIComponent(id)}/lesson`),
  saveSectionMode: (id: string, sectionId: string, mode: LessonPrefs) =>
    request<LessonState>(`/api/pieces/${encodeURIComponent(id)}/lesson/sections/${encodeURIComponent(sectionId)}/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mode),
    }),
  /** Tick a section as already complete, or untick it. */
  setKnown: (id: string, sectionId: string, known: boolean) =>
    request<{ progress: { sections: SectionProgress[] }; lesson: LessonState }>(
      `/api/pieces/${encodeURIComponent(id)}/sections/${encodeURIComponent(sectionId)}/known`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ known }) },
    ),
  lessonProgress: (id: string, body: { section_id: string; at?: string; done?: string[]; reset?: boolean }) =>
    request<LessonState>(`/api/pieces/${encodeURIComponent(id)}/lesson/progress`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  piece: (id: string) => request<{ piece: Piece }>(`/api/pieces/${encodeURIComponent(id)}`),
  progress: (id: string) => request<{ sections: SectionProgress[]; counts: Record<SectionStatus, number>; generation: Generation }>(`/api/pieces/${encodeURIComponent(id)}/progress`),
  deletePiece: (id: string) => request<{ deleted: string }>(`/api/pieces/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  score: (id: string) => request<ScoreJson>(`/api/pieces/${encodeURIComponent(id)}/score`),
  guide: (id: string) => request<{ guide: GuideJson; generation: Generation }>(`/api/pieces/${encodeURIComponent(id)}/guide`),
  /** The Full AI course's status and live progress: cheap, polled while a course is written. */
  generation: (id: string) => request<Generation>(`/api/pieces/${encodeURIComponent(id)}/generation`),
  coursePlan: (id: string) => request<{ plan: CoursePlanJson | null }>(`/api/pieces/${encodeURIComponent(id)}/course-plan`),
  takes: (id: string) => request<{ takes: TakeSummaryRow[] }>(`/api/pieces/${encodeURIComponent(id)}/takes`),
  take: (id: string, takeId: string) => request<TakeRecord>(`/api/pieces/${encodeURIComponent(id)}/takes/${encodeURIComponent(takeId)}`),
  /** Build (or rebuild) the Full AI course: Plan then Generate; runs whenever the CLI is available. */
  buildFullCourse: (id: string, models: CourseModels = {}) =>
    request<{ course: CourseQueued }>(`/api/pieces/${encodeURIComponent(id)}/guide/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true, plan_model: models.plan || null, generate_model: models.generate || null }),
    }),
};
