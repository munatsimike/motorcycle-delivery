// The provider request ended without a confirmed acceptance or rejection.
// The code, when one was created locally, stays in memory only long enough
// to bind the challenge. It is not part of the error message or a log.
export class AmbiguousVerificationDispatch extends Error {
  readonly codeHash: string | null;

  constructor(codeHash: string | null = null) {
    super('WhatsApp verification dispatch did not finish');
    this.name = 'AmbiguousVerificationDispatch';
    this.codeHash = codeHash;
  }
}

const PRE_SUBMISSION_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
]);

export function verificationDispatchTimedOut(error: unknown): boolean {
  return errorNames(error).some((name) => name === 'TimeoutError' || name === 'AbortError');
}

// A transport failure is ambiguous unless it happened before the connection
// existed. HTTP 5xx and unreadable success bodies are classified by the caller
// because they are responses, not thrown network errors.
export function providerAcceptanceAmbiguous(error: unknown): boolean {
  if (verificationDispatchTimedOut(error)) {
    return true;
  }
  const codes = errorCodes(error);
  if (codes.some((code) => PRE_SUBMISSION_CODES.has(code))) {
    return false;
  }
  return codes.length > 0 || error instanceof TypeError;
}

function errorNames(error: unknown): string[] {
  const names: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 4; depth += 1) {
    names.push(current.name);
    current = current.cause;
  }
  return names;
}

function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 4) {
      return;
    }
    const record = value as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.code === 'string' && /^[A-Z0-9_]+$/.test(record.code)) {
      codes.push(record.code);
    }
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) {
        visit(item, depth + 1);
      }
    }
    visit(record.cause, depth + 1);
  };
  visit(error, 0);
  return codes;
}
