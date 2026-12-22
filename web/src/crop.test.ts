import { describe, expect, it } from 'vitest';
import { CENTRED, fit, moved, quarter, wholeZoom } from './crop';

const wide = { width: 2000, height: 1000 }, tall = { width: 1000, height: 2000 }, banner = { width: 400, height: 100 }, square = { width: 100, height: 100 };

describe('crop', () => {
  it('never leaves an edge empty that the picture can fill', () => {
    expect(fit({ ...CENTRED, x: 0, y: 0 }, wide, square)).toMatchObject({ x: 0.25, y: 0.5 });
    expect(fit({ ...CENTRED, x: 0.9, y: 0.99 }, tall, banner)).toMatchObject({ x: 0.5, y: 0.9375 });
  });
  it('shows the whole picture at its smallest, centred', () => {
    const z = wholeZoom(tall, banner, 0);
    expect(z).toBeCloseTo(0.125);
    expect(fit({ x: 0.9, y: 0.1, zoom: 0, turn: 0 }, tall, banner)).toEqual({ x: 0.5, y: 0.5, zoom: z, turn: 0 });
  });
  it('dragging moves the picture with the finger', () => {
    const c = moved(CENTRED, wide, square, 10, 0); // filling: 200 x 100 px in the frame
    expect(c.x).toBeCloseTo(0.45);
    expect(moved(CENTRED, wide, square, 1000, 0).x).toBeCloseTo(0.25); // as far as its edge
  });
  it('zooming keeps the spot under the finger', () => {
    const at = { px: 80, py: 30 };
    const spot = (c: typeof CENTRED) => c.x + (at.px - 50) / (200 * c.zoom);
    const c = moved(CENTRED, wide, square, 0, 0, 2, at.px, at.py);
    expect(c.zoom).toBe(2);
    expect(spot(c)).toBeCloseTo(spot(CENTRED));
  });
  it('four quarter turns come back to the start', () => {
    const start = fit({ x: 0.4, y: 0.5, zoom: 2, turn: 0 }, wide, square);
    let c = start;
    for (let i = 0; i < 4; i++) c = quarter(c, wide, square);
    expect(c.turn).toBe(0);
    expect(c.x).toBeCloseTo(start.x);
    expect(c.y).toBeCloseTo(start.y);
  });
});
