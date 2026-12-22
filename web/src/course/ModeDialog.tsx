import { useEffect, useState } from 'react';
import { api, type GuideSection, type LessonPrefs, type LessonState } from '../api';
import { barsWord } from '../learn/steps';
import { attempt, Modal } from '../ui';
import { PathPicker } from './PathPicker';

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
    const ok = await attempt(async () => onSaved(await api.saveSectionMode(pieceId, section.id, draft)), 'Not saved');
    setBusy(false);
    if (ok) onClose();
  }
  return (
    <Modal open={open} onClose={onClose} title={section ? `How to learn ${barsWord(section.first_bar, section.last_bar).toLowerCase()}` : 'How to learn'} wide>
      <p className="small muted">For this section. A new section starts with what you chose last.</p>
      <PathPicker value={draft} onChange={setDraft} />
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
