// Where a picture sits in its frame. The point (x, y) of the turned picture, 0 to 1, is at the middle of the frame;
// zoom 1 just fills it, less shows the whole picture.
export interface Crop {
  x: number;
  y: number;
  zoom: number;
  turn: 0 | 90 | 180 | 270;
}
export const CENTRED: Crop = { x: 0.5, y: 0.5, zoom: 1, turn: 0 };
export const MAX_ZOOM = 6;
interface Size {
  width: number;
  height: number;
}
const turned = (p: Size, turn: number): Size => (turn % 180 ? { width: p.height, height: p.width } : p);
/** The scale at which the picture just fills the frame. */
const filling = (p: Size, f: Size) => Math.max(f.width / p.width, f.height / p.height);

/** The zoom at which all of the picture shows. */
export function wholeZoom(picture: Size, frame: Size, turn: number): number {
  const p = turned(picture, turn);
  return Math.min(frame.width / p.width, frame.height / p.height) / filling(p, frame);
}

/** The nearest crop without an empty edge that could be filled: a side larger than the frame covers it, a smaller one is centred. */
export function fit(c: Crop, picture: Size, frame: Size): Crop {
  const p = turned(picture, c.turn);
  const zoom = Math.min(MAX_ZOOM, Math.max(wholeZoom(picture, frame, c.turn), c.zoom));
  const s = filling(p, frame) * zoom;
  const side = (at: number, size: number, room: number) => {
    const half = room / 2 / (size * s);
    return half >= 0.5 ? 0.5 : Math.min(1 - half, Math.max(half, at));
  };
  return { x: side(c.x, p.width, frame.width), y: side(c.y, p.height, frame.height), zoom, turn: c.turn };
}

/** Moved by (dx, dy) and zoomed by k around (px, py), all in the frame's pixels. */
export function moved(c: Crop, picture: Size, frame: Size, dx: number, dy: number, k = 1, px = frame.width / 2, py = frame.height / 2): Crop {
  const p = turned(picture, c.turn), base = filling(p, frame);
  const zoom = Math.min(MAX_ZOOM, Math.max(wholeZoom(picture, frame, c.turn), c.zoom * k));
  const s0 = base * c.zoom, s1 = base * zoom;
  // the spot of the picture under (px, py) stays under it
  const x = c.x + (px - frame.width / 2) / (p.width * s0) - (px - frame.width / 2) / (p.width * s1) - dx / (p.width * s1);
  const y = c.y + (py - frame.height / 2) / (p.height * s0) - (py - frame.height / 2) / (p.height * s1) - dy / (p.height * s1);
  return fit({ x, y, zoom, turn: c.turn }, picture, frame);
}

/** A quarter turn clockwise, about the middle of the frame. */
export const quarter = (c: Crop, picture: Size, frame: Size): Crop => fit({ x: 1 - c.y, y: c.x, zoom: Math.max(1, c.zoom), turn: ((c.turn + 90) % 360) as Crop['turn'] }, picture, frame);

/** Draw the picture as cropped. Where it does not reach, a blurred copy of it fills the frame. */
export function drawCropped(ctx: CanvasRenderingContext2D, picture: ImageBitmap, frame: Size, crop: Crop) {
  const put = (c: Crop) => {
    const p = turned(picture, c.turn), s = filling(p, frame) * c.zoom;
    ctx.save();
    ctx.translate(frame.width / 2 - (c.x - 0.5) * p.width * s, frame.height / 2 - (c.y - 0.5) * p.height * s);
    ctx.rotate((c.turn * Math.PI) / 180);
    ctx.drawImage(picture, (-picture.width * s) / 2, (-picture.height * s) / 2, picture.width * s, picture.height * s);
    ctx.restore();
  };
  ctx.imageSmoothingQuality = 'high';
  if (crop.zoom < 0.999) {
    ctx.save();
    ctx.filter = `blur(${Math.round(frame.height / 14)}px) brightness(0.7)`;
    put({ ...CENTRED, zoom: 1.15, turn: crop.turn });
    ctx.restore();
  }
  put(crop);
}
