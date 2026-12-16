import { describe, expect, it } from 'vitest';
import { formatMotorcycleText } from './displayText';

describe('motorcycle display text', () => {
  it('title-cases make, model, and colour while keeping acronyms and model codes', () => {
    expect(formatMotorcycleText('HYNDAI BINGO')).toBe('Hyndai Bingo');
    expect(formatMotorcycleText('honda ace')).toBe('Honda Ace');
    expect(formatMotorcycleText('BLACK')).toBe('Black');
    expect(formatMotorcycleText('white')).toBe('White');
    expect(formatMotorcycleText('tvs apache')).toBe('TVS Apache');
    expect(formatMotorcycleText('honda cb125')).toBe('Honda CB125');
    expect(formatMotorcycleText('')).toBe('');
    expect(formatMotorcycleText('   ')).toBe('');
  });
});
