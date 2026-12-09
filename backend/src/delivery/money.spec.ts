import { describe, expect, it } from 'vitest';
import { formatCents, roundSuggestedCents } from './money.js';

describe('suggested price rounding', () => {
  it.each([[320, 300], [340, 300], [349, 300], [350, 400], [360, 400], [400, 400], [440, 400], [460, 500], [500, 500], [600, 600], [0, 0]])(
    'rounds USD %i cents to %i cents', (cents, expected) => {
      expect(roundSuggestedCents(cents, 100)).toBe(expected);
    },
  );
  it('preserves half-unit rounding for ZiG', () => {
    expect(roundSuggestedCents(10_560, 50)).toBe(10_550);
    expect(roundSuggestedCents(10_575, 50)).toBe(10_600);
  });

  it('rounds generated suggestions to the nearest 0.50 and leaves exact halves', () => {
    expect(formatCents(roundSuggestedCents(2_005))).toBe('20.00');
    expect(formatCents(roundSuggestedCents(2_030))).toBe('20.50');
    expect(formatCents(roundSuggestedCents(2_075))).toBe('21.00');
    expect(formatCents(roundSuggestedCents(2_024))).toBe('20.00');
    expect(formatCents(roundSuggestedCents(2_025))).toBe('20.50');
    expect(formatCents(roundSuggestedCents(2_000))).toBe('20.00');
    expect(formatCents(roundSuggestedCents(2_050))).toBe('20.50');
    expect(formatCents(roundSuggestedCents(0))).toBe('0.00');
  });
});
