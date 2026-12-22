// The update notice, under the top bar: "ready" with a button that installs it, or, for a copy that cannot update
// itself (the portable zip), a link to the download.
import { useState } from 'react';
import type { UpdateStatus } from './api';
import { IN_APP } from './platform';
import { toast } from './ui';
import { checkForUpdate, installUpdate, useUpdate } from './updates';

const DISMISSED = 'pianalytics.update-dismissed';

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
}

export function UpdateBanner() {
  const u = useUpdate();
  const [dismissed, setDismissed] = useState(readDismissed);
  const [restarting, setRestarting] = useState(false);

  if (!u?.latest) return null;
  async function restart() {
    setRestarting(!IN_APP); // Android asks first, and the answer may be no
    try {
      await installUpdate();
    } catch (e) {
      setRestarting(false);
      toast(e instanceof Error ? e.message : 'could not start the update', true);
    }
  }
  if (u.state === 'ready' || u.state === 'installing')
    return (
      <div className="update-banner" role="status">
        <span className="dot" />
        <span>
          {restarting || u.state === 'installing' ? (
            <>
              <b>Installing Pianalytics {u.latest}…</b> <span className="muted">The app closes and opens again in a moment.</span>
            </>
          ) : (
            <>
              <b>Pianalytics {u.latest} is ready.</b> <span className="muted">{IN_APP ? 'Your pieces and progress are kept.' : 'It installs when you close the app, or restart now.'}</span>
            </>
          )}
        </span>
        {!restarting && u.state === 'ready' && (
          <button type="button" className="btn small primary" onClick={restart}>
            {IN_APP ? 'Install' : 'Restart to update'}
          </button>
        )}
      </div>
    );
  if (u.state === 'available' && dismissed !== u.latest)
    return (
      <div className="update-banner" role="status">
        <span className="dot" />
        <span>
          <b>Pianalytics {u.latest} is out.</b>{' '}
          <span className="muted">{u.can_install ? 'Automatic updates are off in Settings.' : 'This copy cannot update itself: download the new version.'}</span>
        </span>
        {u.can_install ? (
          <button type="button" className="btn small" onClick={() => void checkForUpdate(true).catch(() => undefined)}>
            Download
          </button>
        ) : (
          <a className="btn small" href={u.release_page} target="_blank" rel="noreferrer">
            Download
          </a>
        )}
        <button
          type="button"
          className="btn ghost small"
          onClick={() => {
            try {
              localStorage.setItem(DISMISSED, u.latest!);
            } catch {
              /* storage is blocked: it is asked again next time */
            }
            setDismissed(u.latest!);
          }}
        >
          Not now
        </button>
      </div>
    );
  return null;
}

/** Settings: the version, automatic updates and "Check now". */
export function UpdateStatusLine({ u }: { u: UpdateStatus }) {
  const when = u.checked_at ? new Date(u.checked_at * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null;
  const text: Record<UpdateStatus['state'], string> = {
    unsupported: '',
    idle: 'Looks for a new version when the app opens, then every 6 hours.',
    checking: 'Checking for updates…',
    up_to_date: 'You have the latest version.',
    available: `Pianalytics ${u.latest} is out.${u.can_install ? '' : ' This copy (the portable zip or a run from source) cannot update itself.'}`,
    downloading: `Downloading Pianalytics ${u.latest}${u.progress ? `, ${Math.round(u.progress * 100)}%` : ''}`,
    ready: `Pianalytics ${u.latest} is downloaded and checked${IN_APP ? ': ready to install.' : ': it installs when you close the app.'}`,
    installing: `Installing Pianalytics ${u.latest}…`,
    error: `The last check did not work: ${(u.error ?? 'unknown error').replace(/\.$/, '')}. It tries again soon.`,
  };
  return (
    <p className="small muted" style={{ margin: 0 }} role="status">
      {text[u.state]}
      {when && u.state !== 'checking' ? <span className="faint"> Last checked {when}.</span> : null}
    </p>
  );
}
