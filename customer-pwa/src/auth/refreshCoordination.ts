import {
  isRefreshTransportFailure,
  isSessionRejection,
  nextAccessAfterBlockedRefresh,
  sameSession,
  type AuthSession,
  type KeyValueStore,
} from './contracts.ts';

export const CUSTOMER_REFRESH_LOCK_NAME = 'riders.customer.session.refresh';
export const BLOCKED_REFRESH_STORAGE_KEY = 'riders.customer.refresh.blocked';

export class SessionRejected extends Error {
  readonly status = 401;

  constructor() {
    super('Authentication failed.');
    this.name = 'SessionRejected';
  }
}

export const LOGOUT_LOCK_WAIT_MS = 15_000;

export type RefreshLock = {
  exclusive<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
};

export class RefreshNeedsRevoke extends Error {
  constructor() {
    super('Authentication failed.');
    this.name = 'RefreshNeedsRevoke';
  }
}

export type CustomerRefreshShared = {
  getLock: () => RefreshLock | null;
  read: () => AuthSession | null;
  write: (session: AuthSession) => void;
  remove: () => void;
  isBlocked: (token: string) => boolean | Promise<boolean>;
  block: (token: string) => void | Promise<void>;
  now: () => number;
  refresh: (refreshToken: string) => Promise<AuthSession>;
};

export function browserRefreshLock(): RefreshLock | null {
  if (typeof navigator === 'undefined' || typeof navigator.locks?.request !== 'function') {
    return null;
  }
  const locks = navigator.locks;
  return {
    exclusive<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      return locks.request(CUSTOMER_REFRESH_LOCK_NAME, { mode: 'exclusive', signal }, () => work()).then((value) => value);
    },
  };
}

export function queueRefreshLock(): RefreshLock {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    exclusive<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(signal.reason);
      let rejectWait: ((reason: unknown) => void) | null = null;
      const abortWait = () => rejectWait?.(signal?.reason);
      signal?.addEventListener('abort', abortWait, { once: true });
      const ready = new Promise<void>((resolve, reject) => {
        rejectWait = reject;
        tail.then(() => {
          signal?.removeEventListener('abort', abortWait);
          if (signal?.aborted) reject(signal.reason);
          else resolve();
        }, reject);
      });
      const run = ready.then(() => work());
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}

const REFRESH_FINGERPRINT = /^[0-9a-f]{64}$/;

export async function fingerprintRefreshToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function readBlockedEntries(storage: KeyValueStore): string[] {
  const raw = storage.getItem(BLOCKED_REFRESH_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      storage.removeItem(BLOCKED_REFRESH_STORAGE_KEY);
      return [];
    }
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(-5);
  } catch {
    storage.removeItem(BLOCKED_REFRESH_STORAGE_KEY);
    return [];
  }
}

export async function blockedRefreshFingerprints(storage: KeyValueStore): Promise<string[]> {
  const entries = readBlockedEntries(storage);
  const fingerprints: string[] = [];
  let changed = false;
  for (const entry of entries) {
    const fingerprint = REFRESH_FINGERPRINT.test(entry) ? entry : await fingerprintRefreshToken(entry);
    if (fingerprint !== entry) changed = true;
    if (!fingerprints.includes(fingerprint)) fingerprints.push(fingerprint);
  }
  const kept = fingerprints.slice(-5);
  if (changed || kept.length !== entries.length) {
    if (kept.length === 0) storage.removeItem(BLOCKED_REFRESH_STORAGE_KEY);
    else storage.setItem(BLOCKED_REFRESH_STORAGE_KEY, JSON.stringify(kept));
  }
  return kept;
}

export async function blockRefreshToken(storage: KeyValueStore, token: string): Promise<void> {
  const fingerprint = await fingerprintRefreshToken(token);
  const next = (await blockedRefreshFingerprints(storage)).filter((item) => item !== fingerprint);
  next.push(fingerprint);
  storage.setItem(BLOCKED_REFRESH_STORAGE_KEY, JSON.stringify(next.slice(-5)));
}

export async function refreshTokenIsBlocked(
  storage: KeyValueStore,
  token: string,
  memory?: ReadonlySet<string>,
): Promise<boolean> {
  const fingerprint = await fingerprintRefreshToken(token);
  if (memory?.has(fingerprint)) return true;
  return (await blockedRefreshFingerprints(storage)).includes(fingerprint);
}

// The cookie transport marker is constant across rotations and accounts.
// The access token identifies this generation without reading the HttpOnly cookie.
export function refreshKey(session: AuthSession): string {
  return session.refreshTransport === 'cookie' ? 'cookie:' + session.accessToken : session.refreshToken;
}

export function createSessionRevoker(
  revoke: (session: AuthSession) => Promise<void>,
): (session: AuthSession) => Promise<void> {
  const sent = new Set<string>();
  return async (session) => {
    const fingerprint = await fingerprintRefreshToken(refreshKey(session));
    if (sent.has(fingerprint)) return;
    sent.add(fingerprint);
    await revoke(session);
  };
}

export function clearBlockedRefreshTokens(storage: KeyValueStore): void {
  storage.removeItem(BLOCKED_REFRESH_STORAGE_KEY);
}

