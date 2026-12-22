// Pictures the person puts on things (see server/pianalytics/pictures.py): made small enough to keep and sync, sent, shown.
import { useEffect, useState } from 'react';
import { api, type PictureMeta } from './api';
import { drawCropped, type Crop } from './crop';
import { IN_APP } from './platform';

const MAX_SOURCE = 1800 * 1024, MAX_IMAGE = 1024 * 1024, LONGEST = 2000;

export const FRAMES = {
  avatar: { width: 512, height: 512 },
  banner: { width: 1600, height: 400 },
  cover: { width: 1200, height: 480 },
  background: { width: 1920, height: 1200 },
};
export type FrameKind = keyof typeof FRAMES;

const encoded = (c: HTMLCanvasElement, q: number) =>
  new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('that picture could not be converted'))), 'image/jpeg', q));
async function small(c: HTMLCanvasElement, limit: number) {
  for (const q of [0.88, 0.8, 0.7, 0.55]) {
    const b = await encoded(c, q);
    if (b.size <= limit) return b;
  }
  return encoded(c, 0.4);
}
function canvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = Math.round(width);
  c.height = Math.round(height);
  const x = c.getContext('2d')!;
  x.fillStyle = '#ffffff'; // a transparent logo is not turned black
  x.fillRect(0, 0, c.width, c.height);
  return [c, x];
}
export async function bitmap(b: Blob): Promise<ImageBitmap> {
  const p = await createImageBitmap(b).catch(() => null);
  if (!p) throw new Error('that picture cannot be read. Use a JPEG, PNG or WebP');
  return p;
}
/** The original, no larger than it needs to be: a new crop can be made from it at any time, on any device. */
export async function prepared(file: Blob): Promise<Blob> {
  const p = await bitmap(file), k = Math.min(1, LONGEST / Math.max(p.width, p.height));
  const [c, x] = canvas(Math.max(1, p.width * k), Math.max(1, p.height * k));
  x.imageSmoothingQuality = 'high';
  x.drawImage(p, 0, 0, c.width, c.height);
  return small(c, MAX_SOURCE);
}
export async function cropped(p: ImageBitmap, kind: FrameKind, crop: Crop): Promise<Blob> {
  const f = FRAMES[kind], [c, x] = canvas(f.width, f.height);
  drawCropped(x, p, f, crop);
  return small(c, MAX_IMAGE);
}
const base64 = (b: Blob) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1]);
    r.onerror = () => no(new Error('that picture could not be read'));
    r.readAsDataURL(b);
  });
export async function sendPicture(key: string, meta: Partial<PictureMeta>, image?: Blob | null, source?: Blob | null) {
  return api.setPicture(key, { meta, image: image ? await base64(image) : undefined, source: source ? await base64(source) : undefined });
}
export async function loadBlob(address: string): Promise<Blob | null> {
  const r = await fetch(address).catch(() => null);
  return r?.ok ? r.blob() : null;
}

// Inside the Android app the server is in the page, and only fetch() reaches it: pictures are fetched, then shown.
const fetched = new Map<string, Promise<string | null>>();
/** Where to show a picture from: the address itself, or in the Android app what was fetched from it. */
export function usePicture(address: string | null): string | null {
  const [url, setUrl] = useState<{ of: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!IN_APP || !address) return;
    let live = true;
    if (!fetched.has(address)) fetched.set(address, loadBlob(address).then((b) => (b ? URL.createObjectURL(b) : (fetched.delete(address), null))));
    void fetched.get(address)!.then((url) => live && setUrl({ of: address, url }));
    return () => void (live = false);
  }, [address]);
  return IN_APP ? (url && url.of === address ? url.url : null) : address;
}
