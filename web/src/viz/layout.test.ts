import { describe, expect, it } from 'vitest';
import { barsToTimeline, isBlack, keyboardLayout, lowerBound, pitchRange, toTimeline, visibleRange, type ScoreNote } from './layout';

describe('layout', () => {
  it('knows the black keys', () => {
    expect([60, 61, 62, 63, 64, 65, 66].map(isBlack)).toEqual([false, true, false, true, false, false, true]);
  });

  it('snaps the pitch range to octaves with a minimum span', () => {
    expect(pitchRange([62, 70])).toEqual([48, 71]);
    expect(pitchRange([40, 90])).toEqual([36, 95]);
    expect(pitchRange([])).toEqual([48, 83]);
    expect(pitchRange([21, 108], 24)).toEqual([21, 108]);
  });

  it('tiles white keys across the width with black keys on the boundaries', () => {
    const k = keyboardLayout(48, 71, 1400); // 2 octaves, 14 white keys
    expect(k.whiteW).toBe(100);
    expect([k.x[48], k.x[50], k.x[71]]).toEqual([0, 100, 1300]);
    expect(k.black[49]).toBe(1);
    expect(Math.abs(k.x[49] + k.w[49] / 2 - 100)).toBeLessThan(1e-3);
  });

  it('finds the visible note range by binary search', () => {
    const starts = [0, 1, 2, 3, 4, 5];
    expect([lowerBound(starts, 2.5), lowerBound(starts, -1), lowerBound(starts, 9)]).toEqual([3, 0, 6]);
    expect(visibleRange(starts, 2, 0.5, 1.5, 0.5)).toEqual([1, 4]);
  });

  it('maps a passage onto the take timeline like the Python aligner', () => {
    const n = (id: number, pitch: number, start: number, end: number, hand: 'L' | 'R', bar: number): ScoreNote => ({ id, pitch, start, end, hand, bar, velocity: 80 });
    const notes = [n(0, 60, 4, 5, 'R', 3), n(1, 48, 6, 6.5, 'L', 4), n(2, 50, 1, 2, 'L', 1)];
    const tl = toTimeline(notes, { start: 4, tempoPercent: 50, leadIn: 2, firstBar: 3, lastBar: 4 });
    expect(tl.map((x) => [x.id, x.start, x.end])).toEqual([[0, 2, 4], [1, 6, 7]]);
    expect(toTimeline(notes, { hands: 'L' }).map((x) => x.id)).toEqual([2, 1]);
    expect(barsToTimeline([{ number: 3, start: 4, end: 6 }, { number: 4, start: 6, end: 8 }], { start: 4, tempoPercent: 50, leadIn: 2 })).toEqual([
      { number: 3, time: 2, end: 6 },
      { number: 4, time: 6, end: 10 },
    ]);
  });
});
