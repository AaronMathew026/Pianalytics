import { describe, expect, it } from 'vitest';
import type { Generation } from './api';
import { fmtDuration, fmtInt, fmtPercent, fmtRelativeDay, generationLabel } from './format';
import { learnHref, parseRoute, pieceHref, playHref } from './router';

const gen = (over: Partial<Generation>): Generation => ({
  status: 'done', generator: 'fallback', model: null, error: null, cost_usd: null, updated_at: null,
  model_role_enabled: false, step: null, routed_model: null, routed_plan_model: null, plan: null, queued: false, claude_available: false, progress: null, ...over,
});

describe('routes', () => {
  it('parses every screen', () => {
    expect(parseRoute('')).toEqual({ screen: 'home' });
    expect(parseRoute('#/')).toEqual({ screen: 'home' });
    expect(parseRoute('#/library')).toEqual({ screen: 'library' });
    expect(parseRoute('#/library/abc')).toEqual({ screen: 'piece', piece: 'abc' }); // old links open the course
    expect(parseRoute('#/piece/abc')).toEqual({ screen: 'piece', piece: 'abc' });
    expect(parseRoute('#/play/abc?take=t1')).toEqual({ screen: 'play', piece: 'abc', take: 't1' });
    expect(parseRoute('#/play')).toEqual({ screen: 'library' });
    expect(parseRoute('#/learn/abc?section=s3&step=time:9-10')).toEqual({ screen: 'learn', piece: 'abc', section: 's3', step: 'time:9-10' });
    expect(parseRoute('#/learn/abc?section=s3')).toEqual({ screen: 'learn', piece: 'abc', section: 's3' });
    expect(parseRoute('#/learn')).toEqual({ screen: 'learn' });
    expect(parseRoute('#/recap')).toEqual({ screen: 'progress' }) // old links;
    expect(parseRoute('#/settings')).toEqual({ screen: 'settings' });
    expect(parseRoute('#/nowhere')).toEqual({ screen: 'home' });
  });
  it('round-trips learn links', () => {
    expect(parseRoute(learnHref('a b', 's2'))).toEqual({ screen: 'learn', piece: 'a b', section: 's2' });
    expect(parseRoute(learnHref('p', 's2', 'notes:9-10:R'))).toEqual({ screen: 'learn', piece: 'p', section: 's2', step: 'notes:9-10:R' });
    expect(parseRoute(playHref('p', { section: 's1' }))).toEqual({ screen: 'play', piece: 'p', section: 's1' });
    expect(parseRoute(pieceHref('a/b'))).toEqual({ screen: 'piece', piece: 'a/b' });
    expect(parseRoute(pieceHref('a/b', 'plan'))).toEqual({ screen: 'piece', piece: 'a/b', tab: 'plan' });
    expect(parseRoute('#/piece/x?tab=nonsense')).toEqual({ screen: 'piece', piece: 'x' });
  });
});

describe('formatting', () => {
  it('formats numbers and durations', () => {
    expect(fmtInt(1234567)).toBe('1,234,567');
    expect(fmtDuration(304)).toBe('5:04');
    expect(fmtDuration(59.6)).toBe('1:00');
    expect(fmtPercent(0.9512, 1)).toBe('95.1%');
    expect(fmtPercent(null)).toBe('–');
  });
  it('says how long ago', () => {
    const today = new Date('2026-12-18T10:00:00');
    expect(fmtRelativeDay(null, today)).toBe('never');
    expect(fmtRelativeDay('2026-12-18T08:00:00', today)).toBe('today');
    expect(fmtRelativeDay('2026-12-17T23:00:00', today)).toBe('yesterday');
    expect(fmtRelativeDay('2026-12-14T09:00:00', today)).toBe('4 days ago');
    expect(fmtRelativeDay('2026-11-02T09:00:00', today)).toBe('2 Nov');
  });
});

describe('generation status', () => {
  it('describes each state', () => {
    expect(generationLabel(gen({}))).toEqual({ text: 'Quick guide', busy: false, failed: false });
    expect(generationLabel(gen({ generator: 'model', model: 'claude-opus-5-5' })).text).toBe('Full AI course by claude-opus-5-5');
    const planning = generationLabel(gen({ status: 'running', step: 'plan', queued: true }));
    expect(planning.busy && planning.text).toBe('Planning the course, step 1 of 2');
    expect(generationLabel(gen({ status: 'running', step: 'generate', queued: true })).text.startsWith('Writing the course, step 2 of 2')).toBe(true);
    expect(generationLabel(gen({ status: 'failed', error: 'x' })).failed).toBe(true);
  });
});
