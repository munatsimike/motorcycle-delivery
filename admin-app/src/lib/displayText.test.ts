import { describe, expect, it } from 'vitest';
import { formatMotorcycleText, formatStopHint } from './displayText';

describe('motorcycle display text', () => {
  it('title-cases make, model, and colour while keeping acronyms and model codes', () => {
    expect(formatMotorcycleText('HYNDAI BINGO')).toBe('Hyndai Bingo');
    expect(formatMotorcycleText('honda ace')).toBe('Honda Ace');
    expect(formatMotorcycleText('BLACK')).toBe('Black');
    expect(formatMotorcycleText('white')).toBe('White');
    expect(formatMotorcycleText('tvs apache')).toBe('TVS Apache');
    expect(formatMotorcycleText('honda cb125')).toBe('Honda CB125');
    expect(formatMotorcycleText('cb')).toBe('CB');
    expect(formatMotorcycleText('xl')).toBe('XL');
    expect(formatMotorcycleText('')).toBe('');
    expect(formatMotorcycleText('   ')).toBe('');
  });

  it('uses sentence case for hints and hides blank text', () => {
    expect(formatStopHint('NEXT TO THE PARK')).toBe('Next to the park');
    expect(formatStopHint('opposite OK SUPERMARKET')).toBe('Opposite OK supermarket');
    expect(formatStopHint('gate b12')).toBe('Gate B12');
    expect(formatStopHint('  Blue gate  ')).toBe('Blue gate');
    expect(formatStopHint('')).toBe('');
    expect(formatStopHint('   ')).toBe('');
    expect(formatStopHint(null)).toBe('');
  });
});
