// Every setting takes effect as it is changed; nothing here has a Save button.
import { Pause, Play, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type AppInfo, type MidiPorts, type Role, type Settings, type SettingsPayload, type Widget } from '../api';
import { getPiano } from '../audio/piano';
import { SOURCE_LABEL, type Source } from '../learn/input';
import { IN_APP, TOUCH } from '../platform';
import { contrast, loadSettings, updateSettings, useSettings } from '../prefs';
import { useAddress } from '../router';
import { useKeys } from '../skills/keys';
import { attempt, LoadError, Loading, Modal, PageHead, Segmented, Switch, useLoad } from '../ui';
import { UpdateStatusLine } from '../UpdateBanner';
import { playClick } from '../viz/transport';
import { Clock, Loop, Stage } from '../viz/visualiser';

const PARTS = [
  { id: 'look', label: 'Appearance' },
  { id: 'notes', label: 'Falling notes' },
  { id: 'practice', label: 'Practice' },
  { id: 'piano', label: 'Piano and MIDI' },
  { id: 'sound', label: 'Sound' },
  { id: 'ai', label: 'Claude Code' },
  { id: 'about', label: 'About' },
] as const;
type Part = (typeof PARTS)[number]['id'];

export default function SettingsScreen() {
  const data = useSettings();
  const { error, reload } = useLoad(() => (data ? Promise.resolve() : loadSettings()));
  const [view, setView] = useAddress({ part: 'look' });
  const part = (PARTS.find((p) => p.id === view.part && (p.id !== 'ai' || !IN_APP))?.id ?? 'look') as Part;
  const setPart = (part: Part) => setView({ part });
  if (!data) return error ? <div className="page"><LoadError error={error} retry={reload} /></div> : <Loading />;
  const s = data.settings;
  return (
    <div className="page">
      <PageHead title="Settings">Changes are kept as you make them.</PageHead>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings">
          {PARTS.filter((p) => p.id !== 'ai' || !IN_APP).map((p) => (
            <button key={p.id} type="button" aria-current={part === p.id} onClick={() => setPart(p.id)}>
              {p.label}
            </button>
          ))}
        </nav>
        <section className="panel" aria-label={PARTS.find((p) => p.id === part)!.label} key={part}>
          {part === 'look' && <Look s={s} />}
          {part === 'notes' && <Notes s={s} />}
          {part === 'practice' && <Practice data={data} />}
          {part === 'piano' && <Midi s={s} />}
          {part === 'sound' && <Sounds s={s} />}
          {part === 'ai' && <Ai data={data} />}
          {part === 'about' && <About s={s} />}
        </section>
      </div>
    </div>
  );
}

function Row({ title, note, children }: { title: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="setting">
      <div>
        <div>{title}</div>
        {note && <div className="small muted">{note}</div>}
      </div>
      <div className="control">{children}</div>
    </div>
  );
}
const Toggle = ({ title, note, value, onChange }: { title: string; note?: ReactNode; value: boolean; onChange: (v: boolean) => void }) => (
  <Row title={title} note={note}>
    <Switch checked={value} onChange={onChange} label={<span className="sr-only">{title}</span>} />
  </Row>
);
function Slider({ title, note, value, min, max, step, show, onChange }: { title: string; note?: ReactNode; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <Row title={title} note={note}>
      <span className="row">
        <input type="range" aria-label={title} aria-valuetext={show} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
        <span className="tabular small" style={{ minWidth: 52, textAlign: 'right' }}>
          {show}
        </span>
      </span>
    </Row>
  );
}
function Colour({ title, note, value, presets, onChange }: { title: string; note?: ReactNode; value: string; presets: [string, string][]; onChange: (v: string) => void }) {
  return (
    <Row title={title} note={note}>
      <div className="swatches" role="group" aria-label={title}>
        {presets.map(([c, name]) => (
          <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={name} title={name} aria-pressed={value.toLowerCase() === c} onClick={() => onChange(c)} />
        ))}
        <input type="color" aria-label={`${title}: another colour`} title="Another colour" value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
    </Row>
  );
}

