// Run with: node --test web/js/
import test from 'node:test';
import assert from 'node:assert/strict';
import { barsToTimeline, isBlack, keyboardLayout, lowerBound, pitchRange, timeToY, toTimeline, visibleRange } from './layout.js';

test('black keys', () => {
  assert.deepEqual([60, 61, 62, 63, 64, 65, 66].map(isBlack), [false, true, false, true, false, false, true]);
});

test('pitch range snaps to octaves and has a minimum span', () => {
  assert.deepEqual(pitchRange([62, 70]), [48, 71]);
  assert.deepEqual(pitchRange([40, 90]), [36, 95]);
  assert.deepEqual(pitchRange([]), [48, 83]);
  assert.deepEqual(pitchRange([21, 108], 24), [21, 108]);
});

test('keyboard layout: white keys tile the width, black keys straddle boundaries', () => {
  const k = keyboardLayout(48, 71, 1400); // 2 octaves, 14 white keys
  assert.equal(k.whiteW, 100);
  assert.equal(k.x[48], 0);
  assert.equal(k.x[50], 100);
  assert.equal(k.x[71], 1300);
  assert.equal(k.black[49], 1);
  assert.ok(Math.abs(k.x[49] + k.w[49] / 2 - 100) < 1e-3);
});

test('lowerBound and visibleRange', () => {
  const starts = [0, 1, 2, 3, 4, 5];
  assert.equal(lowerBound(starts, 2.5), 3);
  assert.equal(lowerBound(starts, -1), 0);
  assert.equal(lowerBound(starts, 9), 6);
  assert.deepEqual(visibleRange(starts, 2, 0.5, 1.5, 0.5), [1, 4]);
});

test('timeline mapping matches the Python aligner formula', () => {
  const notes = [{ id: 0, pitch: 60, start: 4, end: 5, hand: 'R', bar: 3 }, { id: 1, pitch: 48, start: 6, end: 6.5, hand: 'L', bar: 4 },
    { id: 2, pitch: 50, start: 1, end: 2, hand: 'L', bar: 1 }];
  const tl = toTimeline(notes, { start: 4, tempoPercent: 50, leadIn: 2, firstBar: 3, lastBar: 4 });
  assert.deepEqual(tl.map((n) => [n.id, n.start, n.end]), [[0, 2, 4], [1, 6, 7]]);
  assert.deepEqual(toTimeline(notes, { hands: 'L' }).map((n) => n.id), [2, 1]);
  assert.deepEqual(barsToTimeline([{ number: 3, start: 4 }, { number: 4, start: 6 }], { start: 4, tempoPercent: 50, leadIn: 2 }),
    [{ number: 3, time: 2 }, { number: 4, time: 6 }]);
});

test('timeToY: a note at now sits on the hit line, later notes higher up', () => {
  assert.equal(timeToY(10, 10, 500, 100), 500);
  assert.equal(timeToY(11, 10, 500, 100), 400);
});