export function createCustomerRefresher(shared: CustomerRefreshShared): {
  refresh: (expected: AuthSession) => Promise<AuthSession>;
} {
  const flights = new Map<string, Promise<AuthSession>>();
  return {
    refresh(expected) {
      const key = refreshKey(expected);
      const existing = flights.get(key);
      if (existing) return existing;
      const flight = refreshCustomerSession({
        ...shared,
        lock: shared.getLock(),
        expected,
        now: shared.now(),
      }).finally(() => {
        flights.delete(key);
      });
      flights.set(key, flight);
      return flight;
    },
  };
}

type HeldRefresh = Omit<CustomerRefreshShared, 'now' | 'getLock'> & {
  lock: RefreshLock | null;
  expected: AuthSession;
  now: number;
};

export async function refreshCustomerSession(deps: HeldRefresh): Promise<AuthSession> {
  if (!deps.lock) return refreshWhileHeld(deps, false);
  let entered = false;
  try {
    return await deps.lock.exclusive(async () => {
      entered = true;
      return refreshWhileHeld(deps, true);
    });
  } catch (error) {
    if (!entered) return refreshWhileHeld(deps, false);
    throw error;
  }
}

export async function clearCustomerSessionIfCurrent(deps: {
  lock: RefreshLock | null;
  expected: AuthSession;
  read: () => AuthSession | null;
  remove: () => void;
}): Promise<AuthSession | null> {
  const run = (): AuthSession | null => {
    const stored = deps.read();
    if (stored && !sameSession(stored, deps.expected)) return stored;
    deps.remove();
    return null;
  };
  if (!deps.lock) return run();
  return withRefreshLock(deps.lock, run);
}

export async function revokeCustomerSessionIfCurrent(deps: {
  lock: RefreshLock | null;
  session: AuthSession;
  read: () => AuthSession | null;
  remove: () => void;
  revoke: (session: AuthSession) => Promise<void>;
}): Promise<AuthSession | null> {
  const run = async (): Promise<AuthSession | null> => {
    const stored = deps.read();
    if (!stored) return null;
    if (!sameSession(stored, deps.session)) return stored;
    try {
      await deps.revoke(deps.session);
    } catch {
      // One logout attempt is enough. Local cleanup still removes this session.
    }
    const after = deps.read();
    if (!after) return null;
    if (!sameSession(after, deps.session)) return after;
    deps.remove();
    return null;
  };
  if (!deps.lock) return run();
  return withRefreshLock(deps.lock, run);
}

export async function logoutUnderRefreshLock(deps: {
  lock: RefreshLock | null;
  read: () => AuthSession | null;
  clear: () => void;
  revoke: (accessToken: string | null) => Promise<void>;
  waitMs?: number;
}): Promise<void> {
  const run = async () => {
    const snapshot = deps.read();
    deps.clear();
    try {
      await deps.revoke(snapshot?.accessToken ?? null);
    } catch {
      // Local sign-out has finished. The revocation attempt is not repeated.
    }
  };
  if (!deps.lock) {
    await run();
    return;
  }
  await withRefreshLock(deps.lock, run, deps.waitMs ?? LOGOUT_LOCK_WAIT_MS);
}

async function refreshWhileHeld(deps: HeldRefresh, allowNetwork: boolean): Promise<AuthSession> {
  const stored = deps.read();
  if (!stored) throw new SessionRejected();
  if (!sameSession(stored, deps.expected)) return stored;
  if (await deps.isBlocked(refreshKey(stored)) || !allowNetwork) return keepOrReject(deps, stored);
  try {
    const next = await deps.refresh(stored.refreshToken);
    const after = deps.read();
    if (!after || !sameSession(after, stored)) {
      if (after) return after;
      throw new SessionRejected();
    }
    deps.write(next);
    return next;
  } catch (error) {
    if (error instanceof SessionRejected) throw error;
    if (isRefreshTransportFailure(error)) {
      await deps.block(refreshKey(stored));
      const after = deps.read();
      if (after && !sameSession(after, stored)) return after;
      const usable = after ?? stored;
      if (nextAccessAfterBlockedRefresh(usable, deps.now) === 'use') return usable;
      throw error;
    }
    if (isSessionRejection(error)) {
      const after = deps.read();
      if (after && !sameSession(after, stored)) return after;
      deps.remove();
    }
    throw error;
  }
}

function keepOrReject(deps: Pick<HeldRefresh, 'read' | 'now'>, stored: AuthSession): AuthSession {
  const after = deps.read();
  if (after && !sameSession(after, stored)) return after;
  const usable = after ?? stored;
  if (nextAccessAfterBlockedRefresh(usable, deps.now) === 'use') return usable;
  throw new RefreshNeedsRevoke();
}

async function withRefreshLock<T>(lock: RefreshLock, work: () => Promise<T> | T, waitMs?: number): Promise<T> {
  let entered = false;
  const controller = typeof waitMs === 'number' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => {
    if (!entered) controller.abort();
  }, waitMs) : null;
  try {
    return await lock.exclusive(async () => {
      entered = true;
      if (timer) clearTimeout(timer);
      return work();
    }, controller?.signal);
  } catch (error) {
    if (!entered) return work();
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
