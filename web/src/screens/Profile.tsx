// You: name, pictures, a few words, and the account on the Pianalytics Server that keeps it all in step.
import { Camera, Cloud, CloudOff, ImagePlus, RefreshCw, Settings as Gear, Trash2, UsersRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type CloudStatus, type Profile } from '../api';
import { setCloud, syncNow, useCloud } from '../cloud';
import { fmtMinutes } from '../format';
import { imageUrl, refreshProfile, setProfile, useProfile } from '../me';
import { attempt, Avatar, Bar, Confirm, Loading, Menu, Modal, Segmented, Switch, toast } from '../ui';

const BANNERS = ['keys', 'roll', 'strings', 'plain'] as const;
type BannerArt = (typeof BANNERS)[number];
const BANNER_LABEL: Record<BannerArt, string> = { keys: 'Keyboard', roll: 'Falling notes', strings: 'Strings', plain: 'Plain' };

export default function ProfileScreen() {
  const profile = useProfile();
  const cloud = useCloud();
  const [editing, setEditing] = useState(false);
  useEffect(() => void refreshProfile(), []);
  if (!profile) return <Loading />;
  const { person, level, streak } = profile;
  const banner = imageUrl(profile, 'banner');
  const art = (BANNERS as readonly string[]).includes(person.custom.banner ?? '') ? (person.custom.banner as BannerArt) : 'keys';
  return (
    <div className="page">
      <section className="panel profile-card" aria-label="Your profile">
        <div className="banner">
          {banner ? <img src={banner} alt="" /> : <Art kind={art} />}
          <div className="row">
            <Picture kind="banner" has={!!banner} />
            <Menu label="Banner style" icon={ImagePlus}>
              {BANNERS.map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() =>
                    void attempt(async () => {
                      if (banner) await api.removeImage('banner');
                      setProfile(await api.patchProfile({ custom: { ...person.custom, banner: b } }));
                    }, 'Not saved')
                  }
                >
                  {BANNER_LABEL[b]}
                </button>
              ))}
            </Menu>
          </div>
        </div>
        <div className="profile-body">
          <div className="profile-photo">
            <Avatar name={person.name} image={imageUrl(profile, 'avatar')} />
            <Picture kind="avatar" has={!!person.avatar} />
          </div>
          <div className="grow">
            <h1 dir="auto">{person.name || 'Your name'}</h1>
            <p className="muted" dir="auto" style={{ whiteSpace: 'pre-line' }}>
              {person.bio || `Practising since ${new Date(profile.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`}
            </p>
          </div>
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Edit profile
          </button>
        </div>
        <dl className="profile-facts">
          <div>
            <dt>Level {level.level}</dt>
            <dd>
              <Bar value={level.progress} label={`Level ${level.level}`} />
              <span className="small faint">{(level.next_level_at - level.xp).toLocaleString('en-GB')} XP to the next</span>
            </dd>
          </div>
          <Fact label="Score" value={profile.lifetime_score.toLocaleString('en-GB')} />
          <Fact label="Practised" value={fmtMinutes(profile.seconds)} />
          <Fact label="Takes" value={profile.takes.toLocaleString('en-GB')} />
          <Fact label="Days in a row" value={`${streak.current}`} note={`best ${streak.best}`} />
        </dl>
      </section>
      <Account cloud={cloud} />
      <nav className="tabs-only" aria-label="More">
        <a className="btn" href="#/settings">
          <Gear aria-hidden="true" /> Settings
        </a>
        {cloud?.signed_in && (
          <a className="btn" href="#/community">
            <UsersRound aria-hidden="true" /> Community
          </a>
        )}
      </nav>
      <EditProfile open={editing} profile={profile} onClose={() => setEditing(false)} />
    </div>
  );
}
const Fact = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <div>
    <dt>{label}</dt>
    <dd className="tabular">
      {value} {note && <span className="small faint">{note}</span>}
    </dd>
  </div>
);

