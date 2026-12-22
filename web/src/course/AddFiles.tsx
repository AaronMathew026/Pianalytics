// Adding MIDI files, from anywhere in the app: the Library's button, or files dropped on any screen.
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, type BuildChoice, type ClaudeInfo, type UploadResult } from '../api';
import { plural } from '../format';
import { IN_APP } from '../platform';
import { navigate, pieceHref } from '../router';
import { Modal, toast } from '../ui';
import { CourseModelFields, FullCourseSteps, initialModels, trimModels } from './CourseModels';

let pending: File[] | null = null;
const listeners = new Set<() => void>();
const changed = new Set<() => void>();
function set(files: File[] | null) {
  pending = files;
  listeners.forEach((f) => f());
}

export function addFiles(list: FileList | null) {
  const all = Array.from(list ?? []);
  const midi = all.filter((f) => /\.(mid|midi|kar)$/i.test(f.name) || f.type.includes('midi') || (IN_APP && !/\.[a-z0-9]{1,5}$/i.test(f.name)));
  const left = all.length - midi.length;
  if (left) toast(midi.length ? `Left out ${plural(left, 'file')} that ${left === 1 ? 'is' : 'are'} not MIDI` : 'Only MIDI files (.mid or .midi) can be added', !midi.length);
  if (midi.length) set(midi);
}
/** Runs after files were added, wherever that happened. */
export function useFilesAdded(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const f = () => ref.current();
    changed.add(f);
    return () => void changed.delete(f);
  }, []);
}

const NO_CLAUDE: ClaudeInfo = { available: false, planner: { enabled: false, model: null }, generator: { enabled: false, model: null } };
interface Row {
  name: string;
  ok: boolean;
  text: string;
  id?: string;
}

/** The dialog and the drop target. ``quiet``: a lesson is open; a dropped file is ignored, not opened by the browser. */
export function AddFilesHost({ quiet }: { quiet: boolean }) {
  const files = useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => pending,
  );
  const [dragging, setDragging] = useState(false);
  const quietRef = useRef(quiet);
  quietRef.current = quiet;
  useEffect(() => {
    let depth = 0;
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const off = () => (depth = 0, setDragging(false));
    const enter = (e: DragEvent) => has(e) && !quietRef.current && !document.querySelector('dialog[open]') && (depth++, setDragging(true));
    const leave = (e: DragEvent) => has(e) && --depth <= 0 && off();
    const over = (e: DragEvent) => has(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      off();
      if (!quietRef.current && !document.querySelector('dialog[open]')) addFiles(e.dataTransfer!.files);
    };
    const on = [['dragenter', enter], ['dragleave', leave], ['dragover', over], ['drop', drop]] as const;
    on.forEach(([k, f]) => window.addEventListener(k, f));
    return () => on.forEach(([k, f]) => window.removeEventListener(k, f));
  }, []);
  return (
    <>
      {dragging && <div className="drop">Drop to add to your library</div>}
      <AddDialog files={files} onClose={() => set(null)} />
    </>
  );
}

/** Two ways to build a course: the quick guide (on this device, at once), or the Full AI course by Claude Code. */
function AddDialog({ files, onClose }: { files: File[] | null; onClose: () => void }) {
  const [claude, setClaude] = useState<ClaudeInfo | null>(null);
  const [choice, setChoice] = useState<BuildChoice>('quick');
  const [models, setModels] = useState(initialModels(null));
  const [busy, setBusy] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    if (!files) return;
    setBusy(null);
    setRows(null);
    setChoice('quick'); // the one that costs nothing; a paid run is always asked for
    let live = true;
    api.claude().then(
      (c) => live && (setClaude(c), setModels(initialModels(c))),
      () => live && setClaude(NO_CLAUDE),
    );
    return () => void (live = false);
  }, [files]);

  async function build() {
    if (!files) return;
    const out: Row[] = [];
    for (const f of files) {
      setBusy(files.length > 1 ? `Adding ${out.length + 1} of ${files.length}` : 'Adding');
      try {
        const r = await api.upload(f, choice, choice === 'full' ? trimModels(models) : {});
        out.push({ name: r.piece.title, ok: true, text: added(r), id: r.piece.id });
      } catch (e) {
        out.push({ name: f.name, ok: false, text: e instanceof Error ? e.message : 'could not be added' });
      }
    }
    setBusy(null);
    changed.forEach((f) => f());
    if (out.length === 1 && out[0].ok) {
      toast(`${out[0].name}: ${out[0].text}`);
      onClose();
      navigate(pieceHref(out[0].id!));
    } else setRows(out); // several, or a failure: say what happened to each
  }

  const n = files?.length ?? 0;
  const full = claude?.available ?? false;
  return (
    <Modal open={!!files} onClose={() => !busy && onClose()} title={rows ? 'Added to your library' : n > 1 ? `Add ${n} pieces` : 'Add a piece'} wide={!rows}>
      {rows ? (
        <>
          <ul className="list">
            {rows.map((r, i) => (
              <li key={i} className="row" style={{ padding: '10px 0' }}>
                {r.ok ? <CircleCheck className="good-text" aria-label="Added" /> : <TriangleAlert className="bad-text" aria-label="Not added" />}
                <span className="grow">
                  {r.id ? (
                    <a href={pieceHref(r.id)} onClick={onClose}>
                      {r.name}
                    </a>
                  ) : (
                    r.name
                  )}
                  <span className={`small ${r.ok ? 'muted' : 'bad-text'}`} style={{ display: 'block' }}>
                    {r.text}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <div className="modal-actions">
            <button type="button" className="btn primary" onClick={() => (onClose(), rows.some((r) => r.ok) && navigate('#/library'))}>
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small truncate">{files?.map((f) => f.name).join(', ')}</p>
          <div className="choices">
            <label className="choice">
              <input type="radio" className="sr-only" name="build" checked={choice === 'quick'} onChange={() => setChoice('quick')} />
              <span className="choice-head">
                <b>Quick guide</b>
                <span className="badge">Free, at once</span>
              </span>
              <span className="small muted">Built on this device from the notes: sections, the hard bars and why they are hard, and drills for them.</span>
              {full && <span className="small faint">You can ask for the Full AI course later, on the piece's page.</span>}
            </label>
            {full && (
              <label className="choice">
                <input type="radio" className="sr-only" name="build" checked={choice === 'full'} onChange={() => setChoice('full')} />
                <span className="choice-head">
                  <b>Full AI course</b>
                  <span className="badge accent">Billed to your Claude account</span>
                </span>
                <span className="small muted">Claude Code writes the course in the background, in a few minutes. The quick guide is there meanwhile.</span>
                <FullCourseSteps />
              </label>
            )}
          </div>
          {choice === 'full' && full && <CourseModelFields value={models} onChange={setModels} />}
          {claude && !full && (
            <p className="small faint">
              {IN_APP
                ? 'The Full AI course needs Claude Code, which runs on a computer.'
                : 'With Claude Code installed and signed in on this computer, Pianalytics can also write a fuller course with AI.'}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={onClose} disabled={!!busy}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={build} disabled={!!busy}>
              {busy ?? (choice === 'full' ? 'Add and write the course' : 'Add')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function added(r: UploadResult): string {
  if (r.course === 'queued' || r.course === 'already queued') return 'Claude Code is planning its course';
  if (!r.created) return 'already in your library';
  return `${plural(r.sections, 'section')} to learn`;
}
