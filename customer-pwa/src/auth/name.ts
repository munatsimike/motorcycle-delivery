import { hasGivenNameAndSurname } from '../text/format.ts';

export const REGISTRATION_NAME_AND_SURNAME = 'Enter your first and last name.';

export function registrationNameFieldError(error: string | null): string | null {
  if (error === REGISTRATION_NAME_AND_SURNAME) return error;
  return null;
}

export function registrationDetailsIssue(fullName: string): string | null {
  const name = collapseRegistrationName(fullName);
  if (!hasGivenNameAndSurname(name)) return REGISTRATION_NAME_AND_SURNAME;
  return null;
}

export function collapseRegistrationName(fullName: string): string {
  return fullName.trim().replace(/\s+/g, ' ');
}
