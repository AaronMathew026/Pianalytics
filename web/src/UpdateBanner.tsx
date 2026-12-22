// The Windows app's update notice, under the top bar: "ready, installs when you close the app" with a
// "Restart to update" button, or, for the portable zip (which cannot update itself), a link to the download.
// Android updates itself natively, and the server there reports updates as unsupported, so nothing shows.
import { useEffect, useState } from 'react';
import { api, type UpdateStatus } from './api';
import { IN_APP } from './platform';
import { toast, usePoll } from './ui';

const DISMISSED = 'pianalytics.update-dismissed';

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
}

export function UpdateBanner() {
  const [u, setU] = useState<UpdateStatus | null>(null);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [restarting, setRestarting] = useState(false);
  const refresh = () => api.app().then((a) => setU(a.update), () => undefined);
  useEffect(() => {
    if (!IN_APP) void refresh();
  }, []);
  const working = u?.state === 'checking' || u?.state === 'downloading';
  usePoll(refresh, working ? 5000 : 10 * 60 * 1000, !IN_APP && !!u && u.state !== 'unsupported');

  if (!u || IN_APP || !u.latest) return null;
  async function restart() {
    setRestarting(true);
    try {
      await api.installUpdate();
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
              <b>Pianalytics {u.latest} is ready.</b> <span className="muted">It installs when you close the app, or restart now.</span>
            </>
          )}
        </span>
        {!restarting && u.state === 'ready' && (
          <button type="button" className="btn small primary" onClick={restart}>
            Restart to update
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
        <a className="btn small" href={u.release_page} target="_blank" rel="noreferrer">
          Download
        </a>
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
    idle: 'Checks for updates a few seconds after the app opens, then every 6 hours.',
    checking: 'Checking for updates…',
    up_to_date: 'You have the latest version.',
    available: `Pianalytics ${u.latest} is out.${u.can_install ? '' : ' This copy (the portable zip or a run from source) cannot update itself.'}`,
    downloading: `Downloading Pianalytics ${u.latest}…`,
    ready: `Pianalytics ${u.latest} is downloaded and checked: it installs when you close the app.`,
    installing: `Installing Pianalytics ${u.latest}…`,
    error: `The last check failed: ${u.error ?? 'unknown error'}. It tries again later.`,
  };
  return (
    <p className="small muted" style={{ margin: 0 }}>
      {text[u.state]}
      {when && u.state !== 'checking' ? <span className="faint"> Last checked {when}.</span> : null}
    </p>
  );
}
