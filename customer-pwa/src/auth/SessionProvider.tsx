import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearStoredProfile } from '../account/profileLoad';
import { clearSessionDataCache } from '../account/sessionDataCache';
import { clearOtherAccountCaches, clearPrivateCustomerCaches, customerAccountId } from '../privacy/privateCache';
import { invalidateAuthenticatedRequests, isDiscardedRequest, setUnauthorizedRecovery } from '../api/client';
import { restoredSessionTree } from '../app/navigation';
import { SessionContext, type SessionContextValue, type SessionStatus } from './sessionContext';
import { logoutSession, refreshSession } from './api';
import {
  clearPersistedSession,
  CUSTOMER_SESSION_STORAGE_KEY,
  isRefreshTransportFailure,
  isSessionRejection,
  nextAccessAfterBlockedRefresh,
  planSessionRestore,
  readPersistedSession,
  sameSession,
  sessionFromStorageValue,
  writePersistedSession,
  type AuthSession,
} from './contracts';
import { clearRegistrationProof } from './proof';
import { detachCustomerPush } from '../pwa/pushApi';
import { rememberReplacementSignOut } from './replacementSignOut';
import {
  blockRefreshToken,
  browserRefreshLock,
  clearBlockedRefreshTokens,
  clearCustomerSessionIfCurrent,
  createCustomerRefresher,
  createSessionRevoker,
  fingerprintRefreshToken,
  logoutUnderRefreshLock,
  refreshTokenIsBlocked,
  RefreshNeedsRevoke,
  revokeCustomerSessionIfCurrent,
} from './refreshCoordination';

const blockedInThisTab = new Set<string>();
const LOGOUT_NETWORK_TIMEOUT_MS = 8_000;
let logoutInProgress = false;
let signInSerial = 0;
let logoutRequest: AbortController | null = null;

const revokeCapturedSession = createSessionRevoker(async (session) => {
  await logoutSession(session.accessToken);
});

