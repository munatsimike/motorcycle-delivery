import { describe, expect, it } from 'vitest';
import { label } from './labels';
import { moneyValue, topUpBody, wholeMetres, type TopUpDraft } from './money';

describe('money and top-up payload', () => {
  it('normalizes valid amounts without losing precision', () => {
    expect(moneyValue('5', false)).toBe('5.00');
    expect(moneyValue(' 5.5 ', false)).toBe('5.50');
    expect(moneyValue('5.25', false)).toBe('5.25');
    expect(moneyValue('5.00', false)).toBe('5.00');
    expect(moneyValue('9999999999.99', false)).toBe('9999999999.99');
  });

  it('preserves amount limits and accepts zero only where allowed', () => {
    for (const value of ['0', '0.0', '0.00']) {
      expect(moneyValue(value, false)).toBeNull();
      expect(moneyValue(value, true)).toBe('0.00');
    }
    for (const value of ['', '5.', '5.555', '10000000000', '-5', '5e2']) {
      expect(moneyValue(value, true)).toBeNull();
    }
    expect(wholeMetres('500')).toBe(500);
    expect(wholeMetres('-1')).toBeNull();
  });

  it('labels known statuses and keeps the same top-up key in the body contract', () => {
    expect(label('NO_RIDER_FOUND')).toBe('No rider found');
    const draft: TopUpDraft = {
      idempotencyKey: 'key-1',
      amount: '2.00',
      method: 'ECOCASH',
      externalReceiptNumber: 'ignored',
      ecocashReference: 'MP1',
    };
    expect(topUpBody(draft)).toEqual({
      currency: 'USD',
      method: 'ECOCASH',
      amount: '2.00',
      paymentReceived: true,
      externalReceiptNumber: null,
      ecocashReference: 'MP1',
    });
    expect(topUpBody({ ...draft, method: 'CASH', externalReceiptNumber: 'R-1', ecocashReference: 'MP1' })).toMatchObject({
      method: 'CASH',
      externalReceiptNumber: 'R-1',
      ecocashReference: null,
    });
  });
});
