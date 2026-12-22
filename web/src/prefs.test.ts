import { expect, test } from 'vitest';
import { contrast, merge, readable, SURFACES } from './prefs';

test('a partial change keeps the rest, and lists are replaced whole', () => {
  const base = { stage: { right: '#111111', left: '#222222' }, appearance: { widgets: ['plan', 'goal'] } };
  expect(merge(base, { stage: { left: '#333333' }, appearance: { widgets: ['goal'] } })).toEqual({
    stage: { right: '#111111', left: '#333333' },
    appearance: { widgets: ['goal'] },
  });
});

test('any accent can be read on any surface', () => {
  for (const accent of ['#d0a85c', '#000000', '#ffffff', '#1030ff', '#ffee00', '#7a7a7a'])
    for (const surface of ['#0f1011', '#1b1c1f', '#ffffff', '#fdfaf4']) expect(contrast(readable(accent, surface), surface)).toBeGreaterThanOrEqual(4.5);
  expect(readable('#d0a85c', '#1b1c1f')).toBe('#d0a85c'); // left alone when it already can
});

test('text in the accent colour can be read on every surface of every theme', () => {
  for (const theme of Object.values(SURFACES))
    for (const [name, on] of Object.entries(theme))
      for (const accent of ['#d0a85c', '#c9805f', '#7fa88a', '#6f9fd8', '#b08bc4', '#b9bcc4', '#1030ff'])
        for (const surface of on) expect(contrast(readable(accent, ...on), surface), `${accent} on ${name}`).toBeGreaterThanOrEqual(4.5);
});
