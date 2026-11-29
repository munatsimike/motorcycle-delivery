import { isChunkLoadError } from './lazyRoute.ts';

export const SCREEN_RECOVERY_MESSAGE = 'Something went wrong on this screen. Try again.';

export type GuardedScreen = 'welcome' | 'sign-in' | 'create-account' | 'shell' | 'lazy';

export type RecoveryPlan =
  | { action: 'none' }
  | { action: 'chunk' }
  | {
      action: 'reset';
      automatic: false;
      reload: false;
      clearSession: false;
      repeatMutation: false;
      message: string;
    };

const GUARDED_SCREENS: readonly GuardedScreen[] = ['welcome', 'sign-in', 'create-account', 'shell', 'lazy'];

/** A rendering failure resets the screen only. Chunk downloads keep their own recovery. */
export function recoveryFor(error: unknown, screen: GuardedScreen = 'shell'): RecoveryPlan {
  if (!GUARDED_SCREENS.includes(screen) || error == null) return { action: 'none' };
  if (isChunkLoadError(error)) return { action: 'chunk' };
  return {
    action: 'reset',
    automatic: false,
    reload: false,
    clearSession: false,
    repeatMutation: false,
    message: SCREEN_RECOVERY_MESSAGE,
  };
}

const SENSITIVE_DIAGNOSTIC = /eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,}){2}|bearer\s+\S+|password|passwd|secret|authorization|address|phone|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\+?\d[\d\s()-]{7,}\d/i;

/** A diagnostic safe to log: the error name, plus a message only when it has no customer data. */
export function safeDiagnostic(error: unknown): string {
  const name = error instanceof Error && error.name ? error.name : 'Error';
  const message = error instanceof Error ? error.message : '';
  if (!message || SENSITIVE_DIAGNOSTIC.test(message)) return name;
  const cleaned = message.replace(/\s+/g, ' ').trim().slice(0, 160);
  return cleaned ? `${name}: ${cleaned}` : name;
}

/** Removes customer details from a console argument without printing an error stack. */
export function redactLogArgument(value: unknown): unknown {
  if (value instanceof Error) return safeDiagnostic(value);
  if (typeof value !== 'string' || !SENSITIVE_DIAGNOSTIC.test(value)) return value;
  return 'Error';
}
