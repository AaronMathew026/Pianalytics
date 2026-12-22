// One line of music to read, on the staff of its hand.
import { useEffect, useRef } from 'react';
import { Accidental, Formatter, Renderer, Stave, StaveNote, Voice, VoiceMode } from 'vexflow/bravura';
import { signature, signatureName, spell } from '../viz/notation';

export default function Staff({ notes, hand, keyName, at, wrong }: { notes: number[]; hand: 'R' | 'L'; keyName: string; at: number; wrong: Set<number> }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current!;
    const draw = () => {
      const width = Math.min(760, el.parentElement!.clientWidth - 32), k = window.innerHeight < 560 ? 0.8 : width < 520 ? 0.95 : 1.35;
      el.replaceChildren();
      const r = new Renderer(el, Renderer.Backends.SVG);
      r.resize(width, 190 * k);
      const ctx = r.getContext();
      ctx.scale(k, k);
      const fifths = signature(keyName), clef = hand === 'R' ? 'treble' : 'bass';
      const stave = new Stave(4, 40, width / k - 8).addClef(clef).addKeySignature(signatureName(fifths)).setContext(ctx);
      stave.drawWithStyle();
      const list = notes.map((p, i) => {
        const s = spell(p, fifths);
        const n = new StaveNote({ keys: [`${s.letter.toLowerCase()}${s.accidental}/${s.octave}`], duration: 'q', clef, autoStem: true });
        const colour = i === at ? '#8a5a12' : i < at ? (wrong.has(i) ? '#b5382c' : '#2f7d4f') : '#16171a';
        n.setStyle({ fillStyle: colour, strokeStyle: colour });
        return n;
      });
      const v = new Voice({ numBeats: notes.length, beatValue: 4 }).setMode(VoiceMode.SOFT).addTickables(list);
      Accidental.applyAccidentals([v], signatureName(fifths));
      new Formatter().joinVoices([v]).format([v], width / k - stave.getNoteStartX() - 28);
      v.setContext(ctx).setStave(stave).drawWithStyle();
      // where you are: a mark under the note, so it is not told by colour alone
      if (at < list.length) {
        const x = list[at].getAbsoluteX() + 6;
        ctx.setFillStyle('#8a5a12');
        ctx.beginPath();
        ctx.moveTo(x, 142);
        ctx.lineTo(x - 6, 151);
        ctx.lineTo(x + 6, 151);
        ctx.closePath();
        ctx.fill();
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el.parentElement!);
    return () => ro.disconnect();
  }, [notes, hand, keyName, at, wrong]);
  return <div ref={box} role="img" aria-label={`${notes.length} notes on the ${hand === 'R' ? 'treble' : 'bass'} staff in ${keyName} major. You are at note ${Math.min(at + 1, notes.length)}.`} />;
}