const WIDGETS: [Widget, string][] = [
  ['plan', "Today's plan"],
  ['goal', 'Daily goal'],
  ['week', 'Your week'],
  ['reviews', 'Due for review'],
  ['recent', 'Recently played'],
];
function Look({ s }: { s: Settings }) {
  const a = s.appearance;
  const set = (p: Partial<Settings['appearance']>) => updateSettings({ appearance: p });
  return (
    <>
      <h2>Appearance</h2>
      <Row title="Theme">
        <Segmented label="Theme" value={s.theme} onChange={(theme) => updateSettings({ theme })} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'As the device' }]} />
      </Row>
      <Row title="Background">
        <Segmented
          label="Background"
          value={a.surface}
          onChange={(surface) => set({ surface })}
          options={[{ value: 'graphite', label: 'Graphite' }, { value: 'warm', label: 'Warm' }, { value: 'ink', label: 'Ink' }, { value: 'midnight', label: s.theme === 'light' ? 'White' : 'Black' }]}
        />
      </Row>
      <Colour
        title="Accent"
        note="Made lighter or darker where text needs it"
        value={a.accent}
        presets={[['#d0a85c', 'Brass'], ['#c9805f', 'Copper'], ['#7fa88a', 'Sage'], ['#6f9fd8', 'Blue'], ['#b08bc4', 'Heather'], ['#b9bcc4', 'Silver']]}
        onChange={(accent) => set({ accent })}
      />
      <Slider title="Text size" value={a.text_size} min={0.85} max={1.3} step={0.05} show={`${Math.round(a.text_size * 100)}%`} onChange={(text_size) => set({ text_size })} />
      <Row title="Spacing">
        <Segmented label="Spacing" value={a.density} onChange={(density) => set({ density })} options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
      </Row>
      <Row title="Motion" note="Calm keeps fades and drops everything that moves">
        <Segmented label="Motion" value={a.motion} onChange={(motion) => set({ motion })} options={[{ value: 'full', label: 'Full' }, { value: 'calm', label: 'Calm' }, { value: 'off', label: 'None' }]} />
      </Row>
      <h3 style={{ marginTop: 24 }}>On the Today page</h3>
      {WIDGETS.map(([w, label]) => (
        <Toggle key={w} title={label} value={a.widgets.includes(w)} onChange={(on) => set({ widgets: WIDGETS.map(([x]) => x).filter((x) => (x === w ? on : a.widgets.includes(x))) })} />
      ))}
    </>
  );
}

