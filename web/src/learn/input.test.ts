import { beforeAll, describe, expect, it, vi } from 'vitest';

let octaveFor: typeof import('./input').octaveFor;
beforeAll(async () => {
  vi.stubGlobal('window', globalThis); // input.ts asks the platform when it loads
  ({ octaveFor } = await import('./input'));
});

describe('the octave of the computer keyboard', () => {
  it('stays where it is while it reaches the notes left', () => {
    expect(octaveFor([64], [52, 64], 48)).toBe(48);
    expect(octaveFor([], [60], 48)).toBe(48);
  });
  it('covers the whole chord if it can, then what is left of it, then the lowest key left', () => {
    expect(octaveFor([72, 76], [72, 76], 48)).toBe(72);
    expect(octaveFor([67], [52, 67], 48)).toBe(60); // Twinkle, bar 2: E3 is down, G4 is still to play
    expect(octaveFor([40, 67], [40, 67], 60)).toBe(36);
    expect(octaveFor([67], [40, 67], 36)).toBe(60);
  });
});