const customerRefresh = createCustomerRefresher({
  getLock: browserRefreshLock,
  read: loadStoredSession,
  write: storeSession,
  remove: removeStoredSession,
  isBlocked: (token) => refreshTokenIsBlocked(localStorage, token, blockedInThisTab),
  block: async (token) => {
    blockedInThisTab.add(await fingerprintRefreshToken(token));
    try {
      await blockRefreshToken(localStorage, token);
    } catch {
      // This tab still remembers the fingerprint and will not send the token again.
    }
  },
  now: () => Date.now(),
  refresh: refreshSession,
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const initial = useRef<InitialSession | null>(null);
  if (initial.current === null) initial.current = initialCustomerSession();
  const [status, setStatus] = useState<SessionStatus>(initial.current.status);
  const [session, setSession] = useState<AuthSession | null>(initial.current.session);
  const sessionRef = useRef<AuthSession | null>(initial.current.session);

  const adopt = useCallback((next: AuthSession | null, nextStatus: SessionStatus) => {
    const previousAccount = customerAccountId(sessionRef.current?.accessToken);
    const nextAccount = customerAccountId(next?.accessToken);
    if (!next || (previousAccount !== null && previousAccount !== nextAccount)) {
      invalidateAuthenticatedRequests();
      clearStoredProfile();
      clearSessionDataCache();
    }
    if (previousAccount !== null && previousAccount !== nextAccount) {
      clearPrivateCustomerCaches(localStorage, sessionStorage);
    } else if (nextAccount && previousAccount !== nextAccount) {
      clearOtherAccountCaches(nextAccount, localStorage, sessionStorage);
    }
    sessionRef.current = next;
    setSession(next);
    setStatus(nextStatus);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const stored = loadStoredSession();
      const plan = planSessionRestore(stored, Date.now());
      if (!stored || plan.action === 'signed-out') {
        if (stored) {
          const kept = await revokeStoredSessionIfCurrent(stored);
          if (!active || logoutInProgress) return;
          if (kept) {
            adopt(kept, 'signed-in');
            return;
          }
        }
        if (active) adopt(null, 'signed-out');
        return;
      }
      if (plan.action === 'use') {
        adopt(stored, 'signed-in');
        return;
      }
      try {
        const next = await customerRefresh.refresh(stored);
        if (active && !logoutInProgress) adopt(next, 'signed-in');
      } catch (error: unknown) {
        if (!active || logoutInProgress || isDiscardedRequest(error)) return;
        const kept = await settleFailedRefresh(stored, error);
        if (!active || logoutInProgress) return;
        if (kept !== undefined) {
          adopt(kept, kept ? 'signed-in' : 'signed-out');
          return;
        }
        adopt(stored, 'signed-in');
      }
    })();
    return () => {
      active = false;
    };
  }, [adopt]);

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== CUSTOMER_SESSION_STORAGE_KEY || event.storageArea !== localStorage) return;
      const next = sessionFromStorageValue(event.newValue);
      if (!next) {
        blockedInThisTab.clear();
        adopt(null, 'signed-out');
        return;
      }
      adopt(next, 'signed-in');
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [adopt]);

  useEffect(() => {
    setUnauthorizedRecovery(async () => {
      const current = loadStoredSession();
      if (!current) return null;
      if (await refreshTokenIsBlocked(localStorage, current.refreshToken, blockedInThisTab)) {
        if (nextAccessAfterBlockedRefresh(current, Date.now()) === 'use') return null;
        const kept = await revokeStoredSessionIfCurrent(current);
        if (logoutInProgress) return null;
        adopt(kept, kept ? 'signed-in' : 'signed-out');
        return kept?.accessToken ?? null;
      }
      try {
        const next = await customerRefresh.refresh(current);
        if (logoutInProgress) return null;
        adopt(next, 'signed-in');
        return next.accessToken;
      } catch (error) {
        if (logoutInProgress || isDiscardedRequest(error)) return null;
        const kept = await settleFailedRefresh(current, error);
        if (logoutInProgress) return null;
        if (kept === undefined) return null;
        adopt(kept, kept ? 'signed-in' : 'signed-out');
        return kept?.accessToken ?? null;
      }
    });
    return () => setUnauthorizedRecovery(null);
  }, [adopt]);

  const saveSession = useCallback((next: AuthSession) => {
    signInSerial += 1;
    logoutInProgress = false;
    logoutRequest?.abort();
    logoutRequest = null;
    clearStoredProfile();
    storeSession(next);
    adopt(next, 'signed-in');
    clearRegistrationProof();
  }, [adopt]);

  const signOut = useCallback(async () => {
    const serial = signInSerial;
    const leavingCurrentSignIn = () => signInSerial === serial;
    const abort = new AbortController();
    logoutRequest = abort;
    logoutInProgress = true;
    clearSessionDataCache();
    invalidateAuthenticatedRequests();
    try {
      await logoutUnderRefreshLock({
        lock: browserRefreshLock(),
        read: () => loadStoredSession() ?? (sessionRef.current ? { ...sessionRef.current } : null),
        clear: () => {
          if (!leavingCurrentSignIn()) return;
          removeStoredSession();
          adopt(null, 'signed-out');
        },
        revoke: async (accessToken) => {
          if (!leavingCurrentSignIn()) return;
          clearRegistrationProof();
          if (!accessToken) return;
          try {
            await detachCustomerPush(accessToken, localStorage, {
              timeoutMs: LOGOUT_NETWORK_TIMEOUT_MS,
              sessionControl: true,
              signal: abort.signal,
              stillCurrent: leavingCurrentSignIn,
            });
          } catch {
            // The pending push token remains for the next successful detach.
          }
          if (!leavingCurrentSignIn()) return;
          try {
            await logoutSession(accessToken, abort.signal);
          } catch {
            // Local sign-out already finished.
          }
        },
      });
    } finally {
      if (logoutRequest === abort) logoutRequest = null;
      if (leavingCurrentSignIn()) logoutInProgress = false;
    }
    return leavingCurrentSignIn();
  }, [adopt]);

  const accessToken = useCallback(async () => {
    if (logoutInProgress) return null;
    const current = loadStoredSession();
    if (!current) {
      if (sessionRef.current) adopt(null, 'signed-out');
      return null;
    }
    if (!sameSession(current, sessionRef.current)) adopt(current, 'signed-in');
    const plan = planSessionRestore(current, Date.now());
    if (plan.action === 'signed-out') {
      const kept = await revokeStoredSessionIfCurrent(current);
      if (logoutInProgress) return null;
      adopt(kept, kept ? 'signed-in' : 'signed-out');
      return kept?.accessToken ?? null;
    }
    if (plan.action === 'use') return current.accessToken;
    if (await refreshTokenIsBlocked(localStorage, current.refreshToken, blockedInThisTab)) {
      if (nextAccessAfterBlockedRefresh(current, Date.now()) === 'use') return current.accessToken;
      const kept = await revokeStoredSessionIfCurrent(current);
      if (logoutInProgress) return null;
      adopt(kept, kept ? 'signed-in' : 'signed-out');
      return kept?.accessToken ?? null;
    }
    try {
      const next = await customerRefresh.refresh(current);
      if (logoutInProgress) return null;
      adopt(next, 'signed-in');
      return next.accessToken;
    } catch (error) {
      if (logoutInProgress || isDiscardedRequest(error)) return null;
      const kept = await settleFailedRefresh(current, error);
      if (logoutInProgress) return null;
      if (kept === undefined) throw error;
      adopt(kept, kept ? 'signed-in' : 'signed-out');
      return kept?.accessToken ?? null;
    }
  }, [adopt]);

  const value = useMemo<SessionContextValue>(() => ({
    status,
    session,
    saveSession,
    signOut,
    accessToken,
  }), [accessToken, saveSession, session, signOut, status]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

function settleRejectedRefresh(refreshToken: string): Promise<AuthSession | null> {
  return clearCustomerSessionIfCurrent({
    lock: browserRefreshLock(),
    refreshToken,
    read: loadStoredSession,
    remove: removeStoredSession,
  });
}

async function settleFailedRefresh(snapshot: AuthSession, error: unknown): Promise<AuthSession | null | undefined> {
  if (isDiscardedRequest(error)) return undefined;
  if (isSessionRejection(error)) {
    rememberReplacementSignOut(error);
    return settleRejectedRefresh(snapshot.refreshToken);
  }
  if (isRefreshTransportFailure(error) || error instanceof RefreshNeedsRevoke) {
    rememberReplacementSignOut(error);
    return revokeStoredSessionIfCurrent(snapshot);
  }
  return undefined;
}

function revokeStoredSessionIfCurrent(snapshot: AuthSession): Promise<AuthSession | null> {
  return revokeCustomerSessionIfCurrent({
    lock: browserRefreshLock(),
    session: snapshot,
    read: loadStoredSession,
    remove: removeStoredSession,
    revoke: revokeCapturedSession,
  });
}

type InitialSession = { status: SessionStatus; session: AuthSession | null };

function initialCustomerSession(): InitialSession {
  try {
    const stored = loadStoredSession();
    const plan = planSessionRestore(stored, Date.now());
    if (plan.action === 'use' && stored && restoredSessionTree(plan.action) === 'signed-in') {
      return { status: 'signed-in', session: stored };
    }
    if (restoredSessionTree(plan.action) === 'session-check') return { status: 'loading', session: null };
    return { status: 'signed-out', session: null };
  } catch {
    return { status: 'loading', session: null };
  }
}

function storeSession(next: AuthSession): void {
  writePersistedSession(next, localStorage);
  sessionStorage.removeItem(CUSTOMER_SESSION_STORAGE_KEY);
}

function removeStoredSession(): void {
  clearPersistedSession(localStorage, sessionStorage);
  clearBlockedRefreshTokens(localStorage);
  blockedInThisTab.clear();
}

function loadStoredSession(): AuthSession | null {
  try {
    return readPersistedSession(localStorage, sessionStorage);
  } catch {
    return null;
  }
}

