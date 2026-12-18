// Pure layout and timeline maths for the falling-notes view. No DOM access: unit-tested with node:test.

const BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
export const isBlack = (p) => BLACK[((p % 12) + 12) % 12];

export const PIANO_LO = 21; // A0
export const PIANO_HI = 108; // C8

/** Pitch range to draw: the notes' range widened to whole octaves (C..B), at least `minSpan` semitones. */
export function pitchRange(pitches, minSpan = 24) {
  let lo = Infinity, hi = -Infinity;
  for (const p of pitches) { if (p < lo) lo = p; if (p > hi) hi = p; }
  if (lo === Infinity) { lo = 48; hi = 72; }
  lo = lo - (((lo % 12) + 12) % 12); // down to C
  hi = hi + (11 - (((hi % 12) + 12) % 12)); // up to B
  while (hi - lo + 1 < minSpan) { lo -= 12; if (hi - lo + 1 < minSpan) hi += 12; }
  return [Math.max(PIANO_LO, lo), Math.min(PIANO_HI, hi)];
}

/** Key geometry for pitches lo..hi across `width` pixels. Arrays indexed by MIDI pitch. */
export function keyboardLayout(lo, hi, width) {
  let whites = 0;
  for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites++;
  const whiteW = width / Math.max(1, whites);
  const blackW = whiteW * 0.62;
  const x = new Float32Array(128), w = new Float32Array(128), black = new Uint8Array(128);
  let wi = 0;
  for (let p = lo; p <= hi; p++) {
    if (isBlack(p)) {
      black[p] = 1;
      x[p] = wi * whiteW - blackW / 2; // centred on the boundary with the previous white key
      w[p] = blackW;
    } else {
      x[p] = wi * whiteW;
      w[p] = whiteW;
      wi++;
    }
  }
  return { lo, hi, whiteW, blackW, x, w, black, width };
}

/** First index i with arr[i] >= value (arr sorted ascending). */
export function lowerBound(arr, value) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < value) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Index range [i0, i1) of notes (sorted by start) that can be on screen at `now`.
 * A note is visible while start <= now + ahead and end >= now - behind; `maxDur` bounds the lookback. */
export function visibleRange(starts, now, behind, ahead, maxDur) {
  return [lowerBound(starts, now - behind - maxDur), lowerBound(starts, now + ahead + 1e-9)];
}

/** Map score notes into a take timeline, the same formula as pianalytics.aligner.expected_from_notes. */
export function toTimeline(notes, { start = 0, tempoPercent = 100, leadIn = 0, firstBar = 1, lastBar = Infinity, hands = 'both' } = {}) {
  const scale = 100 / tempoPercent;
  const out = [];
  for (const n of notes) {
    if (n.bar < firstBar || n.bar > lastBar) continue;
    if (hands !== 'both' && n.hand !== hands) continue;
    out.push({ id: n.id, pitch: n.pitch, hand: n.hand, bar: n.bar,
      start: leadIn + (n.start - start) * scale, end: leadIn + (n.end - start) * scale });
  }
  out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return out;
}

export function barsToTimeline(bars, { start = 0, tempoPercent = 100, leadIn = 0, firstBar = 1, lastBar = Infinity } = {}) {
  const scale = 100 / tempoPercent;
  return bars.filter((b) => b.number >= firstBar && b.number <= lastBar)
    .map((b) => ({ number: b.number, time: leadIn + (b.start - start) * scale }));
}

/** y pixel (top-left origin) for a timeline time, notes falling towards the hit line at `hitY`. */
export const timeToY = (t, now, hitY, pps) => hitY - (t - now) * pps;
