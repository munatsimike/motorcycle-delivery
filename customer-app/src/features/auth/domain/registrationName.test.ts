import { describe, expect, it } from 'vitest';

import {
  REGISTRATION_NAME_AND_SURNAME,
  REGISTRATION_NAME_LETTERS,
  collapseRegistrationName,
  registrationFullNameIssue,
} from './registrationName';

describe('registration full name', () => {
  it('accepts a name and surname and collapses extra spaces', () => {
    expect(registrationFullNameIssue('  Tendai   Moyo ')).toBeNull();
    expect(collapseRegistrationName('  Tendai   Moyo ')).toBe('Tendai Moyo');
    expect(registrationFullNameIssue('Tendai Joe Moyo')).toBeNull();
    expect(registrationFullNameIssue('Ann Moyo')).toBeNull();
  });

  it('rejects a name or surname shorter than 3 letters', () => {
    expect(registrationFullNameIssue('Tendai M')).toBe(REGISTRATION_NAME_LETTERS);
    expect(registrationFullNameIssue('Te Moyo')).toBe(REGISTRATION_NAME_LETTERS);
  });

  it('rejects a single word', () => {
    expect(registrationFullNameIssue('Tendai')).toBe(REGISTRATION_NAME_AND_SURNAME);
    expect(registrationFullNameIssue('  Tendai  ')).toBe(REGISTRATION_NAME_AND_SURNAME);
  });

  it('requires a full name and does not require an address', () => {
    expect(registrationFullNameIssue('')).toBe(REGISTRATION_NAME_AND_SURNAME);
    expect(registrationFullNameIssue('Tendai Moyo')).toBeNull();
  });
});
