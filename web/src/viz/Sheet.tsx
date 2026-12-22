// The piece as sheet music, following the clock. Loaded only when it is asked for (the engraver is large). Systems
// are drawn as they come near the screen, so a long piece opens at once.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Accidental, Beam, Dot, Formatter, Renderer, Stave, StaveConnector, StaveNote, StaveTie, Tuplet, Voice, VoiceMode } from 'vexflow/bravura';
import type { ScoreJson } from '../api';
import { engrave, FREE, isMinor, signature, signatureName, spell, valueName, type SheetMeasure, type Sym } from './notation';

const HEIGHT = 236, TOP = 24, GAP = 96, SCALE = 0.9;

/** Where the beats of a drawn bar are: ticks from its start, and x in the system. */
type Anchors = { bar: number; points: [number, number][]; length: number };

/** Room a bar needs, and what a line has, in the same units (about a note each). */
const need = (m: SheetMeasure) => 5 + Math.max(m.hands.R.length, m.hands.L.length);
const roomFor = (width: number) => (width - 90) / 15;

const midPitch = { R: { key: 'b/4', clef: 'treble' }, L: { key: 'd/3', clef: 'bass' } } as const;

function vexNotes(syms: Sym[], hand: 'R' | 'L', fifths: number, minor: boolean) {
  const { key, clef } = midPitch[hand];
  if (!syms.length) return [new StaveNote({ keys: [key], duration: 'wr', clef, alignCenter: true })];
  return syms.map((s) => {
    const [duration, dots] = valueName(s);
    const keys = s.pitches.map((p) => ((n) => `${n.letter.toLowerCase()}${n.accidental}/${n.octave}`)(spell(p, fifths, minor)));
    const n = new StaveNote({ keys: keys.length ? keys : [key], duration: duration + (keys.length ? '' : 'r'), dots, clef, autoStem: keys.length > 0 });
    if (dots) Dot.buildAndAttach([n], { all: true });
    if (s.ids.length) n.setAttribute('id', `n${s.ids[0]}`);
    return n;
  });
}

function drawSystem(el: HTMLDivElement, measures: SheetMeasure[], fifths: number, minor: boolean, width: number, first: boolean, last: boolean, sigs: Set<number>): Anchors[] {
  el.replaceChildren();
  const renderer = new Renderer(el, Renderer.Backends.SVG);
  renderer.resize(width, HEIGHT);
  const ctx = renderer.getContext();
  ctx.scale(SCALE, SCALE);
  const load = measures.reduce((n, m) => n + need(m), 0);
  // a short last line is not pulled out to the margin
  const w = 24 + (width / SCALE - 24) * (last ? Math.min(1, Math.max(0.35, (load / roomFor(width)) * 1.4)) : 1);
  const head = 74 + Math.abs(fifths) * 11 + (first ? 30 : 0);
  const weight = need, total = load;
  let x = 24;
  return measures.map((m, i) => {
    const showSig = sigs.has(m.number);
    const wide = (i === 0 ? head : showSig ? 30 : 0) + ((w - 32 - head) * weight(m)) / total;
    const width = Math.min(wide, w - 8 - x);
    const staves = (['R', 'L'] as const).map((hand, k) => {
      const s = new Stave(x, TOP + k * GAP, width);
      if (i === 0) s.addClef(midPitch[hand].clef).addKeySignature(signatureName(fifths));
      if (showSig) s.addTimeSignature(`${m.numerator}/${m.denominator}`);
      if (hand === 'R') s.setMeasure(m.number);
      return s;
    });
    const start = Math.max(...staves.map((s) => s.getNoteStartX()));
    staves.forEach((s) => s.setNoteStartX(start).setContext(ctx).drawWithStyle());
    if (i === 0) {
      new StaveConnector(staves[0], staves[1]).setType('brace').setContext(ctx).drawWithStyle();
      new StaveConnector(staves[0], staves[1]).setType('singleLeft').setContext(ctx).drawWithStyle();
    }
    new StaveConnector(staves[0], staves[1]).setType('singleRight').setContext(ctx).drawWithStyle();
    const notes = { R: vexNotes(m.hands.R, 'R', fifths, minor), L: vexNotes(m.hands.L, 'L', fifths, minor) };
    const tuplets: Tuplet[] = [];
    for (const hand of ['R', 'L'] as const)
      for (const beat of new Set(m.hands[hand].filter((s) => s.tuplet).map((s) => s.beat))) {
        const at = m.hands[hand].flatMap((s, k) => (s.tuplet && s.beat === beat ? [k] : []));
        const six = m.hands[hand][at[0]].tuplet === 6;
        tuplets.push(new Tuplet(at.map((k) => notes[hand][k]), { numNotes: six ? 6 : 3, notesOccupied: six ? 4 : 2, bracketed: false, ratioed: false }));
      }
    const voices = (['R', 'L'] as const).map((hand) => {
      const v = new Voice({ numBeats: m.numerator, beatValue: m.denominator }).setMode(VoiceMode.SOFT).addTickables(notes[hand]);
      Accidental.applyAccidentals([v], signatureName(fifths));
      return v;
    });
    const beams = (['R', 'L'] as const).flatMap((hand) => {
      const groups: StaveNote[][] = [];
      m.hands[hand].forEach((s, k) => {
        if (!s.pitches.length || s.ticks >= 16) return void groups.push([]);
        const prev = m.hands[hand][k - 1];
        if (!prev || prev.beat !== s.beat || !groups.length) groups.push([]);
        groups[groups.length - 1].push(notes[hand][k]);
      });
      return groups.filter((g) => g.length > 1).map((g) => new Beam(g, true));
    });
    const formatter = new Formatter();
    voices.forEach((v) => formatter.joinVoices([v]));
    formatter.format(voices, Math.max(40, x + width - start - 16));
    voices.forEach((v, k) => v.setContext(ctx).setStave(staves[k]).drawWithStyle());
    beams.forEach((b) => b.setContext(ctx).drawWithStyle());
    tuplets.forEach((t) => t.setContext(ctx).drawWithStyle());
    for (const hand of ['R', 'L'] as const)
      m.hands[hand].forEach((s, k) => {
        if (!s.tied || !notes[hand][k + 1]) return;
        const all = s.pitches.map((_, n) => n);
        new StaveTie({ firstNote: notes[hand][k], lastNote: notes[hand][k + 1], firstIndexes: all, lastIndexes: all }).setContext(ctx).drawWithStyle();
      });
    const points = new Map<number, number>();
    for (const hand of ['R', 'L'] as const) m.hands[hand].forEach((s, k) => points.set(s.at, Math.min(points.get(s.at) ?? Infinity, notes[hand][k].getAbsoluteX() * SCALE)));
    if (!points.has(0)) points.set(0, start * SCALE);
    const end = (x + width) * SCALE;
    x += width;
    return { bar: m.number, length: m.length, points: [...[...points].sort((a, b) => a[0] - b[0]), [m.length, end]] as [number, number][] };
  });
}

