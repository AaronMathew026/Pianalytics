import { describe, expect, it } from 'vitest';
import type { TimelineNote } from '../viz/layout';
import { groupChords, WaitSession } from './wait';

const n = (id: number, pitch: number, start: number, hand: 'L' | 'R' = 'R'): TimelineNote => ({ id, pitch, start, end: start + 0.4, hand, bar: 1, velocity: 80 });
// C major chord (left C3 + right E4 G4) together, then D4, then E4
const NOTES = [n(1, 48, 1.0, 'L'), n(2, 64, 1.01), n(3, 67, 1.02), n(4, 62, 1.5), n(5, 64, 2.0)];

describe('note by note', () => {
  it('groups near-simultaneous onsets into chords', () => {
    const g = groupChords(NOTES);
    expect(g.map((x) => [...x.pitches])).toEqual([[48, 64, 67], [62], [64]]);
    expect(g[0].time).toBe(1.0);
  });

  it('waits for every key of the chord, in any order, then moves on', () => {
    const w = new WaitSession(NOTES);
    expect(w.noteOn(67)).toEqual({ kind: 'hit', advanced: false });
    expect(w.noteOn(67)).toEqual({ kind: 'ignored' }); // already played
    expect(w.remaining().sort()).toEqual([48, 64]);
    expect(w.noteOn(48)).toEqual({ kind: 'hit', advanced: false });
    expect(w.noteOn(64)).toEqual({ kind: 'hit', advanced: true });
    expect(w.index).toBe(1);
    expect(w.notesDone).toBe(3);
  });

  it('counts wrong keys, forgives a repeat of the last chord, and reports first-try chords', () => {
    const w = new WaitSession(NOTES);
    [48, 64, 67].forEach((p) => w.noteOn(p));
    expect(w.noteOn(67)).toEqual({ kind: 'ignored' }); // last chord's key again
    expect(w.noteOn(61)).toEqual({ kind: 'wrong' });
    expect(w.noteOn(62)).toEqual({ kind: 'hit', advanced: true });
    expect(w.noteOn(64)).toEqual({ kind: 'hit', advanced: true });
    expect(w.done).toBe(true);
    expect(w.noteOn(64)).toEqual({ kind: 'ignored' });
    expect(w.wrong).toBe(1);
    expect(w.firstTry()).toEqual({ clean: 4, total: 5 });
  });

  it('asks for a chord again when its keys went down one after another, unless they are all held', () => {
    const w = new WaitSession(NOTES, 250);
    for (const [p, t] of [[48, 0], [64, 700]] as const) {
      expect(w.noteOn(p, t).kind).toBe('hit');
      w.noteOff(p);
    }
    expect(w.noteOn(67, 1400)).toEqual({ kind: 'apart' });
    expect([w.index, w.remaining().length]).toEqual([0, 3]);
    w.noteOff(67);
    w.noteOn(48, 2000); // found one by one, but held: that is the chord
    w.noteOn(64, 2600);
    expect(w.noteOn(67, 3300)).toEqual({ kind: 'hit', advanced: true });
    expect(w.firstTry()).toEqual({ clean: 0, total: 3 });
  });

  it('skip and restart', () => {
    const w = new WaitSession(NOTES);
    w.skip();
    expect(w.index).toBe(1);
    expect(w.firstTry()).toEqual({ clean: 0, total: 0 }); // shown, not played
    w.restart();
    expect([w.index, w.wrong, w.firstTry().total]).toEqual([0, 0, 0]);
  });

  it('scrubs to the chord at a time, back or forward, and un-finishes a finished passage', () => {
    const w = new WaitSession(NOTES);
    w.noteOn(61); // a wrong key on the first chord
    w.jumpTo(1.4); // forward, to the D4 at 1.5
    expect([w.index, w.remaining()]).toEqual([1, [62]]);
    w.noteOn(62);
    w.noteOn(64);
    expect(w.done).toBe(true);
    w.jumpTo(0); // back to the start: the passage is to play again
    expect(w.done).toBe(false);
    expect(w.index).toBe(0);
    expect(w.firstTry()).toEqual({ clean: 0, total: 0 }); // first tries from here on are counted afresh
    w.jumpTo(9);
    expect([w.done, w.complete]).toEqual([true, false]); // scrolled past, not played
  });
});
