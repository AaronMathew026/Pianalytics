// Choose which part of a picture shows: drag it, pinch or scroll to zoom, turn it. What is on screen is what is kept.
import { Minus, Plus, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { CENTRED, drawCropped, fit, MAX_ZOOM, moved, quarter, wholeZoom, type Crop } from './crop';
import { bitmap, cropped, FRAMES, prepared, type FrameKind } from './pictures';
import { Modal } from './ui';

export interface Picked {
  image: Blob;
  source: Blob;
  crop: Crop;
}
interface Props {
  source: Blob;
  kind: FrameKind;
  crop?: Crop | null;
  /** the corners the picture will have where it is shown */
  radius?: CSSProperties['borderRadius'];
  onCancel: () => void;
  onDone: (p: Picked) => Promise<void> | void;
}

export function CropPicture({ source, kind, crop: initial, radius, onCancel, onDone }: Props) {
  const frame = FRAMES[kind];
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState<{ picture: ImageBitmap; blob: Blob } | null>(null);
  const [crop, setCrop] = useState<Crop>(initial ?? CENTRED);
  const [held, setHeld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const blob = await prepared(source);
      const picture = await bitmap(blob);
      if (!live) return;
      setCrop((c) => fit(c, picture, frame));
      setReady({ picture, blob });
    })().catch((e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [source, frame]);

  useEffect(() => {
    const c = ref.current;
    if (!c || !ready) return;
    const x = c.getContext('2d')!;
    x.clearRect(0, 0, c.width, c.height);
    drawCropped(x, ready.picture, frame, crop);
  }, [ready, crop, frame]);

  // -- by hand: one pointer drags, two pinch
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const at = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect(), k = frame.width / r.width;
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const middle = () => {
    const f = [...fingers.current.values()];
    const m = { x: f.reduce((n, p) => n + p.x, 0) / f.length, y: f.reduce((n, p) => n + p.y, 0) / f.length };
    return { ...m, spread: f.length > 1 ? Math.hypot(f[0].x - f[1].x, f[0].y - f[1].y) : 0 };
  };
  const change = (dx: number, dy: number, k = 1, px?: number, py?: number) => ready && setCrop((c) => moved(c, ready.picture, frame, dx, dy, k, px, py));
  useEffect(() => {
    const c = ref.current;
    if (!c || !ready) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault(); // zooms the picture, not the page: React's own listener could not stop that
      const p = at(e);
      change(0, 0, Math.exp(-e.deltaY / 500), p.x, p.y);
    };
    c.addEventListener('wheel', wheel, { passive: false });
    return () => c.removeEventListener('wheel', wheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const least = ready ? wholeZoom(ready.picture, frame, crop.turn) : 1;
  const step = frame.width / 40;
  const zoomTo = (zoom: number) => change(0, 0, zoom / crop.zoom);
  // the slider moves evenly to the eye: by ratio, not by difference
  const pos = Math.log(crop.zoom / least) / Math.log(MAX_ZOOM / least);
  return (
    <div className="stack crop">
      <div className={`crop-frame of-${kind}${held ? ' held' : ''}`} style={{ aspectRatio: `${frame.width} / ${frame.height}`, borderRadius: radius }}>
        <canvas
          ref={ref}
          width={frame.width}
          height={frame.height}
          tabIndex={0}
          role="img"
          aria-label="Your picture as it will show. Move it with the arrow keys, zoom with plus and minus."
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            fingers.current.set(e.pointerId, at(e));
            setHeld(true);
          }}
          onPointerMove={(e) => {
            if (!fingers.current.has(e.pointerId)) return;
            const a = middle();
            fingers.current.set(e.pointerId, at(e));
            const b = middle();
            change(b.x - a.x, b.y - a.y, a.spread && b.spread ? b.spread / a.spread : 1, b.x, b.y);
          }}
          onPointerUp={(e) => (fingers.current.delete(e.pointerId), setHeld(fingers.current.size > 0))}
          onPointerCancel={(e) => (fingers.current.delete(e.pointerId), setHeld(fingers.current.size > 0))}
          onKeyDown={(e) => {
            const go: Record<string, () => void> = {
              ArrowLeft: () => change(step, 0),
              ArrowRight: () => change(-step, 0),
              ArrowUp: () => change(0, step),
              ArrowDown: () => change(0, -step),
              '+': () => change(0, 0, 1.1),
              '=': () => change(0, 0, 1.1),
              '-': () => change(0, 0, 1 / 1.1),
            };
            if (!go[e.key]) return;
            e.preventDefault();
            go[e.key]();
          }}
        />
        <i className="thirds" aria-hidden="true" />
      </div>
      {error ? (
        <p className="bad-text" role="alert">
          {error}
        </p>
      ) : (
        <>
          <div className="row wrap crop-tools">
            <button type="button" className="btn icon ghost" aria-label="Smaller" onClick={() => change(0, 0, 1 / 1.15)} disabled={!ready}>
              <Minus />
            </button>
            <input type="range" className="grow" aria-label="Zoom" aria-valuetext={`${Math.round(crop.zoom * 100)}%`} min={0} max={1} step={0.005} value={pos || 0} disabled={!ready} onChange={(e) => zoomTo(least * (MAX_ZOOM / least) ** Number(e.target.value))} />
            <button type="button" className="btn icon ghost" aria-label="Larger" onClick={() => change(0, 0, 1.15)} disabled={!ready}>
              <Plus />
            </button>
          </div>
          <div className="row wrap">
            <button type="button" className="btn small" aria-pressed={Math.abs(crop.zoom - 1) < 0.005} disabled={!ready} onClick={() => zoomTo(1)}>
              Fill
            </button>
            {least < 0.98 && (
              <button type="button" className="btn small" aria-pressed={crop.zoom < least * 1.005} disabled={!ready} onClick={() => zoomTo(least)}>
                Whole picture
              </button>
            )}
            <button type="button" className="btn small" disabled={!ready} onClick={() => ready && setCrop((c) => quarter(c, ready.picture, frame))}>
              <RotateCw aria-hidden="true" /> Turn
            </button>
            <button type="button" className="btn small ghost" disabled={!ready} onClick={() => ready && setCrop(fit(CENTRED, ready.picture, frame))}>
              Start again
            </button>
          </div>
        </>
      )}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!ready || busy}
          onClick={async () => {
            if (!ready) return;
            setBusy(true);
            try {
              await onDone({ image: await cropped(ready.picture, kind, crop), source: ready.blob, crop });
            } catch (e) {
              setError(e instanceof Error ? e.message : 'the picture could not be kept');
            }
            setBusy(false);
          }}
        >
          {busy ? 'Saving' : 'Use picture'}
        </button>
      </div>
    </div>
  );
}

export function PictureEditor({ open, title, ...rest }: Omit<Props, 'source'> & { open: Blob | null; title: string }) {
  return (
    <Modal open={!!open} onClose={rest.onCancel} title={title} wide={rest.kind !== 'avatar'}>
      {open && <CropPicture source={open} {...rest} />}
    </Modal>
  );
}
