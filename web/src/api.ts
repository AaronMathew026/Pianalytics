// Typed access to the Python server's HTTP API. Shapes mirror server/pianalytics/server.py.

import type { Crop } from './crop';

export interface LevelInfo {
  level: number;
  xp: number;
  level_floor: number;
  next_level_at: number;
  progress: number;
}
export type ArtKind = 'notes' | 'keys' | 'strings' | 'waves' | 'staff' | 'initial' | 'plain';
export interface PictureMeta {
  kind: 'picture' | ArtKind;
  colour: string | null;
  crop: Crop | null;
  dim: number;
  notes: boolean;
}
/** ``v``: a version for the address of its picture; null for a drawn cover */
export type Cover = PictureMeta & { v: string | null };
export type Fact = 'level' | 'score' | 'practised' | 'takes' | 'streak' | 'mastered' | 'pieces';
/** The person's own choices for their profile; kept with it, on the server too. */
export interface ProfileLook {
  banner?: string;
  banner_colour?: string | null;
  shape?: 'circle' | 'rounded' | 'square';
  ring?: 'none' | 'thin' | 'thick';
  ring_colour?: string | null;
  mark?: string;
  mark_colour?: string | null;
  facts?: Fact[];
  pin?: string | null;
  [other: string]: unknown;
}
export interface Person {
  name: string;
  bio: string;
  visible: boolean;
  custom: ProfileLook;
  updated_at: number;
  /** SHA-256 of the pictures, or null: a cache key for /api/profile/avatar and /banner */
  avatar: string | null;
  banner: string | null;
  /** what is kept of the pictures: the crop, and whether the original is here to crop again */
  pictures: Partial<Record<'avatar' | 'banner' | 'background', { meta: PictureMeta; v: string; source: boolean }>>;
}
export interface Profile {
  person: Person;
  lifetime_score: number;
  takes: number;
  seconds: number;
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
  composer: string;
  tags: string[];
  favourite: boolean;
  /** its own cover; null: the library's usual one */
  cover: Cover | null;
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
  /** of the download, 0 to 1 */
  progress?: number | null;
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
  /** where to carry on: the same rule on every screen */
  next_section: string | null;
  generation: Generation;
}
export interface Home {
  profile: Profile;
  week: Week;
  recent: LibraryEntry[];
  pieces: number;
  reviews_due: number;
  reviews: Review[];
  goal: Goal;
  days: Day[];
  today: string;
  /** the session plan of the piece played last; null before anything has been played */
  plan: SessionPlan | null;
}
export interface Goal {
  kind: 'minutes' | 'xp';
  target: number;
  done: number;
}
export interface Day {
  day: string;
  xp: number;
  seconds: number;
  sessions: number;
}
export interface Review {
  piece_id: string;
  piece_title: string;
  section_id: string;
  section_title: string;
  first_bar: number;
  last_bar: number;
  due_on: string;
  review_number: number;
  lapses: number;
}
export interface PlanStep {
  kind: 'retrieval' | 'review' | 'drill' | 'run';
  title: string;
  first_bar: number;
  last_bar: number;
  tempo_percent: number;
  hands: 'L' | 'R' | 'both';
  section_id: string | null;
  why: string;
}
export interface SessionPlan {
  current_section: string | null;
  steps: PlanStep[];
  message: string | null;
}
/** Notes for a small picture: [start, end, pitch, 1 for the right hand] in seconds. */
export interface Roll {
  duration: number;
  notes: [number, number, number, 0 | 1][];
}
/** A piece that comes with the app. */
export interface Starter {
  id: string;
  title: string;
  composer: string;
  level: number;
  about: string;
  key: string;
  bars: number;
  /** every note is within reach of the computer keyboard */
  fits: boolean;
  piece_id: string | null;
}
export type DrillKind = 'sight' | 'ear' | 'scales' | 'notes' | 'free';
export interface Achievement {
  id: string;
  name: string;
  how: string;
  current: number;
  target: number;
  earned: boolean;
}
export interface Progress {
  today: string;
  profile: Profile;
  goal: Goal;
  days: Day[];
  accuracy: { day: string; accuracy: number; timing: number; takes: number }[];
  hardest: { piece_id: string; piece_title: string; bar: number; accuracy: number; attempts: number }[];
  skills: Record<DrillKind, { sessions: number; correct: number; total: number; seconds: number; last: string | null }>;
  reviews: Review[];
  achievements: Achievement[];
  totals: { sections: number; pieces: number; clean: number };
}
export interface Recap {
  week_start: string;
  week_end: string;
  attempts: number;
  practice_days: string[];
  hardest_bars: { bar: number; accuracy: number; attempts: number; wrong: number; missed: number }[];
  next_week: string[];
  text: string;
  voice: string;
}
export interface DrillResult {
  xp: { total: number; parts: { reason: string; xp: number }[] };
  goal: Goal;
  level_before: number;
  level_after: number;
  streak: number;
}

