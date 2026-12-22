// The cover of a piece: its own picture or pattern, or the library's usual one.
import { ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, type ArtKind, type Cover, type Piece } from './api';
import { ART_LABEL, COVER_COLOURS, drawArt, shade } from './art';
import { dataChanged } from './fresh';
import { CropPicture, type Picked } from './PictureEditor';
import { loadBlob, sendPicture, usePicture } from './pictures';
import { useSettings } from './prefs';
import { PianoRoll } from './roll';
import { syncNow } from './cloud';
import { attempt, Modal, Switch } from './ui';
import { onStageLook } from './viz/visualiser';

export function Art({ kind, colour = null, of = '' }: { kind: ArtKind | 'roll'; colour?: string | null; of?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const draw = () => {
      const w = c.clientWidth, h = c.clientHeight, d = Math.min(2, devicePixelRatio || 1);
      if (!w || !h) return;
      c.width = w * d;
      c.height = h * d;
      const x = c.getContext('2d')!;
      x.scale(d, d);
      drawArt(x, w, h, kind, colour, of);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    const off = onStageLook(draw);
    return () => (ro.disconnect(), off());
  }, [kind, colour, of]);
  return <canvas ref={ref} aria-hidden="true" />;
}

export const coverAddress = (piece: string, c: Cover | null | undefined) => (c?.kind === 'picture' && c.v ? `/api/pictures/${piece}?v=${c.v}` : null);

type Look = Pick<Cover, 'kind' | 'colour' | 'dim' | 'notes'>;
/** Fills its box. ``as``: shown instead of what is kept, while choosing. */
export function CoverArt({ piece, as, picture }: { piece: Pick<Piece, 'id' | 'title' | 'cover'>; as?: Look; picture?: string | null }) {
  const lib = useSettings()?.settings.library;
  const c: Look = as ?? piece.cover ?? { kind: lib?.art ?? 'notes', colour: lib?.art_colour ?? null, dim: 0, notes: false };
  const kept = usePicture(as ? null : coverAddress(piece.id, piece.cover));
  const src = as ? picture : kept;
  if (c.kind === 'picture')
    return (
      <span className="cover">
        {src && <img src={src} alt="" loading="lazy" decoding="async" />}
        {(c.dim > 0 || c.notes) && <i style={{ opacity: Math.max(c.dim, c.notes ? 0.35 : 0) }} />}
        {c.notes && <PianoRoll piece={piece.id} />}
      </span>
    );
  if (c.kind === 'notes')
    return (
      <span className="cover" style={c.colour ? { background: shade(c.colour, 0.28) } : undefined}>
        <PianoRoll piece={piece.id} />
      </span>
    );
  return (
    <span className="cover">
      <Art kind={c.kind} colour={c.colour} of={piece.id} />
      {c.kind === 'initial' && <b dir="auto">{Array.from(piece.title.trim())[0] ?? '♪'}</b>}
    </span>
  );
}

const DRAWN: ArtKind[] = ['notes', 'keys', 'strings', 'waves', 'staff', 'initial', 'plain'];

export function Swatches({ label, value, onChange, none }: { label: string; value: string | null; onChange: (c: string | null) => void; none?: string }) {
  return (
    <div className="swatches" role="group" aria-label={label}>
      {none && (
        <button type="button" className="btn small" aria-pressed={!value} onClick={() => onChange(null)}>
          {none}
        </button>
      )}
      {COVER_COLOURS.map(([c, name]) => (
        <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={name} title={name} aria-pressed={value === c} onClick={() => onChange(c)} />
      ))}
      <input type="color" aria-label={`${label}: another colour`} title="Another colour" value={value ?? '#d0a85c'} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** Choose the cover of one piece. */
export function CoverEditor({ piece, onClose }: { piece: Piece | null; onClose: () => void }) {
  return (
    <Modal open={!!piece} onClose={onClose} title="Cover" wide>
      {piece && <Choose key={piece.id} piece={piece} onClose={onClose} />}
    </Modal>
  );
}
function Choose({ piece, onClose }: { piece: Piece; onClose: () => void }) {
  const lib = useSettings()?.settings.library;
  const [look, setLook] = useState<Look>(piece.cover ?? { kind: lib?.art ?? 'notes', colour: lib?.art_colour ?? null, dim: 0, notes: false });
  const [crop, setCrop] = useState(piece.cover?.crop ?? null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [cutting, setCutting] = useState<Blob | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const kept = usePicture(coverAddress(piece.id, piece.cover));
  useEffect(() => {
    if (!picked) return;
    const u = URL.createObjectURL(picked.image);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [picked]);
  const picture = url ?? kept;
  async function done(work: () => Promise<unknown>) {
    setBusy(true);
    if (await attempt(work, 'Not saved')) {
      dataChanged();
      void syncNow();
      onClose();
    }
    setBusy(false);
  }
  if (cutting)
    return (
      <CropPicture
        source={cutting}
        kind="cover"
        crop={crop}
        radius={12}
        onCancel={() => setCutting(null)}
        onDone={(p) => {
          setPicked(p);
          setCrop(p.crop);
          setLook((l) => ({ ...l, kind: 'picture' }));
          setCutting(null);
        }}
      />
    );
  const choose = () => input.current?.click();
  return (
    <div className="stack">
      <div className="cover-preview">
        <CoverArt piece={piece} as={look} picture={picture} />
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        aria-label="Choose a picture"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setCrop(null);
          setCutting(f);
        }}
      />
      <div className="cover-kinds" role="group" aria-label="Cover style">
        <button type="button" aria-pressed={look.kind === 'picture'} onClick={() => (picture ? setLook({ ...look, kind: 'picture' }) : choose())}>
          <span className="cover">{picture ? <img src={picture} alt="" /> : <ImagePlus aria-hidden="true" />}</span>
          Your picture
        </button>
        {DRAWN.map((k) => (
          <button key={k} type="button" aria-pressed={look.kind === k} onClick={() => setLook({ ...look, kind: k })}>
            <CoverArt piece={piece} as={{ kind: k, colour: look.colour, dim: 0, notes: false }} />
            {ART_LABEL[k]}
          </button>
        ))}
      </div>
      {look.kind === 'picture' ? (
        <>
          <div className="row wrap">
            <button type="button" className="btn" onClick={choose}>
              <ImagePlus aria-hidden="true" /> Another picture
            </button>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const b = picked?.source ?? (await loadBlob(`/api/pictures/${piece.id}?part=source`));
                if (b) setCutting(b);
              }}
            >
              Change the crop
            </button>
          </div>
          <label className="row wrap">
            <span style={{ minWidth: 72 }}>Darken</span>
            <input type="range" min={0} max={0.8} step={0.05} value={look.dim} aria-valuetext={`${Math.round(look.dim * 100)}%`} onChange={(e) => setLook({ ...look, dim: Number(e.target.value) })} />
          </label>
          <Switch checked={look.notes} onChange={(notes) => setLook({ ...look, notes })} label="Its notes on top" />
        </>
      ) : (
        <Swatches label="Colour" none={look.kind === 'plain' || look.kind === 'initial' ? 'Neutral' : 'Your colours'} value={look.colour} onChange={(colour) => setLook({ ...look, colour })} />
      )}
      <div className="modal-actions">
        {piece.cover && (
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void done(() => api.removePicture(piece.id))}>
            Back to the usual cover
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void done(() => sendPicture(piece.id, { ...look, crop }, look.kind === 'picture' ? picked?.image : null, look.kind === 'picture' ? picked?.source : null))}>
          {busy ? 'Saving' : 'Save'}
        </button>
      </div>
    </div>
  );
}