function System({ measures, fifths, minor, width, first, last, sigs, onDrawn, onPick }: { measures: SheetMeasure[]; fifths: number; minor: boolean; width: number; first: boolean; last: boolean; sigs: Set<number>; onDrawn: (a: Anchors[]) => void; onPick: (bar: number, part: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const anchors = useRef<Anchors[]>([]);
  const [near, setNear] = useState(first);
  useEffect(() => {
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '600px' });
    io.observe(box.current!);
    return () => io.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!near) return;
    anchors.current = drawSystem(paper.current!, measures, fifths, minor, width, first, last, sigs);
    onDrawn(anchors.current);
  }, [near, measures, fifths, minor, width, first, last, sigs, onDrawn]);
  return (
    <div
      ref={box}
      className="system"
      style={{ height: HEIGHT }}
      data-first={measures[0].number}
      onClick={(e) => {
        const x = e.clientX - box.current!.getBoundingClientRect().left;
        const a = anchors.current.find((m) => x < m.points[m.points.length - 1][1]);
        if (!a) return;
        const i = Math.max(0, a.points.findIndex(([, px]) => px > x + 6) - 1);
        onPick(a.bar, a.points[i][0] / a.length);
      }}
    >
      <div ref={paper} />
    </div>
  );
}

export default function Sheet({ score, firstBar, lastBar, hands, position, onSeek, marks, note = true }: { score: ScoreJson; firstBar: number; lastBar: number; hands: 'both' | 'L' | 'R'; /** the place in the score, in its own seconds */ position: () => number; onSeek: (scoreTime: number) => void; /** how each note went, by its id: good, early, late or miss */ marks?: Map<number, string>; /** say below that it was worked out */ note?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const { measures, fit } = useMemo(() => {
    const bars = score.bars.slice(firstBar - 1, lastBar);
    return engrave(score.notes.filter((n) => n.bar >= firstBar && n.bar <= lastBar && (hands === 'both' || n.hand === hands)), bars);
  }, [score, firstBar, lastBar, hands]);
  const fifths = signature(score.key ?? 'C');
  const systems = useMemo(() => {
    const out: SheetMeasure[][] = [];
    const room = roomFor(width);
    let used = 0;
    for (const m of measures) {
      const size = need(m);
      if (!out.length || used + size > Math.max(room, size) || out[out.length - 1].length >= 6) {
        out.push([]);
        used = 0;
      }
      out[out.length - 1].push(m);
      used += size;
    }
    return out;
  }, [measures, width]);
  const sigs = useMemo(() => new Set(measures.filter((m, i) => i === 0 || m.numerator !== measures[i - 1].numerator || m.denominator !== measures[i - 1].denominator).map((m) => m.number)), [measures]);
  const places = useRef(new Map<number, Anchors>());
  // a chord is marked by the worst of its notes; a missed one also gets a cross, so colour is not the only sign
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const paint = useMemo(
    () => () => {
      const el = box.current;
      if (!el) return;
      for (const m of measures)
        for (const s of [...m.hands.R, ...m.hands.L]) {
          const g = s.ids.length ? el.querySelector<SVGGElement>(`[id="vf-n${s.ids[0]}"]`) : null;
          if (!g) continue;
          const said = s.ids.map((id) => marksRef.current?.get(id)).filter(Boolean) as string[];
          const mark = ['miss', 'early', 'late', 'good'].find((v) => said.includes(v)) ?? '';
          if ((g.dataset.mark ?? '') === mark) continue;
          g.dataset.mark = mark;
          g.querySelector('.cross')?.remove();
          if (mark !== 'miss') continue;
          const b = g.getBBox(), t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          t.setAttribute('class', 'cross');
          t.setAttribute('x', String(b.x + b.width / 2));
          t.setAttribute('y', String(b.y - 4));
          t.setAttribute('text-anchor', 'middle');
          t.textContent = '×';
          g.append(t);
        }
    },
    [measures],
  );
  useEffect(paint, [paint, marks]);
  const drawn = useMemo(() => (list: Anchors[]) => (list.forEach((a) => places.current.set(a.bar, a)), paint()), [paint]);

  // the playhead: a line over the current system, which is scrolled into view as it changes
  useEffect(() => {
    let raf = 0, last = -1;
    const systemOf = new Map(systems.flatMap((s, i) => s.map((m) => [m.number, i] as const)));
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const line = head.current, el = box.current;
      if (!line || !el) return;
      const t = position();
      const bars = score.bars;
      let b = firstBar - 1;
      while (b < lastBar - 1 && bars[b].end <= t) b++;
      const bar = bars[b], a = places.current.get(bar.number), sys = systemOf.get(bar.number) ?? 0;
      if (!a) return;
      const at = Math.max(0, Math.min(1, (t - bar.start) / (bar.end - bar.start))) * a.length;
      const i = Math.max(1, a.points.findIndex(([tick]) => tick > at));
      const [t0, x0] = a.points[i - 1], [t1, x1] = a.points[i] ?? a.points[a.points.length - 1];
      line.style.transform = `translate(${x0 + ((x1 - x0) * (at - t0)) / Math.max(1, t1 - t0)}px, ${sys * HEIGHT + 14}px)`;
      if (sys !== last) {
        const smooth = last >= 0 && document.documentElement.dataset.motion === 'full' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollTo({ top: Math.max(0, sys * HEIGHT - (el.clientHeight - HEIGHT) / 3), behavior: smooth ? 'smooth' : 'auto' });
        last = sys;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [systems, score, firstBar, lastBar, position]);

  if (fit > FREE)
    return (
      <div className="sheet" ref={box}>
        <p className="sheet-note">This recording was played freely, not to a beat, so it cannot be written down faithfully. The falling notes show it exactly.</p>
      </div>
    );
  return (
    <div className="sheet" ref={box} aria-label="Sheet music">
      {width > 0 && (
        <div style={{ position: 'relative' }}>
          <div ref={head} className="playhead" style={{ height: 186 }} />
          {systems.map((s, i) => (
            <System
              key={`${s[0].number}:${width}`}
              measures={s}
              fifths={fifths}
              minor={isMinor(score.key ?? '')}
              width={width}
              first={i === 0}
              last={i === systems.length - 1 && i > 0}
              sigs={sigs}
              onDrawn={drawn}
              onPick={(bar, part) => {
                const b = score.bars[bar - 1];
                onSeek(b.start + (b.end - b.start) * part);
              }}
            />
          ))}
        </div>
      )}
      {note && <p className="sheet-note">Written out from the MIDI file. Values and note names are worked out from the timing and the key.</p>}
    </div>
  );
}
