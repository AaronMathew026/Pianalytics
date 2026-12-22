// You: name, pictures, a few words, and the account on the Pianalytics Server that keeps it all in step.
import { Camera, Cloud, CloudOff, Crop as CropIcon, ImagePlus, Palette, RefreshCw, Settings as Gear, Trash2, UsersRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type CloudStatus, type Fact as FactId, type Profile, type ProfileLook } from '../api';
import { setCloud, syncNow, useCloud } from '../cloud';
import { Art, CoverArt, Swatches } from '../covers';
import { fmtMinutes, fmtRelativeDay } from '../format';
import { refreshProfile, saveLook, setProfile, useImage, useProfile } from '../me';
import { PictureEditor, type Picked } from '../PictureEditor';
import { loadBlob, sendPicture } from '../pictures';
import { pieceHref } from '../router';
import { attempt, Avatar, Bar, Confirm, Loading, Menu, Modal, Order, Segmented, Switch, toast, useLoad } from '../ui';

const BANNERS = ['keys', 'roll', 'strings', 'waves', 'staff', 'plain'] as const;
type BannerArt = (typeof BANNERS)[number];
const BANNER_LABEL: Record<BannerArt, string> = { keys: 'Keyboard', roll: 'Falling notes', strings: 'Strings', waves: 'Sound waves', staff: 'Staves', plain: 'Plain' };
const FACTS: [FactId, string][] = [
  ['level', 'Level'],
  ['score', 'Score'],
  ['practised', 'Practised'],
  ['takes', 'Takes'],
  ['streak', 'Days in a row'],
  ['mastered', 'Sections mastered'],
  ['pieces', 'Pieces'],
];
const USUAL: FactId[] = ['level', 'score', 'practised', 'takes', 'streak'];
const bannerOf = (c: ProfileLook) => ((BANNERS as readonly string[]).includes(c.banner ?? '') ? (c.banner as BannerArt) : 'keys');

export default function ProfileScreen() {
  const profile = useProfile();
  const cloud = useCloud();
  const [editing, setEditing] = useState(false);
  const [styling, setStyling] = useState(false);
  const banner = useImage(profile, 'banner'), photo = useImage(profile, 'avatar');
  const library = useLoad(api.library);
  useEffect(() => void refreshProfile(), []);
  if (!profile) return <Loading />;
  const { person, level, streak } = profile;
  const look = person.custom;
  const pieces = library.data?.pieces ?? [];
  const pinned = pieces.find((e) => e.piece.id === look.pin)?.piece;
  const facts = look.facts ?? USUAL;
  const plain: Record<Exclude<FactId, 'level'>, [string, string?]> = {
    score: [profile.lifetime_score.toLocaleString('en-GB')],
    practised: [fmtMinutes(profile.seconds)],
    takes: [profile.takes.toLocaleString('en-GB')],
    streak: [`${streak.current}`, `best ${streak.best}`],
    mastered: [`${pieces.reduce((n, e) => n + e.counts.mastered + e.counts.retained, 0)}`],
    pieces: [`${pieces.length}`],
  };
  return (
    <div className="page">
      <section className="panel profile-card" aria-label="Your profile">
        <div className="banner">
          {banner ? <img src={banner} alt="" /> : <Art kind={bannerOf(look)} colour={look.banner_colour ?? null} />}
          <PictureMenu kind="banner" profile={profile} look={look} />
        </div>
        <div className="profile-body">
          <div className="profile-photo">
            <Avatar name={person.name} image={photo} look={look} />
            <PictureMenu kind="avatar" profile={profile} look={look} />
          </div>
          <div className="grow">
            <h1 dir="auto">{person.name || 'Your name'}</h1>
            <p className="muted" dir="auto" style={{ whiteSpace: 'pre-line' }}>
              {person.bio || `Practising since ${new Date(profile.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`}
            </p>
          </div>
          <div className="row wrap">
            <button type="button" className="btn" onClick={() => setStyling(true)}>
              <Palette aria-hidden="true" /> Customise
            </button>
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              Edit profile
            </button>
          </div>
        </div>
        {pinned && (
          <a className="pinned" href={pieceHref(pinned.id)}>
            <span className="piece-thumb">
              <CoverArt piece={pinned} />
            </span>
            <span className="grow">
              <span className="small muted">Learning now</span>
              <b className="truncate" dir="auto">{pinned.title}</b>
            </span>
          </a>
        )}
        {facts.length > 0 && (
          <dl className="profile-facts">
            {facts.map((f) =>
              f === 'level' ? (
                <div key={f} className="wide">
                  <dt>Level {level.level}</dt>
                  <dd>
                    <Bar value={level.progress} label={`Level ${level.level}`} />
                    <span className="small faint">{(level.next_level_at - level.xp).toLocaleString('en-GB')} XP to the next</span>
                  </dd>
                </div>
              ) : plain[f] ? (
                <Fact key={f} label={FACTS.find(([x]) => x === f)![1]} value={plain[f][0]} note={plain[f][1]} />
              ) : null,
            )}
          </dl>
        )}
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
      <Modal open={styling} onClose={() => (setStyling(false), void syncNow())} title="Customise your profile">
        <Customise profile={profile} pieces={pieces.map((e) => e.piece)} photo={photo} banner={!!banner} />
      </Modal>
    </div>
  );
}

