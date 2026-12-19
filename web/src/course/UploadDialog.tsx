import { useEffect, useState } from 'react';
import { api, ApiError, type BuildChoice, type ClaudeInfo, type UploadResult } from '../api';
import { IN_APP } from '../platform';
import { navigate, pieceHref } from '../router';
import { Modal, toast } from '../ui';
import { CourseModelFields, FullCourseSteps, initialModels, trimModels } from './CourseModels';

const NO_CLAUDE: ClaudeInfo = { available: false, planner: { enabled: false, model: null }, generator: { enabled: false, model: null } };

/**
 * After choosing MIDI files, exactly two options: the Full AI course (Plan then Generate, by Claude Code) or the
 * quick guide (fast and rough, no generation). How each section is then taught is chosen inside Learn.
 */
export function UploadDialog({ files, onClose, onDone }: { files: File[] | null; onClose: () => void; onDone: () => void }) {
  const [claude, setClaude] = useState<ClaudeInfo | null>(null);
  const [choice, setChoice] = useState<BuildChoice>('full');
  const [models, setModels] = useState(initialModels(null));
  const [busy, setBusy] = useState(false);

  // The choices stay disabled until we know whether Claude Code is here, so the default (the Full AI course
  // when available) never overrides a choice the person already made.
  useEffect(() => {
    if (!files) return;
    setBusy(false);
    setClaude(null);
    let live = true;
    api.claude().then(
      (c) => {
        if (!live) return;
        setClaude(c);
        setModels(initialModels(c));
        setChoice(c.available ? 'full' : 'quick');
      },
      () => live && (setClaude(NO_CLAUDE), setChoice('quick')),
    );
    return () => {
      live = false;
    };
  }, [files]);

  async function build() {
    if (!files) return;
    setBusy(true);
    const done: UploadResult[] = [];
    for (const f of files) {
      try {
        const r = await api.upload(f, choice, choice === 'full' ? trimModels(models) : {});
        done.push(r);
        toast(uploadMessage(r));
      } catch (e) {
        toast(`${f.name}: ${e instanceof ApiError ? e.message : 'upload failed'}`, true);
      }
    }
    setBusy(false);
    onDone();
    onClose();
    if (done.length === 1) navigate(pieceHref(done[0].piece.id));
  }

  const n = files?.length ?? 0;
  const names = files?.map((f) => f.name).join(', ') ?? '';
  const unavailable = claude !== null && !claude.available;
  return (
    <Modal open={!!files} onClose={() => !busy && onClose()} title={n > 1 ? `Build ${n} courses` : 'Build the course'} wide>
      <p className="muted small" style={{ marginTop: -4 }} title={names}>
        {n > 1 ? `${n} files: ` : ''}
        <span className="truncate">{names}</span>
      </p>
      <div className="choices" role="radiogroup" aria-label="How to build the course">
        <button
          type="button"
          role="radio"
          aria-checked={choice === 'full'}
          className="choice"
          disabled={claude === null || unavailable}
          onClick={() => setChoice('full')}
        >
          <span className="choice-head">
            <b>Full AI course</b>
            <span className="badge brass">Plan, then generate</span>
          </span>
          <span className="small muted">Claude Code builds the course in two steps, in the background:</span>
          <FullCourseSteps />
          {unavailable ? (
            <span className="small error-text">
              {IN_APP ? (
                <>The Full AI course needs Claude Code, which runs on a computer. On this phone or tablet, courses use the quick guide.</>
              ) : (
                <>
                  Claude Code was not found on this computer. Install it and sign in (<code>claude</code> in a terminal), then restart Pianalytics.
                </>
              )}
            </span>
          ) : (
            <span className="small faint">
              Takes a few minutes; the quick guide is ready meanwhile, so you can start at once. Billed to your Claude account: two runs, usually
              well under a dollar for a short piece.
            </span>
          )}
        </button>
        <button type="button" role="radio" aria-checked={choice === 'quick'} className="choice" disabled={claude === null} onClick={() => setChoice('quick')}>
          <span className="choice-head">
            <b>Quick guide</b>
            <span className="badge">Fast · no AI</span>
          </span>
          <span className="small muted">
            A fast, rough guide built on this device from the notes themselves: sections, the hard bars and why, mini-sections and drills. No
            generation and no cost.
          </span>
          <span className="small faint">You can build the Full AI course later from the piece's course page.</span>
        </button>
      </div>
      {choice === 'full' && !unavailable && claude !== null && <CourseModelFields value={models} onChange={setModels} />}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={build} disabled={busy || claude === null}>
          {busy ? 'Importing…' : choice === 'full' ? 'Import and build the course' : 'Import with the quick guide'}
        </button>
      </div>
    </Modal>
  );
}

function uploadMessage(r: UploadResult): string {
  const t = `"${r.piece.title}"`;
  if (!r.created && r.course !== 'queued') return `${t} is already in your library`;
  if (r.course === 'queued' || r.course === 'already queued') return `Imported ${t}. Claude Code is planning its course`;
  if (r.course === 'unavailable') return `Imported ${t} with the quick guide (Claude Code is not available)`;
  return `Imported ${t}: ${r.sections} sections`;
}