function EditProfile({ open, profile, onClose }: { open: boolean; profile: Profile; onClose: () => void }) {
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [visible, setVisible] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(profile.person.name);
    setBio(profile.person.bio);
    setVisible(profile.person.visible);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Edit profile">
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            setProfile(await api.patchProfile({ name: name.trim(), bio: bio.trim(), visible }));
            void syncNow();
            onClose();
          } catch (x) {
            setError(x instanceof Error ? x.message : 'could not be saved');
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={60} autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>About you</span>
          <textarea className="input" rows={3} maxLength={400} value={bio} onChange={(e) => setBio(e.target.value)} />
        </label>
        <Switch checked={visible} onChange={setVisible} label="Show me in the community" />
        <p className="small faint">Only people with an account on your server can see you there.</p>
        {error && (
          <p className="bad-text" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// -- pictures --------------------------------------------------------------------------------------------------------
/** Cut to shape around the middle and made small enough to sync. */
async function shaped(file: File, kind: 'avatar' | 'banner'): Promise<Blob> {
  const [w, h] = kind === 'avatar' ? [512, 512] : [1600, 400];
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error('that picture cannot be read. Use a JPEG, PNG or WebP');
  const k = Math.max(w / image.width, h / image.height);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff'; // a transparent logo is not turned black
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(image, (w - image.width * k) / 2, (h - image.height * k) / 2, image.width * k, image.height * k);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('that picture could not be converted'))), 'image/jpeg', 0.88));
}
function Picture({ kind, has }: { kind: 'avatar' | 'banner'; has: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const word = kind === 'avatar' ? 'photo' : 'banner picture';
  const done = async () => {
    await refreshProfile();
    void syncNow();
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        aria-label={`Choose a ${word}`}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          if (await attempt(async () => api.setImage(kind, await shaped(f, kind)), 'Not changed')) await done();
          setBusy(false);
        }}
      />
      <button type="button" className={kind === 'avatar' ? 'btn icon' : 'btn'} disabled={busy} onClick={() => input.current?.click()} aria-label={`${has ? 'Change' : 'Add'} your ${word}`} title={`${has ? 'Change' : 'Add'} your ${word}`}>
        <Camera aria-hidden="true" />
        {kind === 'banner' && (busy ? 'Saving' : 'Picture')}
      </button>
      {has && kind === 'avatar' && (
        <button type="button" className="btn icon remove" aria-label="Remove your photo" title="Remove your photo" onClick={async () => (await attempt(() => api.removeImage(kind), 'Not removed')) && done()}>
          <Trash2 />
        </button>
      )}
    </>
  );
}

