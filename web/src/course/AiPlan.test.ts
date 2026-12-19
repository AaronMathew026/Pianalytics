import { describe, expect, it } from 'vitest';
import type { StepRun } from '../api';
import { fmtSeconds, phaseText } from './AiPlan';

const run = (over: Partial<StepRun>): StepRun => ({
  step: 'plan',
  attempt: 1,
  model: 'haiku',
  phase: 'writing',
  started_at: '',
  elapsed_s: 3,
  chars: 100,
  sections_expected: 4,
  sections: [],
  fraction: 0.2,
  ...over,
});

describe('AI plan progress text', () => {
  it('says what the running step is doing', () => {
    expect(phaseText(null, null)).toBe('Starting Claude Code…');
    expect(phaseText(run({ phase: 'thinking' }), null)).toContain('thinking about the structure');
    expect(
      phaseText(
        run({
          sections: [
            { id: 's1', label: 'Opening' },
            { id: 's2', label: null },
          ],
        }),
        null,
      ),
    ).toBe('Planning section 2 of ~4');
    expect(phaseText(run({ step: 'generate', sections: [{ id: 's1', label: 'Opening' }] }), null)).toBe('Writing section 1 of 4: Opening');
    expect(phaseText(run({ phase: 'checking', attempt: 2 }), null)).toContain('second try');
  });
  it('formats durations', () => {
    expect(fmtSeconds(4.4)).toBe('4 s');
    expect(fmtSeconds(65)).toBe('1 min 05 s');
    expect(fmtSeconds(null)).toBe('');
  });
});