function Notes({ s }: { s: Settings }) {
  const g = s.stage;
  const set = (p: Partial<Settings['stage']>) => updateSettings({ stage: p });
  const faint = (c: string) => (contrast(c, '#0f1115') < 3 ? <span className="bad-text">Hard to see on the dark stage</span> : undefined);
  const alike = [1, 3, 5].reduce((d, i) => d + Math.abs(parseInt(g.right.slice(i, i + 2), 16) - parseInt(g.left.slice(i, i + 2), 16)), 0) < 90;
  return (
    <>
      <h2 style={{ marginBottom: 12 }}>Falling notes</h2>
      <StagePreview />
      <Colour title="Right hand" note={faint(g.right)} value={g.right} presets={[['#d9a75a', 'Amber'], ['#e08a6b', 'Coral'], ['#84b98f', 'Green'], ['#e3d3b0', 'Ivory']]} onChange={(right) => set({ right })} />
      <Colour title="Left hand" note={faint(g.left) ?? (alike ? <span className="bad-text">Hard to tell from the right hand</span> : undefined)} value={g.left} presets={[['#6f9fd8', 'Blue'], ['#5fb3b3', 'Teal'], ['#a98fd0', 'Violet'], ['#9aa3b2', 'Steel']]} onChange={(left) => set({ left })} />
      <Row title="Shape">
        <Segmented label="Shape" value={g.shape} onChange={(shape) => set({ shape })} options={[{ value: 'rounded', label: 'Rounded' }, { value: 'square', label: 'Square' }, { value: 'pill', label: 'Pill' }]} />
      </Row>
      <Row title="Names on the notes">
        <Segmented label="Names on the notes" value={g.names} onChange={(names) => set({ names })} options={[{ value: 'off', label: 'None' }, { value: 'letters', label: 'C D E' }, { value: 'solfege', label: 'Do Re Mi' }]} />
      </Row>
      <Toggle title="Names on the keys" value={g.key_names} onChange={(key_names) => set({ key_names })} />
      {!TOUCH && <Toggle title="Computer keys on the keys" note="The letter that plays each key, when no piano is connected" value={g.key_letters} onChange={(key_letters) => set({ key_letters })} />}
      <Toggle title="Beat lines" value={g.beat_lines} onChange={(beat_lines) => set({ beat_lines })} />
      <Slider title="Speed" note="How much music is on screen at once. Less falls faster." value={g.lookahead} min={1} max={8} step={0.5} show={`${g.lookahead} s`} onChange={(lookahead) => set({ lookahead })} />
    </>
  );
}
/** A few bars falling on a small stage, drawn with the settings as they are. */
function StagePreview() {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useRef(document.documentElement.dataset.motion !== 'full' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const [playing, setPlaying] = useState(!still.current);
  const clock = useRef<Clock | null>(null);
  useEffect(() => {
    const stage = new Stage(ref.current!), c = (clock.current = new Clock());
    const right = [72, 76, 79, 76, 74, 77, 81, 77, 72, 76, 79, 84], left = [48, 55, 50, 57, 48, 52];
    const notes = [
      ...right.map((pitch, i) => ({ id: i, pitch, start: 0.6 + i * 0.5, end: 0.6 + i * 0.5 + 0.45, hand: 'R' as const, velocity: 80, bar: 1 })),
      ...left.map((pitch, i) => ({ id: 100 + i, pitch, start: 0.6 + i, end: 0.6 + i + 0.95, hand: 'L' as const, velocity: 80, bar: 1 })),
    ].sort((a, b) => a.start - b.start);
    stage.setNotes(notes, [0, 1, 2].map((i) => ({ number: i + 1, time: 0.6 + i * 2, beats: 4, end: 2.6 + i * 2 })), [48, 84]);
    const loop = new Loop(c);
    loop.add(stage);
    loop.start();
    if (still.current) c.seek(1.5);
    else c.play();
    const back = window.setInterval(() => c.now() > 7 && c.seek(0), 100);
    return () => {
      window.clearInterval(back);
      loop.stop();
    };
  }, []);
  return (
    <div className="stage-preview" style={{ position: 'relative' }}>
      <canvas ref={ref} style={{ width: '100%', height: '100%', display: 'block' }} role="img" aria-label="Preview of the falling notes" />
      <button
        type="button"
        className="btn icon"
        style={{ position: 'absolute', right: 8, top: 8 }}
        aria-label={playing ? 'Pause the preview' : 'Play the preview'}
        onClick={() => {
          if (playing) clock.current?.pause();
          else clock.current?.play();
          setPlaying(!playing);
        }}
      >
        {playing ? <Pause /> : <Play />}
      </button>
    </div>
  );
}

function Practice({ data }: { data: SettingsPayload }) {
  const s = data.settings, p = s.practice, now = data.meta.strictness[s.strictness];
  const set = (x: Partial<Settings['practice']>) => updateSettings({ practice: x });
  const amounts = p.goal === 'minutes' ? [5, 10, 15, 20, 30, 45, 60, 90] : [20, 50, 100, 150, 200, 300, 500];
  return (
    <>
      <h2>Practice</h2>
      <Row title="Daily goal">
        <span className="row">
          <Segmented label="Daily goal in" value={p.goal} onChange={(goal) => set({ goal, goal_amount: goal === 'minutes' ? 15 : 100 })} options={[{ value: 'minutes', label: 'Minutes' }, { value: 'xp', label: 'XP' }]} />
          <select className="input" style={{ width: 'auto' }} aria-label="Daily goal" value={p.goal_amount} onChange={(e) => set({ goal_amount: Number(e.target.value) })}>
            {[...new Set([...amounts, p.goal_amount])].sort((a, b) => a - b).map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </span>
      </Row>
      <Row title="Count-in" note="Before you play in time">
        <Segmented label="Count-in" value={String(p.count_in)} onChange={(v) => set({ count_in: Number(v) })} options={[{ value: '0', label: 'None' }, { value: '1', label: '1 bar' }, { value: '2', label: '2 bars' }]} />
      </Row>
      <Toggle title="Metronome" note="Clicks through the music as well as the count-in" value={p.metronome} onChange={(metronome) => set({ metronome })} />
      <Slider title="Metronome volume" value={p.metronome_volume} min={0} max={1} step={0.05} show={`${Math.round(p.metronome_volume * 100)}%`} onChange={(metronome_volume) => set({ metronome_volume })} />
      <Row title="How strict" note={`A clean run needs ${Math.round(now.note_accuracy * 100)}% of the notes, and a note is on time within ${now.good_ms} ms`}>
        <Segmented label="How strict" value={s.strictness} onChange={(strictness) => updateSettings({ strictness })} options={[{ value: 'gentle', label: 'Gentle' }, { value: 'standard', label: 'Standard' }, { value: 'strict', label: 'Strict' }]} />
      </Row>
      <Toggle title="Follow my timing" note="If you drift or roll a chord, notes are still matched to the right place" value={s.midi.follow} onChange={(follow) => updateSettings({ midi: { follow } })} />
    </>
  );
}

function Midi({ s }: { s: Settings }) {
  const [ports, setPorts] = useState<MidiPorts | null>(null);
  const [asking, setAsking] = useState(false);
  const [measure, setMeasure] = useState(false);
  const refresh = () => {
    setAsking(true);
    return api
      .midiPorts()
      .then(setPorts, (e: Error) => setPorts({ available: false, ports: [], error: e.message, suggested: null }))
      .finally(() => setAsking(false));
  };
  useEffect(() => void refresh(), []);
  const m = s.midi, listed = ports?.ports ?? [];
  const set = (x: Partial<Settings['midi']>) => updateSettings({ midi: x });
  return (
    <>
      <h2>Piano and MIDI</h2>
      <Row
        title="Piano"
        note={!ports ? 'Looking for pianos' : !ports.available ? `USB MIDI is not available: ${ports.error}` : listed.length ? undefined : 'None found. Plug it in by USB, switch it on, then look again.'}
      >
        <span className="row">
          <select className="input" style={{ width: 'auto', maxWidth: 240 }} aria-label="Piano" value={m.input_port ?? ''} onChange={(e) => set({ input_port: e.target.value || null })}>
            <option value="">{ports?.suggested ? `Automatic (${ports.suggested})` : 'Automatic'}</option>
            {listed.map((p) => (
              <option key={p}>{p}</option>
            ))}
            {m.input_port && !listed.includes(m.input_port) && <option value={m.input_port}>{m.input_port} (not connected)</option>}
          </select>
          <button type="button" className="btn ghost icon" aria-label="Look again" title="Look again" onClick={() => void refresh()} disabled={asking}>
            <RefreshCw />
          </button>
        </span>
      </Row>
      <Row title="Start lessons with">
        <select className="input" aria-label="Start lessons with" value={m.default_source} onChange={(e) => set({ default_source: e.target.value as Source })}>
          {(['midi', 'virtual', 'simulator'] as Source[]).map((x) => (
            <option key={x} value={x}>
              {SOURCE_LABEL[x]}
            </option>
          ))}
        </select>
      </Row>
      <Slider
        title="Delay"
        note="If you are marked late when you feel on the beat, sound or cable adds a delay. Measure it, or set it here."
        value={m.latency_ms}
        min={0}
        max={250}
        step={1}
        show={`${Math.round(m.latency_ms)} ms`}
        onChange={(latency_ms) => set({ latency_ms })}
      />
      <Row title="Measure the delay" note="Press a key along with twelve clicks">
        <button type="button" className="btn" onClick={() => setMeasure(true)}>
          Measure
        </button>
      </Row>
      <Slider title="Ignore light touches" note="For keys brushed by accident" value={m.min_velocity} min={1} max={40} step={1} show={m.min_velocity === 1 ? 'Off' : `below ${m.min_velocity}`} onChange={(min_velocity) => set({ min_velocity })} />
      <Slider title="Ignore key bounce" note="For worn keys that sound twice" value={m.debounce_ms} min={0} max={80} step={5} show={m.debounce_ms ? `${m.debounce_ms} ms` : 'Off'} onChange={(debounce_ms) => set({ debounce_ms })} />
      <Modal open={measure} onClose={() => setMeasure(false)} title="Measure the delay">
        {measure && <Calibrate onDone={() => setMeasure(false)} />}
      </Modal>
    </>
  );
}

const CLICKS = 12, SKIP = 4, GAP = 0.6;
/** Median of tap minus click as it is heard. The first clicks are for finding the beat. */
function Calibrate({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<'ready' | 'on' | 'done' | 'failed'>('ready');
  const [taps, setTaps] = useState(0);
  const [result, setResult] = useState(0);
  const run = useRef<{ clicks: number[]; offsets: number[]; timer: number } | null>(null);
  const tap = (at: number) => {
    const r = run.current;
    if (!r) return;
    const near = r.clicks.reduce((b, c) => (Math.abs(at - c) < Math.abs(at - b) ? c : b), r.clicks[0]);
    if (r.clicks.indexOf(near) < SKIP || Math.abs(at - near) > 280) return;
    r.offsets.push(at - near);
    setTaps(r.offsets.length);
  };
  const keys = useKeys({ note: (_, __, at) => tap(at) });
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.code === 'Space' && !e.repeat && run.current && (e.preventDefault(), tap(performance.now()));
    window.addEventListener('keydown', f);
    return () => (window.removeEventListener('keydown', f), window.clearTimeout(run.current?.timer));
  }, []);
  async function start() {
    const piano = await getPiano().catch(() => null);
    if (!piano) return setState('failed');
    await piano.resume();
    const t0 = piano.ctx.currentTime + 0.5;
    const times = Array.from({ length: CLICKS }, (_, i) => t0 + i * GAP);
    times.forEach((t, i) => playClick(piano.ctx, t, i % 4 === 0, 0.8));
    setTaps(0);
    setState('on');
    run.current = {
      clicks: times.map((t) => piano.perfTimeOf(t)),
      offsets: [],
      timer: window.setTimeout(() => {
        const o = [...run.current!.offsets].sort((a, b) => a - b);
        run.current = null;
        const mid = o[Math.floor(o.length / 2)], spread = o.length ? o.map((x) => Math.abs(x - mid)).sort((a, b) => a - b)[Math.floor(o.length / 2)] : 0;
        if (o.length < 5 || spread > 45) return setState('failed');
        setResult(Math.max(0, Math.min(250, Math.round(mid))));
        setState('done');
      }, (CLICKS * GAP + 1) * 1000),
    };
  }
  return (
    <div className="stack" role="status">
      {state === 'ready' && <p>You will hear twelve clicks. Press any key {keys.port ? `on ${keys.port}` : 'on your piano, or the space bar,'} exactly with each one. The first four are for finding the beat.</p>}
      {state === 'on' && (
        <p className="prompt-small">
          {taps} of {CLICKS - SKIP}
        </p>
      )}
      {state === 'done' && (
        <p>
          The delay is about <b>{result} ms</b>.{result < 15 && ' That is too little to matter.'}
        </p>
      )}
      {state === 'failed' && <p className="bad-text">That did not work out: the presses were too few or too uneven. Try again, and listen for the beat first.</p>}
      <div className="modal-actions">
        {state === 'done' ? (
          <>
            <button type="button" className="btn ghost" onClick={() => void start()}>
              Again
            </button>
            <button type="button" className="btn primary" onClick={() => (updateSettings({ midi: { latency_ms: result } }), onDone())}>
              Use {result} ms
            </button>
          </>
        ) : (
          <button type="button" className="btn primary" disabled={state === 'on'} onClick={() => void start()}>
            {state === 'on' ? 'Listen and press' : state === 'failed' ? 'Try again' : 'Start'}
          </button>
        )}
      </div>
    </div>
  );
}

function Sounds({ s }: { s: Settings }) {
  const a = s.audio, m = s.midi;
  const [delay, setDelay] = useState(0);
  useEffect(() => {
    let gone = false;
    const read = () => void getPiano().then((p) => !gone && setDelay(p.ctx.state === 'running' ? p.outputDelay : 0), () => undefined);
    read();
    const t = window.setInterval(read, 2000);
    return () => ((gone = true), window.clearInterval(t));
  }, []);
  const set = (x: Partial<Settings['audio']>) => updateSettings({ audio: x });
  const test = () =>
    void attempt(async () => {
      const p = await getPiano();
      await p.resume();
      void p.load();
      p.setVolume(a.volume);
      p.setReverb(a.reverb);
      [60, 64, 67, 72].forEach((n, i) => (p.noteOn(n, 75, p.ctx.currentTime + 0.05 + i * 0.12), p.noteOff(n, p.ctx.currentTime + 1.6)));
    }, 'No sound');
  return (
    <>
      <h2>Sound</h2>
      <Slider title="My piano" note="What you play, heard on every screen" value={m.volume} min={0} max={1} step={0.01} show={m.muted ? 'Muted' : `${Math.round(m.volume * 100)}%`} onChange={(volume) => updateSettings({ midi: { volume, muted: false } })} />
      <Toggle title="Mute my piano" note={`The same as the button at the top of the screen${TOUCH ? '' : ', or the M key'}`} value={m.muted} onChange={(muted) => updateSettings({ midi: { muted } })} />
      <Slider title="Pieces" note="Demos, replays and the piece itself" value={a.volume} min={0} max={1} step={0.01} show={`${Math.round(a.volume * 100)}%`} onChange={(volume) => set({ volume })} />
      <Slider title="Room" note="How much the room rings" value={a.reverb} min={0} max={1} step={0.01} show={`${Math.round(a.reverb * 100)}%`} onChange={(reverb) => set({ reverb })} />
      <Row title="Try it">
        <button type="button" className="btn" onClick={test}>
          <Play aria-hidden="true" /> Play a chord
        </button>
      </Row>
      <Toggle title="Play the piece" note="When you listen, and in replays" value={a.play_target} onChange={(play_target) => set({ play_target })} />
      <Row title="Delay from key to sound" note={`Choose Steady if the sound crackles. A change counts from the next time you open the app.${delay ? ` The sound device now adds about ${Math.round(delay)} ms${delay > 70 ? ': wireless headphones and speakers are slow, a cable is much faster' : ''}.` : ''}`}>
        <Segmented
          label="Delay from key to sound"
          value={m.buffer}
          onChange={(buffer) => updateSettings({ midi: { buffer } })}
          options={[
            { value: 'short', label: 'Shortest' },
            { value: 'steady', label: 'Steady' },
          ]}
        />
      </Row>
    </>
  );
}

const ROLE: Record<Role, [string, string]> = {
  planner: ['Plan courses', 'Decides how a piece is divided'],
  generator: ['Write courses', 'Writes the sections, tips and drills'],
  coach: ['Coach', 'Puts what went wrong in a take into words'],
  recap: ['Weekly recap', 'Sums up a week with a piece'],
};
function Ai({ data }: { data: SettingsPayload }) {
  const { data: claude } = useLoad(api.claude);
  const { routing } = data.settings;
  return (
    <>
      <h2>Claude Code</h2>
      <p className="muted" style={{ maxWidth: '64ch', margin: '4px 0 12px' }}>
        {claude && !claude.available
          ? 'Claude Code was not found on this computer, so everything is worked out by the app itself. Lessons work the same without it.'
          : 'These jobs can be done by Claude Code in the background. Each run is billed to the Claude account signed in on this computer. With a job switched off, the app does it by its own rules.'}
      </p>
      {data.meta.roles.map(({ id }) => (
        <div className="setting" key={id} style={{ flexWrap: 'wrap' }}>
          <div>
            <div>{ROLE[id][0]}</div>
            <div className="small muted">{ROLE[id][1]}</div>
          </div>
          <div className="control row wrap">
            {routing[id].enabled && <ModelName role={id} value={routing[id].model} />}
            {routing[id].enabled && <Switch checked={routing[id].fallback} onChange={(fallback) => updateSettings({ routing: { [id]: { fallback } } })} label={<span className="small">Use the rules if it fails</span>} />}
            <Switch checked={routing[id].enabled} onChange={(enabled) => updateSettings({ routing: { [id]: { enabled } } })} label={<span className="sr-only">{ROLE[id][0]} with Claude Code</span>} />
          </div>
        </div>
      ))}
    </>
  );
}
/** Saved when it is finished, not letter by letter: half a name is not a model. */
function ModelName({ role, value }: { role: Role; value: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      className="input"
      style={{ width: 170 }}
      aria-label={`Model for: ${ROLE[role][0]}`}
      placeholder="Default model"
      spellCheck={false}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value && updateSettings({ routing: { [role]: { model: text.trim() } } })}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

function About({ s }: { s: Settings }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => void api.app().then(setInfo, () => undefined), []);
  const u = info?.update;
  async function check() {
    setChecking(true);
    await attempt(async () => {
      const r = await api.checkUpdate();
      setInfo((i) => i && { ...i, update: r.update });
    }, 'Could not check');
    setChecking(false);
  }
  return (
    <>
      <h2>About</h2>
      <Row title="Pianalytics" note={IN_APP ? 'Looks for a new version each time it opens, and asks before installing it.' : u && u.state === 'unsupported' ? 'Running from source: update it with git pull.' : u && <UpdateStatusLine u={u} />}>
        <span className="tabular">{info ? `Version ${info.version}` : ''}</span>
      </Row>
      {u && u.state !== 'unsupported' && !IN_APP && (
        <>
          <Toggle title="Update by itself" note="Downloads a new version and installs it when the app closes" value={s.updates.auto} onChange={(auto) => updateSettings({ updates: { auto } })} />
          <Row title="Look for a new version">
            <button type="button" className="btn" onClick={() => void check()} disabled={checking || u.state === 'checking' || u.state === 'downloading'}>
              {checking ? 'Checking' : 'Check now'}
            </button>
          </Row>
        </>
      )}
      <Row title="Where your things are" note="Pieces, courses and progress are stored on this device. With an account they are also kept on your own server.">
        <a className="btn" href="#/profile">
          Account
        </a>
      </Row>
    </>
  );
}