// the account on a Pianalytics Server
export interface CloudAccount {
  username: string;
  display_name: string;
  used_bytes: number;
  quota_bytes: number;
}
export interface CloudStatus {
  signed_in: boolean;
  server: string | null;
  username: string | null;
  account: CloudAccount | null;
  last_sync: number | null;
  syncing: boolean;
  error: string | null;
}
export interface LeaderRow {
  username: string;
  display_name: string;
  accent: string;
  xp: number;
  seconds: number;
  days: number;
  me: boolean;
}
export interface SharedPiece {
  id: number;
  sha256: string;
  title: string;
  composer: string;
  note: string;
  bars: number;
  duration_s: number;
  difficulty: number;
  created_at: number;
  downloads: number;
  has_course: boolean;
  username: string;
  display_name: string;
  mine: boolean;
  likes: number;
  liked: boolean;
}

export type Role = 'planner' | 'generator' | 'coach' | 'recap';
export interface RoleRouting {
  enabled: boolean;
  model: string;
  fallback: boolean;
}
export type MenuItem = 'library' | 'skills' | 'progress' | 'community';
export type CardPart = 'details' | 'progress' | 'tags' | 'buttons';
export interface SavedTheme {
  name: string;
  theme: 'dark' | 'light' | 'system';
  surface: 'graphite' | 'warm' | 'ink' | 'midnight';
  accent: string;
  right: string;
  left: string;
  headings: 'serif' | 'sans';
  corners: 'sharp' | 'soft' | 'round';
}
export type Widget = 'plan' | 'goal' | 'week' | 'reviews' | 'recent';
export interface Settings {
  routing: Record<Role, RoleRouting>;
  audio: { volume: number; reverb: number; play_target: boolean };
  midi: { input_port: string | null; default_source: 'virtual' | 'simulator' | 'midi'; latency_ms: number; min_velocity: number; debounce_ms: number; follow: boolean; muted: boolean; volume: number; buffer: 'short' | 'steady' };
  updates: { auto: boolean };
  appearance: {
    surface: 'graphite' | 'warm' | 'ink' | 'midnight';
    accent: string;
    text_size: number;
    density: 'comfortable' | 'compact';
    motion: 'full' | 'calm' | 'off';
    widgets: Widget[];
  };
  stage: {
    right: string;
    left: string;
    names: 'off' | 'letters' | 'solfege';
    key_names: boolean;
    key_letters: boolean;
    shape: 'rounded' | 'square' | 'pill';
    lookahead: number;
    beat_lines: boolean;
  };
  look: {
    headings: 'serif' | 'sans';
    corners: 'sharp' | 'soft' | 'round';
    menu: MenuItem[];
    page_dim: number;
    page_blur: number;
    backdrop: 'plain' | 'cover';
    backdrop_dim: number;
    themes: SavedTheme[];
  };
  library: { layout: 'cards' | 'covers' | 'list'; art: ArtKind; art_colour: string | null; show: CardPart[] };
  device: { same_look: boolean; start: 'home' | 'library' | 'skills' };
  practice: { goal: 'minutes' | 'xp'; goal_amount: number; metronome: boolean; metronome_volume: number; count_in: number };
  theme: 'dark' | 'light' | 'system';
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
  /** the port that looks like a piano, if one is connected */
  suggested: string | null;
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
  /** "C major", "F# minor" */
  key: string;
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
  /** null for the simulated pianist, whose takes are shown but not kept */
  take_id: string | null;
  demo?: boolean;
  /** a few stray keys: shown, but not kept or counted */
  too_little?: boolean;
  /** the last takes were all this many ms late (+) or early (-), and even: more likely the setup than the player */
  steady_offset_ms: number | null;
  summary: { note_accuracy: number; timing_error_beats: number; played_bpm: number; good: number; early: number; late: number; wrong: number; miss: number; expected: number; bias_ms: number | null; spread_ms: number | null; stopped_early?: boolean; bars: { bar: number; expected: number; accuracy: number; wrong_hands: Record<string, number>; miss_hands: Record<string, number> }[] };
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

const FIELD: Record<string, string> = { title: 'title', composer: 'composer', name: 'name', bio: 'text about you', label: 'label' };
/** The server's own words; for a rejected form, the first field's. */
function reason(status: number, detail: unknown): string {
  if (typeof detail === 'string' && detail && !detail.startsWith('<')) return detail;
  if (typeof (detail as { message?: unknown } | null)?.message === 'string') return (detail as { message: string }).message;
  const first = Array.isArray(detail) ? (detail[0] as { msg?: string; loc?: unknown[] }) : null;
  const field = String(first?.loc?.at(-1) ?? '');
  if (first?.msg && /at most (\d+) char/.test(first.msg)) return `the ${FIELD[field] ?? 'text'} is too long: ${/at most (\d+)/.exec(first.msg)![1]} letters at most`;
  return first?.msg ? `${first.loc?.at(-1) ?? ''}: ${first.msg}`.replace(/^: /, '') : `the app answered with an error (${status})`;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
  ) {
    super(reason(status, detail));
  }
}