const RADIUS = { circle: '50%', rounded: '24%', square: '6%' };
const MARKS = ['', '♪', '♫', '♭', '♯', '𝄞', '𝄢'];
function Customise({ profile, pieces, photo, banner }: { profile: Profile; pieces: { id: string; title: string }[]; photo: string | null; banner: boolean }) {
  const look = profile.person.custom;
  const set = (p: Partial<ProfileLook>) => void attempt(() => saveLook(p), 'Not saved');
  return (
    <div className="stack customise">
      <h3>Photo</h3>
      <div className="row" style={{ gap: 20 }}>
        <Avatar name={profile.person.name} image={photo} look={look} size={72} />
        <div className="stack" style={{ gap: 12 }}>
          <Segmented label="Shape" value={look.shape ?? 'circle'} onChange={(shape) => set({ shape })} options={[{ value: 'circle', label: 'Round' }, { value: 'rounded', label: 'Soft square' }, { value: 'square', label: 'Square' }]} />
          <Segmented label="Ring" value={look.ring ?? 'none'} onChange={(ring) => set({ ring })} options={[{ value: 'none', label: 'No ring' }, { value: 'thin', label: 'Thin' }, { value: 'thick', label: 'Thick' }]} />
        </div>
      </div>
      {look.ring && look.ring !== 'none' && <Swatches label="Ring colour" none="Accent" value={look.ring_colour ?? null} onChange={(ring_colour) => set({ ring_colour })} />}
      {!photo && (
        <>
          <div className="segmented" role="group" aria-label="Without a photo, show">
            {MARKS.map((m) => (
              <button key={m} type="button" aria-pressed={(look.mark ?? '') === m} aria-label={m ? undefined : 'The first letter of your name'} onClick={() => set({ mark: m })}>
                {m || 'Letter'}
              </button>
            ))}
          </div>
          <Swatches label="Colour behind it" none="Neutral" value={look.mark_colour ?? null} onChange={(mark_colour) => set({ mark_colour })} />
        </>
      )}
      <h3>Banner</h3>
      {banner && <p className="small muted">Your picture is shown. Choosing a pattern takes its place.</p>}
      <div className="cover-kinds banners" role="group" aria-label="Banner pattern">
        {BANNERS.map((b) => (
          <button
            key={b}
            type="button"
            aria-pressed={!banner && bannerOf(look) === b}
            onClick={() =>
              void attempt(async () => {
                await saveLook({ banner: b });
                if (banner) {
                  await api.removeImage('banner');
                  await refreshProfile();
                }
              }, 'Not changed')
            }
          >
            <span className="cover">
              <Art kind={b} colour={look.banner_colour ?? null} />
            </span>
            {BANNER_LABEL[b]}
          </button>
        ))}
      </div>
      {!banner && <Swatches label="Banner colour" none="Your colours" value={look.banner_colour ?? null} onChange={(banner_colour) => set({ banner_colour })} />}
      <h3>Learning now</h3>
      <select className="input" aria-label="The piece shown on your profile" value={look.pin ?? ''} onChange={(e) => set({ pin: e.target.value || null })}>
        <option value="">No piece</option>
        {pieces.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
      <h3>Figures</h3>
      <Order label="Figures on your profile" items={FACTS} value={look.facts ?? USUAL} onChange={(facts) => set({ facts })} />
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
function PictureMenu({ kind, profile, look }: { kind: 'avatar' | 'banner'; profile: Profile; look: ProfileLook }) {
  const input = useRef<HTMLInputElement>(null);
  const [cutting, setCutting] = useState<Blob | null>(null);
  const [fresh, setFresh] = useState(false); // another picture: the old crop does not fit it
  const has = !!profile.person[kind], kept = profile.person.pictures?.[kind];
  const word = kind === 'avatar' ? 'photo' : 'banner';
  const after = async () => {
    await refreshProfile();
    void syncNow();
  };
  const choose = () => input.current?.click();
  async function save({ image, source, crop }: Picked) {
    await api.setImage(kind, image);
    await sendPicture(kind, { kind: 'picture', crop }, null, source);
    await after();
    setCutting(null);
  }
  return (
    <div className="picture-menu">
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        aria-label={`Choose a ${word} picture`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setFresh(true);
          setCutting(f);
        }}
      />
      {has ? (
        <Menu label={`Change your ${word}`} icon={Camera}>
          <button type="button" onClick={choose}>
            <ImagePlus aria-hidden="true" /> Another picture
          </button>
          <button
            type="button"
            onClick={async () => {
              // a picture from before 3.2 has no original: what there is of it can still be cut closer
              const b = (kept?.source && (await loadBlob(`/api/pictures/${kind}?part=source`))) || (await loadBlob(`/api/profile/${kind}`));
              setFresh(!kept?.source);
              if (b) setCutting(b);
              else toast('That picture could not be opened', true);
            }}
          >
            <CropIcon aria-hidden="true" /> Change the crop
          </button>
          <button type="button" className="bad-text" onClick={async () => (await attempt(() => api.removeImage(kind), 'Not removed')) && after()}>
            <Trash2 aria-hidden="true" /> Remove it
          </button>
        </Menu>
      ) : (
        <button type="button" className="btn ghost small icon" aria-label={`Add a ${word} picture`} title={`Add a ${word} picture`} onClick={choose}>
          <Camera />
        </button>
      )}
      <PictureEditor
        open={cutting}
        title={kind === 'avatar' ? 'Your photo' : 'Your banner'}
        kind={kind}
        crop={fresh ? null : kept?.meta.crop}
        radius={kind === 'avatar' ? RADIUS[look.shape ?? 'circle'] : 12}
        onCancel={() => setCutting(null)}
        onDone={save}
      />
    </div>
  );
}

// -- the account ------------------------------------------------------------------------------------------------------
function Account({ cloud }: { cloud: CloudStatus | null }) {
  const [leaving, setLeaving] = useState(false);
  const [managing, setManaging] = useState(false);
  if (!cloud) return null;
  if (!cloud.signed_in) return <SignIn server={cloud.server} />;
  const used = cloud.account ? cloud.account.used_bytes / Math.max(1, cloud.account.quota_bytes) : 0;
  const mb = (n: number) => `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;
  return (
    <section className="panel" style={{ marginTop: 'var(--gap)' }} aria-label="Account">
      <div className="panel-head wrap">
        <h2 className="row">
          {cloud.error ? <CloudOff className="bad-text" aria-hidden="true" /> : <Cloud className="good-text" aria-hidden="true" />} {cloud.username}
        </h2>
        <div className="row wrap">
          <button type="button" className="btn" onClick={() => void syncNow()} disabled={cloud.syncing}>
            <RefreshCw aria-hidden="true" /> {cloud.syncing ? 'Syncing' : 'Sync now'}
          </button>
          <button type="button" className="btn ghost" onClick={() => setManaging(true)}>
            Devices and password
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
      <Modal open={managing} onClose={() => setManaging(false)} title="Devices and password">
        <Manage />
      </Modal>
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
/** Who is signed in to the account, and its password. */
function Manage() {
  const { data, error, reload } = useLoad(api.cloud.sessions);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="stack">
      <h3>Signed in</h3>
      {error && <p className="bad-text" role="alert">{error}</p>}
      <ul className="list">
        {data?.sessions.map((s) => (
          <li key={s.id} className="row" style={{ minHeight: 56 }}>
            <span className="grow">
              {s.device}
              <span className="small muted" style={{ display: 'block' }}>
                {s.current ? 'This device' : `Last here ${fmtRelativeDay(new Date(s.last_seen).toISOString())}`}
              </span>
            </span>
            {!s.current && (
              <button type="button" className="btn small" aria-label={`Sign out ${s.device}`} onClick={async () => (await attempt(() => api.cloud.endSession(s.id), 'Still signed in')) && reload()}>
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setProblem(null);
          try {
            await api.cloud.password(current, next);
            setCurrent('');
            setNext('');
            toast('Password changed. Your other devices have to sign in again');
            reload();
          } catch (x) {
            setProblem(x instanceof Error ? x.message : 'the password could not be changed');
          }
          setBusy(false);
        }}
      >
        <h3>Change the password</h3>
        <label className="field">
          <span>Current password</span>
          <input className="input" type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className="field">
          <span>New password, at least 10 characters</span>
          <input className="input" type="password" required minLength={10} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        {problem && <p className="bad-text" role="alert">{problem}</p>}
        <p className="small muted">Every other device is signed out. Nothing on them is lost.</p>
        <button className="btn primary" disabled={busy} style={{ justifySelf: 'start' }}>
          {busy ? 'Changing' : 'Change password'}
        </button>
      </form>
    </div>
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
