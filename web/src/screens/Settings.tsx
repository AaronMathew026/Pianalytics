import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, type AppInfo, type MidiPorts, type Role, type Settings, type SettingsPayload } from '../api';
import { IN_APP } from '../platform';
import { UpdateStatusLine } from '../UpdateBanner';
import { BackButton, LoadError, Segmented, Switch, toast, useLoad } from '../ui';

const ROLE_LABEL: Record<Role, string> = { planner: 'Planner', generator: 'Generator', coach: 'Coach', recap: 'Recap' };

type FieldErrors = Record<string, string>;

function errorsFrom(e: unknown): FieldErrors {
  if (e instanceof ApiError && Array.isArray(e.detail))
    return Object.fromEntries((e.detail as { loc: (string | number)[]; msg: string }[]).map((d) => [d.loc.join('.'), d.msg]));
  return { _: e instanceof Error ? e.message : 'could not save' };
}

export function SettingsScreen({ onSaved }: { onSaved: (s: Settings) => void }) {
  const { data, error, reload } = useLoad(api.settings);
  const [saved, setSaved] = useState<SettingsPayload | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data) {
      setSaved(data);
      setDraft(structuredClone(data.settings));
    }
  }, [data]);
  const dirty = useMemo(() => !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved.settings), [draft, saved]);

  if (error) return <div className="page"><LoadError error={error} retry={reload} /></div>;
  if (!draft || !saved) return <div className="page" aria-busy="true" />;

  const set = (fn: (s: Settings) => void) =>
    setDraft((d) => {
      const next = structuredClone(d!);
      fn(next);
      return next;
    });

  async function save() {
    setSaving(true);
    try {
      const r = await api.patchSettings(draft!);
      setSaved(r);
      setDraft(structuredClone(r.settings));
      setErrors({});
      onSaved(r.settings);
      toast('Settings saved');
    } catch (e) {
      setErrors(errorsFrom(e));
      toast('Some settings were not saved: check the highlighted fields', true);
    } finally {
      setSaving(false);
    }
  }

  const anyModelOn = (Object.keys(draft.routing) as Role[]).some((r) => draft.routing[r].enabled);
  const preset = saved.meta.strictness[draft.strictness];

  return (
    <div className="page">
      <BackButton fallback="#/" fallbackLabel="Home" />
      <div className="page-head">
        <div>
          <div className="eyebrow">Settings</div>
          <h1>Settings</h1>
          <p>Stored on this device with your library.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn ghost" disabled={!dirty || saving} onClick={() => { setDraft(structuredClone(saved.settings)); setErrors({}); }}>
            Discard
          </button>
          <button className="btn primary" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
          </button>
        </div>
      </div>
      {errors._ && <p className="error-text">{errors._}</p>}

      <div className="grid">
        <section className="panel" aria-labelledby="routing-h">
          <div className="panel-head">
            <h2 id="routing-h">Model routing</h2>
            <span className={`badge ${anyModelOn ? 'brass' : ''}`}>{anyModelOn ? 'Model runs on' : 'All off: rule-based only, no model costs'}</span>
          </div>
          <p className="muted small" style={{ marginTop: -6 }}>
            Each role runs headless Claude Code (<code>claude -p</code>) in the background, never while you play. A model name is passed as
            <code> --model</code>; leave it empty for the CLI's default. Runs are billed to the signed-in Claude account.
          </p>
          <table className="plain">
            <thead>
              <tr>
                <th style={{ width: '38%' }}>Role</th>
                <th>On</th>
                <th style={{ width: '30%' }}>Model</th>
                <th>Fall back to rules if it fails</th>
              </tr>
            </thead>
            <tbody>
              {saved.meta.roles.map(({ id, purpose }) => {
                const r = draft.routing[id];
                const err = errors[`routing.${id}.model`];
                return (
                  <tr key={id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{ROLE_LABEL[id]}</div>
                      <div className="small muted">{purpose}</div>
                    </td>
                    <td>
                      <Switch checked={r.enabled} onChange={(v) => set((s) => void (s.routing[id].enabled = v))} label={<span className="sr-only">{ROLE_LABEL[id]} on</span>} />
                    </td>
                    <td>
                      <input
                        className="input"
                        aria-label={`${ROLE_LABEL[id]} model`}
                        aria-invalid={!!err}
                        placeholder="CLI default"
                        value={r.model}
                        spellCheck={false}
                        onChange={(e) => set((s) => void (s.routing[id].model = e.target.value.trim()))}
                      />
                      {err && <div className="error-text">{err}</div>}
                    </td>
                    <td>
                      <Switch checked={r.fallback} onChange={(v) => set((s) => void (s.routing[id].fallback = v))} label={<span className="sr-only">{ROLE_LABEL[id]} fallback</span>} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <section className="panel" aria-labelledby="audio-h">
            <h2 id="audio-h">Audio</h2>
            <div className="grid" style={{ gap: 18 }}>
              <label className="field">
                <span>Volume · {Math.round(draft.audio.volume * 100)}%</span>
                <input type="range" min={0} max={1} step={0.01} value={draft.audio.volume} onChange={(e) => set((s) => void (s.audio.volume = +e.target.value))} />
              </label>
              <label className="field">
                <span>Room reverb · {Math.round(draft.audio.reverb * 100)}%</span>
                <input type="range" min={0} max={1} step={0.01} value={draft.audio.reverb} onChange={(e) => set((s) => void (s.audio.reverb = +e.target.value))} />
              </label>
              <Switch checked={draft.audio.play_target} onChange={(v) => set((s) => void (s.audio.play_target = v))} label="Play the piece in Watch, demos and replays" />
              <Switch checked={draft.audio.play_input} onChange={(v) => set((s) => void (s.audio.play_input = v))} label="Sound my own notes (virtual keyboard or a silent piano)" />
            </div>
          </section>

          <MidiPanel draft={draft} set={set} error={errors['midi.input_port']} />

          <UpdatesPanel draft={draft} set={set} />

          <section className="panel" aria-labelledby="theme-h">
            <h2 id="theme-h">Appearance</h2>
            <Segmented
              label="Theme"
              value={draft.theme}
              options={[{ value: 'dark', label: 'Dusk (dark)' }, { value: 'light', label: 'Daylight (light)' }]}
              onChange={(v) => set((s) => void (s.theme = v))}
            />
          </section>

          <section className="panel" aria-labelledby="strict-h">
            <h2 id="strict-h">Strictness</h2>
            <Segmented
              label="Strictness"
              value={draft.strictness}
              options={[{ value: 'gentle', label: 'Gentle' }, { value: 'standard', label: 'Standard' }, { value: 'strict', label: 'Strict' }]}
              onChange={(v) => set((s) => void (s.strictness = v))}
            />
            <table className="plain" style={{ marginTop: 16 }}>
              <tbody>
                <tr><td className="muted">Good within</td><td>±{preset.good_ms} ms</td></tr>
                <tr><td className="muted">Early or late within</td><td>±{preset.outer_ms} ms (beyond: wrong)</td></tr>
                <tr><td className="muted">Clean run needs</td><td>{Math.round(preset.note_accuracy * 100)}% of notes</td></tr>
                <tr><td className="muted">Tempo within</td><td>{Math.round(preset.tempo_tolerance * 100)}% of the target</td></tr>
                <tr><td className="muted">Timing within</td><td>±{Math.round(preset.timing_tolerance * 100)}% of a beat on average</td></tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </div>
  );
}

function UpdatesPanel({ draft, set }: { draft: Settings; set: (fn: (s: Settings) => void) => void }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => void api.app().then(setInfo, () => undefined), []);
  async function check() {
    setChecking(true);
    try {
      const r = await api.checkUpdate();
      setInfo((i) => (i ? { ...i, update: r.update } : i));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'could not check', true);
    } finally {
      setChecking(false);
    }
  }
  const u = info?.update;
  const desktop = !!u && u.state !== 'unsupported';
  return (
    <section className="panel" aria-labelledby="updates-h">
      <div className="panel-head">
        <h2 id="updates-h">Updates</h2>
        {info && <span className="badge">Version {info.version}</span>}
      </div>
      <div className="grid" style={{ gap: 14 }}>
        {IN_APP ? (
          <p className="small muted" style={{ margin: 0 }}>
            The app checks for a new version each time it opens, downloads it and asks you to install it. Android shows its own confirmation before
            installing.
          </p>
        ) : desktop ? (
          <>
            <Switch
              checked={draft.updates.auto}
              onChange={(v) => set((s) => void (s.updates.auto = v))}
              label="Update automatically: download new versions and install them when the app closes"
            />
            <UpdateStatusLine u={u} />
            <div>
              <button className="btn small" onClick={check} disabled={checking || u.state === 'checking' || u.state === 'downloading'}>
                {checking ? 'Checking…' : 'Check now'}
              </button>
            </div>
          </>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            Running from source: update with <code>git pull</code>. The Windows app updates itself.
          </p>
        )}
      </div>
    </section>
  );
}

function MidiPanel({ draft, set, error }: { draft: Settings; set: (fn: (s: Settings) => void) => void; error?: string }) {
  const [ports, setPorts] = useState<MidiPorts | null>(null);
  const refresh = () => api.midiPorts().then(setPorts, () => setPorts({ available: false, ports: [], error: 'could not ask the server' }));
  useEffect(() => void refresh(), []);
  const listed = ports?.ports ?? [];
  const stale = draft.midi.input_port && !listed.includes(draft.midi.input_port);
  return (
    <section className="panel" aria-labelledby="midi-h">
      <div className="panel-head">
        <h2 id="midi-h">MIDI device</h2>
        <button className="btn small ghost" onClick={refresh}>Refresh</button>
      </div>
      <div className="grid" style={{ gap: 18 }}>
        <label className="field">
          <span>Piano input port</span>
          <select className="input" aria-invalid={!!error} value={draft.midi.input_port ?? ''} onChange={(e) => set((s) => void (s.midi.input_port = e.target.value || null))}>
            <option value="">First port found</option>
            {listed.map((p) => <option key={p} value={p}>{p}</option>)}
            {stale && <option value={draft.midi.input_port!}>{draft.midi.input_port} (not connected)</option>}
          </select>
          {ports && !ports.available && <span className="small faint">USB MIDI unavailable on the server: {ports.error}</span>}
          {ports?.available && listed.length === 0 && <span className="small faint">No MIDI inputs found. Connect the piano by USB and switch it on, then Refresh.</span>}
          {error && <span className="error-text">{error}</span>}
        </label>
        <div className="field">
          <span>Default input when practising</span>
          <Segmented
            label="Default input"
            value={draft.midi.default_source}
            options={[{ value: 'midi', label: 'MIDI piano' }, { value: 'virtual', label: 'Virtual keyboard' }, { value: 'simulator', label: 'Simulator' }]}
            onChange={(v) => set((s) => void (s.midi.default_source = v))}
          />
        </div>
      </div>
    </section>
  );
}