export const NOT_ANSWERING = 'Pianalytics is not answering';
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, init);
  } catch {
    throw new ApiError(0, NOT_ANSWERING);
  }
  const body = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new ApiError(r.status, typeof body === 'object' && body && 'detail' in body ? body.detail : body);
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Deep-partial update for PATCH /api/settings. */
export type SettingsPatch = { [K in keyof Settings]?: Settings[K] extends object ? Partial<{ [J in keyof Settings[K]]: Partial<Settings[K][J]> | Settings[K][J] }> : Settings[K] };

export const api = {
  home: () => request<Home>('/api/home'),
  library: () => request<{ pieces: LibraryEntry[] }>('/api/library'),
  settings: () => request<SettingsPayload>('/api/settings'),
  patchSettings: (patch: SettingsPatch) =>
    request<SettingsPayload>('/api/settings', { method: 'PATCH', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }),
  roll: (id: string, first = 1, last = 0) => request<Roll>(`/api/pieces/${encodeURIComponent(id)}/roll?first=${first}&last=${last}`),
  starters: () => request<{ starters: Starter[] }>('/api/starters'),
  addStarter: (id: string) => request<{ piece: Piece; created: boolean }>(`/api/starters/${id}`, { method: 'POST' }),
  profile: () => request<Profile>('/api/profile'),
  patchProfile: (p: Partial<Pick<Person, 'name' | 'bio' | 'visible' | 'custom'>>) => request<Profile>('/api/profile', json('PATCH', p)),
  setImage: (kind: 'avatar' | 'banner', image: Blob) => request<Person>(`/api/profile/${kind}`, { method: 'PUT', body: image }),
  removeImage: (kind: 'avatar' | 'banner') => request<Person>(`/api/profile/${kind}`, { method: 'DELETE' }),
  setPicture: (key: string, body: { meta: Partial<PictureMeta>; image?: string; source?: string }) => request<{ cover: Cover | null }>(`/api/pictures/${encodeURIComponent(key)}`, json('PUT', body)),
  removePicture: (key: string) => request<void>(`/api/pictures/${encodeURIComponent(key)}`, { method: 'DELETE' }),
  overall: () => request<Progress>('/api/progress'),
  recap: (id: string) => request<Recap>(`/api/pieces/${encodeURIComponent(id)}/recap?voice=true`),
  drill: (d: { kind: DrillKind; seconds: number; correct?: number; total?: number; label?: string; piece_id?: string }) => request<DrillResult>('/api/activity', json('POST', d)),
  patchPiece: (id: string, p: Partial<Pick<Piece, 'title' | 'composer' | 'tags' | 'favourite'>>) => request<{ piece: Piece }>(`/api/pieces/${encodeURIComponent(id)}`, json('PATCH', p)),
  saveRecording: (title: string, notes: { pitch: number; start: number; end: number; velocity: number }[]) => request<{ piece: Piece; created: boolean }>('/api/recordings', json('POST', { title, notes })),
  cloud: {
    status: () => request<CloudStatus>('/api/cloud'),
    check: (server: string) => request<{ server: string; registration: boolean }>('/api/cloud/check', json('POST', { server })),
    signIn: (body: { server: string; username: string; password: string; create: boolean; add?: boolean }) => request<CloudStatus>('/api/cloud/sign-in', json('POST', body)),
    signOut: () => request<CloudStatus>('/api/cloud/sign-out', { method: 'POST' }),
    sync: () => request<CloudStatus & { received: number; sent: number }>('/api/cloud/sync', { method: 'POST' }),
    sessions: () => request<{ sessions: { id: number; device: string; created_at: number; last_seen: number; current: boolean }[] }>('/api/cloud/sessions'),
    endSession: (id: number) => request<void>(`/api/cloud/sessions/${id}`, { method: 'DELETE' }),
    password: (current: string, next: string) => request<void>('/api/cloud/password', json('POST', { current, new: next })),
    leaderboard: (period: 'week' | 'month' | 'all') => request<{ people: LeaderRow[] }>(`/api/cloud/leaderboard?period=${period}`),
    shared: (q: string) => request<{ pieces: SharedPiece[] }>(`/api/cloud/shared?q=${encodeURIComponent(q)}`),
    add: (id: number) => request<{ piece: Piece; created: boolean }>(`/api/cloud/shared/${id}/add`, { method: 'POST' }),
    share: (pieceId: string, body: { note: string; difficulty: number; include_course: boolean }) => request<{ id: number }>(`/api/cloud/shared/piece/${encodeURIComponent(pieceId)}`, json('PUT', body)),
    unshare: (id: number) => request<void>(`/api/cloud/shared/${id}`, { method: 'DELETE' }),
    like: (id: number, on: boolean) => request<void>(`/api/cloud/shared/${id}/like`, { method: on ? 'PUT' : 'DELETE' }),
  },
  midiPorts: () => request<MidiPorts>('/api/midi/ports'),
  upload: (file: File, build?: BuildChoice, models: CourseModels = {}) => {
    const form = new FormData();
    form.append('file', file);
    const q = new URLSearchParams();
    if (build) q.set('build', build);
    if (build === 'full' && models.plan) q.set('plan_model', models.plan);
    if (build === 'full' && models.generate) q.set('generate_model', models.generate);
    return request<UploadResult>(`/api/pieces${String(q) && `?${q}`}`, { method: 'POST', body: form });
  },
  claude: () => request<ClaudeInfo>('/api/claude'),
  app: () => request<AppInfo>('/api/app'),
  checkUpdate: (download = false) => request<{ update: UpdateStatus }>(`/api/app/update/check?download=${download}`, { method: 'POST' }),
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
  progress: (id: string) => request<{ sections: SectionProgress[]; counts: Record<SectionStatus, number>; next_section: string | null; generation: Generation }>(`/api/pieces/${encodeURIComponent(id)}/progress`),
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