/** The banner when there is no picture: drawn, in the accent colour. */
function Art({ kind }: { kind: BannerArt }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const draw = () => {
      const w = c.clientWidth, h = c.clientHeight, d = Math.min(2, devicePixelRatio || 1);
      if (!w) return;
      c.width = w * d;
      c.height = h * d;
      const x = c.getContext('2d')!;
      const css = getComputedStyle(document.documentElement);
      const gold = css.getPropertyValue('--stage-accent').trim() || '#d0a85c';
      const right = css.getPropertyValue('--right').trim() || gold, left = css.getPropertyValue('--left').trim() || '#6f9fd8';
      x.scale(d, d);
      x.fillStyle = '#17191e';
      x.fillRect(0, 0, w, h);
      let seed = 11;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      if (kind === 'keys') {
        const k = 26;
        for (let i = 0; i * k < w; i++) {
          x.fillStyle = [3, 10, 17, 24, 31, 40].includes(i) ? gold : '#23262d';
          x.fillRect(i * k + 1, h * 0.35, k - 2, h);
        }
        x.fillStyle = '#0f1115';
        for (let i = 0; i * k < w; i++) if (![2, 6].includes(i % 7)) x.fillRect((i + 1) * k - 8, h * 0.35, 16, h * 0.4);
      } else if (kind === 'roll') {
        for (let i = 0; i < w / 14; i++) {
          x.globalAlpha = 0.35 + rnd() * 0.6;
          x.fillStyle = i % 3 ? right : left;
          x.beginPath();
          x.roundRect(i * 14 + rnd() * 6, h * (0.12 + 0.7 * (0.5 + 0.5 * Math.sin(i / 5 + (i % 3 ? 0 : 2.4)))) - 3, 10 + rnd() * 34, 6, 3);
          x.fill();
        }
      } else if (kind === 'strings') {
        for (let i = 0; i < 28; i++) {
          x.globalAlpha = 0.2 + (i / 28) * 0.6;
          x.strokeStyle = gold;
          x.lineWidth = 0.6 + (28 - i) * 0.07;
          x.beginPath();
          x.moveTo(0, (i / 28) * h * 1.2);
          x.quadraticCurveTo(w * 0.45, h * (1.1 - i / 34), w, h * 1.3 - (i / 28) * h * 0.9);
          x.stroke();
        }
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [kind]);
  return <canvas ref={ref} aria-hidden="true" />;
}

// -- the account ------------------------------------------------------------------------------------------------------
function Account({ cloud }: { cloud: CloudStatus | null }) {
  const [leaving, setLeaving] = useState(false);
  if (!cloud) return null;
  if (!cloud.signed_in) return <SignIn server={cloud.server} />;
  const used = cloud.account ? cloud.account.used_bytes / Math.max(1, cloud.account.quota_bytes) : 0;
  const mb = (n: number) => `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;
  return (
    <section className="panel" style={{ marginTop: 'var(--gap)' }} aria-label="Account">
      <div className="panel-head">
        <h2 className="row">
          {cloud.error ? <CloudOff className="bad-text" aria-hidden="true" /> : <Cloud className="good-text" aria-hidden="true" />} {cloud.username}
        </h2>
        <div className="row">
          <button type="button" className="btn" onClick={() => void syncNow()} disabled={cloud.syncing}>
            <RefreshCw aria-hidden="true" /> {cloud.syncing ? 'Syncing' : 'Sync now'}
          </button>
          <button type="button" className="btn ghost" onClick={() => setLeaving(true)}>
            Sign out
          </button>
        </div>
      </div>
      <p className={cloud.error ? 'bad-text' : 'muted'} role="status">
        {cloud.error
          ? `The last sync did not work: ${cloud.error}. Your practice is safe on this device and goes across next time.`
          : cloud.last_sync
            ? `In step with ${host(cloud.server)}, last at ${new Date(cloud.last_sync).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.`
            : `Signed in to ${host(cloud.server)}.`}
      </p>
      {cloud.account && (
        <div style={{ maxWidth: 360, marginTop: 16 }}>
          <Bar value={used} label="Storage used" />
          <p className="small muted" style={{ marginTop: 6 }}>
            {mb(cloud.account.used_bytes)} of {mb(cloud.account.quota_bytes)} used
          </p>
        </div>
      )}
      <Confirm
        open={leaving}
        title="Sign out on this device?"
        action="Sign out"
        onClose={() => setLeaving(false)}
        onConfirm={async () => {
          setLeaving(false);
          await attempt(async () => setCloud(await api.cloud.signOut()), 'Still signed in');
        }}
      >
        Everything stays on this device and in your account. The two stop syncing until you sign in again. Someone else who signs in here is asked before anything is joined to their account.
      </Confirm>
    </section>
  );
}
const host = (url: string | null) => url?.replace(/^https?:\/\//, '') ?? 'your server';

function SignIn({ server: known }: { server: string | null }) {
  const [mode, setMode] = useState<'in' | 'new'>('in');
  const [server, setServer] = useState(known ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null); // another account's practice is on this device
  async function send(add = false) {
    if (mode === 'new' && !/^[a-z0-9_]{3,24}$/i.test(username.trim())) return setError('A user name has 3 to 24 letters, digits or underscores');
    setBusy(true);
    setError(null);
    setOther(null);
    try {
      setCloud(await api.cloud.signIn({ server: server.trim(), username: username.trim(), password, create: mode === 'new', add }));
      setPassword('');
      toast(mode === 'new' ? 'Your account is ready' : 'Signed in');
      await syncNow();
    } catch (x) {
      if (x instanceof ApiError && (x.detail as { code?: string } | null)?.code === 'other_account') setOther(x.message);
      else setError(x instanceof Error ? x.message : 'could not sign in');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel" style={{ marginTop: 'var(--gap)' }} aria-label="Account">
      <h2>Your account</h2>
      <Confirm open={!!other} title="Bring this device's practice along?" action={`Add it to ${username.trim()}`} onClose={() => setOther(null)} onConfirm={() => void send(true)}>
        {other && other[0].toUpperCase() + other.slice(1)}. If you go on, its pieces, progress and profile are joined with those of {username.trim()}, on every device. To
        keep the two apart, cancel and use another device or another user on this computer.
      </Confirm>
      <p className="muted" style={{ maxWidth: '60ch', margin: '4px 0 16px' }}>
        Sign in to your own Pianalytics Server to keep pieces, courses, progress and settings the same on every device. It is reached over Tailscale only, so this
        device must be on the same tailnet. Without an account everything stays here.
      </p>
      <form
        className="stack"
        style={{ maxWidth: 420 }}
        onSubmit={async (e) => {
          e.preventDefault();
          await send();
        }}
      >
        <Segmented
          label="Account"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'in', label: 'Sign in' },
            { value: 'new', label: 'Create an account' },
          ]}
        />
        <label className="field">
          <span>Server address</span>
          <input className="input" required value={server} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://name.tailnet.ts.net:8444" onChange={(e) => setServer(e.target.value)} />
        </label>
        <label className="field">
          <span>User name</span>
          <input className="input" required value={username} autoComplete="username" autoCapitalize="none" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className="field">
          <span>Password{mode === 'new' && ', at least 10 characters'}</span>
          <input className="input" required type="password" minLength={mode === 'new' ? 10 : undefined} value={password} autoComplete={mode === 'new' ? 'new-password' : 'current-password'} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && (
          <p className="bad-text" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy} style={{ justifySelf: 'start' }}>
          {busy ? 'Connecting' : mode === 'new' ? 'Create account' : 'Sign in'}
        </button>
      </form>
    </section>
  );
}
