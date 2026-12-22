import { useId } from 'react';
import type { LessonPrefs } from '../api';
import { PATHS } from '../learn/steps';
import { Segmented } from '../ui';

/** How to learn a piece: the path through each section, mini-section size, hands and tempo. */
export function PathPicker({ value, onChange }: { value: LessonPrefs; onChange: (p: LessonPrefs) => void }) {
  const set = (patch: Partial<LessonPrefs>) => onChange({ ...value, ...patch });
  const group = useId();
  const usesChunks = value.path !== 'section';
  const usesHands = value.path === 'guided' || value.path === 'notes';
  const usesTempo = value.path === 'guided' || value.path === 'chunks';
  return (
    <div className="path-picker">
      <div className="choices four" role="radiogroup" aria-label="Learning path">
        {PATHS.map((p, i) => (
          <label key={p.value} className="choice">
            <input type="radio" className="sr-only" name={group} checked={value.path === p.value} onChange={() => set({ path: p.value })} />
            <span className="choice-head">
              <b>{p.label}</b>
              {i === 0 && <span className="badge accent">Recommended</span>}
            </span>
            <span className="small muted">{p.detail}</span>
            <PathDiagram path={p.value} />
          </label>
        ))}
      </div>
      <div className="path-options">
        {usesChunks && (
          <div className="field">
            <span>Mini-section size</span>
            <Segmented<string>
              label="Mini-section size"
              value={String(value.chunk_bars)}
              onChange={(v) => set({ chunk_bars: Number(v) as LessonPrefs['chunk_bars'] })}
              options={[
                { value: '0', label: 'From the course' },
                { value: '1', label: '1 bar' },
                { value: '2', label: '2 bars' },
                { value: '4', label: '4 bars' },
              ]}
            />
          </div>
        )}
        {usesHands && (
          <div className="field">
            <span>Note by note</span>
            <Segmented<LessonPrefs['hands']>
              label="Hands for note by note"
              value={value.hands}
              onChange={(v) => set({ hands: v })}
              options={[
                { value: 'together', label: 'Hands together' },
                { value: 'separate', label: 'Right, left, then both' },
              ]}
            />
          </div>
        )}
        {usesTempo && (
          <div className="field">
            <span>Mini-sections in time at</span>
            <Segmented<string>
              label="Mini-section tempo"
              value={String(value.tempo)}
              onChange={(v) => set({ tempo: Number(v) as LessonPrefs['tempo'] })}
              options={[
                { value: '50', label: '50%' },
                { value: '70', label: '70%' },
                { value: '100', label: '100%' },
              ]}
            />
          </div>
        )}
      </div>
      <p className="small faint" style={{ margin: '12px 0 0' }}>
        The whole section is always played at its own tempo rung (50%, then 70%, then 100%). Two clean runs at 100% on different days master it.
      </p>
    </div>
  );
}

/** A row of little blocks showing the shape of a path: dots for note by note, bars for in time. */
function PathDiagram({ path }: { path: LessonPrefs['path'] }) {
  const n = <i className="pd n" />, t = <i className="pd t" />, w = <i className="pd w" />;
  const chunk = (k: number) => (
    <span key={k} className="pd-group">
      {(path === 'guided' || path === 'notes') && n}
      {(path === 'guided' || path === 'chunks') && t}
    </span>
  );
  return (
    <span className="path-diagram" aria-hidden="true">
      {path !== 'section' && [0, 1, 2].map(chunk)}
      <span className="pd-group">{path === 'notes' ? <i className="pd n wide" /> : w}</span>
    </span>
  );
}

export function describePrefs(p: LessonPrefs): string {
  const path = PATHS.find((x) => x.value === p.path)!.label;
  const parts = [path];
  if (p.path !== 'section') parts.push(p.chunk_bars ? `${p.chunk_bars}-bar mini-sections` : 'mini-sections from the course');
  if ((p.path === 'guided' || p.path === 'notes') && p.hands === 'separate') parts.push('hands separately first');
  if (p.path === 'guided' || p.path === 'chunks') parts.push(`mini-sections at ${p.tempo}%`);
  return parts.join(', ');
}
