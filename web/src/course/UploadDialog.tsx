import { useEffect, useState } from 'react';
import { api, ApiError, type BuildChoice, type ClaudeInfo, type UploadResult } from '../api';
import { navigate, pieceHref } from '../router';
import { Modal, toast } from '../ui';

export const MODEL_SUGGESTIONS = ['sonnet', 'opus', 'haiku'];

/** After choosing MIDI files: how should the course be written? Claude Code, or the quick rule-based guide. */
export function UploadDialog({ files, onClose, onDone }: { files: File[] | null; onClose: () => void; onDone: () => void }) {
  const [claude, setClaude] = useState<ClaudeInfo | null>(null);
  const [choice, setChoice] = useState<BuildChoice>('claude');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);

  // The choices stay disabled until we know whether Claude Code is here, so the default (Claude when
  // available) never overrides a choice the person already made.
  useEffect(() => {
    if (!files) return;
    setBusy(false);
    setClaude(null);
    let live = true;
    api.claude().then(
      (c) => {
        if (!live) return;
        setClaude(c);
        setModel(c.model ?? '');
        setChoice(c.available ? 'claude' : 'quick');
      },
      () => live && (setClaude({ available: false, role_enabled: false, model: null }), setChoice('quick')),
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
        const r = await api.upload(f, choice, choice === 'claude' ? model.trim() || undefined : undefined);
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
      <div className="choices" role="radiogroup" aria-label="How to write the course">
        <button
          type="button"
          role="radio"
          aria-checked={choice === 'claude'}
          className="choice"
          disabled={claude === null || unavailable}
          onClick={() => setChoice('claude')}
        >
          <span className="choice-head">
            <b>Claude Code writes the course</b>
            {!unavailable && <span className="badge brass">Recommended</span>}
          </span>
          <span className="small muted">
            Claude reads every bar. It splits the piece at real phrase endings and names the hard spots and why they are hard. Then it writes
            fingering, drills, and a tip for every mini-section. This takes a minute or two in the background. You can start on the quick guide
            while you wait.
          </span>
          {unavailable ? (
            <span className="small error-text">
              Claude Code was not found on this computer. Install it and sign in (<code>claude</code> in a terminal), then restart Pianalytics.
            </span>
          ) : (
            <span className="small faint">Billed to your Claude account. A short piece usually costs well under a dollar.</span>
          )}
        </button>
        <button type="button" role="radio" aria-checked={choice === 'quick'} className="choice" disabled={claude === null} onClick={() => setChoice('quick')}>
          <span className="choice-head">
            <b>Quick guide</b>
            <span className="badge">Instant · free</span>
          </span>
          <span className="small muted">
            Built on this computer from the notes themselves: how dense each bar is, the runs, leaps and stretches. No AI and no cost. You can ask
            Claude Code to rewrite it later from the course page.
          </span>
        </button>
      </div>
      {choice === 'claude' && !unavailable && (
        <label className="field" style={{ marginTop: 16, maxWidth: 320 }}>
          <span>Model</span>
          <input
            className="input"
            list="model-suggestions"
            placeholder="Claude Code's default"
            value={model}
            spellCheck={false}
            onChange={(e) => setModel(e.target.value)}
          />
          <datalist id="model-suggestions">
            {MODEL_SUGGESTIONS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
      )}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={build} disabled={busy || claude === null}>
          {busy ? 'Importing…' : choice === 'claude' ? 'Import and ask Claude' : 'Import'}
        </button>
      </div>
    </Modal>
  );
}

function uploadMessage(r: UploadResult): string {
  const t = `"${r.piece.title}"`;
  if (!r.created && r.claude !== 'queued') return `${t} is already in your library`;
  if (r.claude === 'queued' || r.claude === 'already queued') return `Imported ${t}. Claude Code is writing its course`;
  if (r.claude === 'unavailable') return `Imported ${t} with the quick guide (Claude Code is not available)`;
  return `Imported ${t}: ${r.sections} sections`;
}
