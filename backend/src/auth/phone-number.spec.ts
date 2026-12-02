import { describe, expect, it } from 'vitest';
import { hasGivenNameAndSurname, InvalidPersonNameError, normalizePersonName } from './person-name.js';
import { InvalidPhoneNumberError, normalizeAuthPhone, normalizeZimbabweMobile } from './phone-number.js';

describe('Zimbabwe mobile numbers', () => {
  it.each([
    ['0771234567', '+263771234567'],
    ['263771234567', '+263771234567'],
    ['+263771234567', '+263771234567'],
    ['+263 77 123 4567', '+263771234567'],
    ['00263771234567', '+263771234567'],
    ['+2630771234567', '+263771234567'],
    ['771234567', '+263771234567'],
    ['0712345678', '+263712345678'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeZimbabweMobile(input)).toBe(expected);
  });

  it.each(['', '123', '+14155552671', '+263212345678', '077123', 'phone'])(
    'rejects %s',
    (input) => {
      expect(() => normalizeZimbabweMobile(input)).toThrow(InvalidPhoneNumberError);
    },
  );
});

describe('Netherlands mobile numbers', () => {
  it.each([
    ['+31612345678', '+31612345678'],
    ['+31 6 1234 5678', '+31612345678'],
    ['0031612345678', '+31612345678'],
    ['31612345678', '+31612345678'],
    ['0612345678', '+31612345678'],
    ['612345678', '+31612345678'],
    ['+310612345678', '+31612345678'],
    ['310612345678', '+31612345678'],
    ['00310612345678', '+31612345678'],
  ])('normalizes %s in production', (input, expected) => {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_TEST_NL_PHONE_NUMBERS;
    expect(normalizeAuthPhone(input)).toBe(expected);
  });

  it('stores one E.164 value for equivalent Netherlands formats', () => {
    const normalized = [
      '+31612345678',
      '+31 6 1234 5678',
      '0031612345678',
      '00310612345678',
      '31612345678',
      '310612345678',
      '+310612345678',
      '0612345678',
      '612345678',
    ].map((input) => normalizeAuthPhone(input));
    expect(new Set(normalized)).toEqual(new Set(['+31612345678']));
  });

  it('stores one E.164 value for equivalent Zimbabwe formats', () => {
    const normalized = ['0771234567', '771234567', '+263 77 123 4567', '00263771234567', '+2630771234567', '263771234567']
      .map((input) => normalizeAuthPhone(input));
    expect(new Set(normalized)).toEqual(new Set(['+263771234567']));
  });

  it('keeps a local Zimbabwe number on the Zimbabwe country code', () => {
    expect(normalizeAuthPhone('0771234567')).toBe('+263771234567');
    expect(normalizeAuthPhone('+263 77 123 4567')).toBe('+263771234567');
  });

  it('rejects a Dutch number with the wrong length or a landline', () => {
    expect(() => normalizeAuthPhone('+3161234567')).toThrow('Enter a valid mobile number.');
    expect(() => normalizeAuthPhone('+316123456789')).toThrow(InvalidPhoneNumberError);
    expect(() => normalizeAuthPhone('+31712345678')).toThrow(InvalidPhoneNumberError);
    expect(() => normalizeAuthPhone('+14155552671')).toThrow(InvalidPhoneNumberError);
    expect(() => normalizeAuthPhone('+442071234567')).toThrow(InvalidPhoneNumberError);
    expect(() => normalizeAuthPhone('+263212345678')).toThrow(InvalidPhoneNumberError);
    expect(() => normalizeAuthPhone('0201234567')).toThrow(InvalidPhoneNumberError);
  });

  it('keeps Zimbabwe-only checks from accepting a Netherlands mobile', () => {
    expect(() => normalizeZimbabweMobile('+31612345678')).toThrow('Enter a valid mobile number.');
    expect(() => normalizeZimbabweMobile('0612345678')).toThrow(InvalidPhoneNumberError);
    expect(normalizeZimbabweMobile('0771234567')).toBe('+263771234567');
  });
});

describe('person names', () => {
  it('collapses surrounding and repeated spaces', () => {
    expect(normalizePersonName('  Tendai   Moyo ')).toBe('Tendai Moyo');
  });

  it('rejects an empty name', () => {
    expect(() => normalizePersonName('   ')).toThrow(InvalidPersonNameError);
  });

  it('accepts a surname, extra spaces, and punctuation without requiring exactly two words', () => {
    expect(hasGivenNameAndSurname('Tariro')).toBe(false);
    expect(hasGivenNameAndSurname(normalizePersonName('  mary   ann   smith '))).toBe(true);
    expect(hasGivenNameAndSurname("Mary-Ann O'Connor")).toBe(true);
    expect(hasGivenNameAndSurname('Jo Lee')).toBe(true);
  });
});
