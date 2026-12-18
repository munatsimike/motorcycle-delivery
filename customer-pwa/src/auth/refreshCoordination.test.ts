import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canRefreshAfterUnauthorized,
  clearPersistedSession,
  readPersistedSession,
  readSession,
  sessionFromStorageValue,
  writePersistedSession,
  type AuthSession,
  type KeyValueStore,
} from './contracts.ts';
import {
  blockRefreshToken,
  blockedRefreshFingerprints,
  clearBlockedRefreshTokens,
  createCustomerRefresher,
  createSessionRevoker,
  logoutUnderRefreshLock,
  queueRefreshLock,
  RefreshNeedsRevoke,
  type RefreshLock,
  refreshTokenIsBlocked,
  revokeCustomerSessionIfCurrent,
  BLOCKED_REFRESH_STORAGE_KEY,
  type CustomerRefreshShared,
} from './refreshCoordination.ts';

const now = Date.parse('2026-11-12T12:00:00.000Z');

test('two tabs refresh one token once and the second tab adopts the rotated session', async () => {
  let calls = 0;
  const { storage, openTab } = sharedTabs(async (token) => {
    calls += 1;
    assert.equal(token, 'refresh-1');
    return session('refresh-2', 'access-2');
  });
  writePersistedSession(session(), storage);
  const first = openTab();
  const second = openTab();
  const [left, right] = await Promise.all([
    first.refresh(session()),
    second.refresh(session()),
  ]);
  assert.equal(calls, 1);
  assert.equal(left.refreshToken, 'refresh-2');
  assert.equal(right.refreshToken, 'refresh-2');
  assert.equal(readPersistedSession(storage)?.accessToken, 'access-2');
});

test('one tab sends one refresh for overlapping requests', async () => {
  let calls = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { storage, openTab } = sharedTabs(async () => {
    calls += 1;
    await gate;
    return session('refresh-2', 'access-2');
  });
  writePersistedSession(session(), storage);
  const tab = openTab();
  const pending = Promise.all([tab.refresh(session()), tab.refresh(session())]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 1);
  release();
  const [left, right] = await pending;
  assert.equal(calls, 1);
  assert.equal(left.accessToken, right.accessToken);
});

test('a late rejected refresh does not delete a newer session', async () => {
  let removed = false;
  const { storage, openTab } = sharedTabs(async () => {
    writePersistedSession(session('refresh-2', 'access-2'), storage);
    const error = new Error('Authentication failed.');
    Object.assign(error, { status: 401 });
    throw error;
  }, () => {
    removed = true;
  });
  writePersistedSession(session(), storage);
  const adopted = await openTab().refresh(session());
  assert.equal(adopted.refreshToken, 'refresh-2');
  assert.equal(removed, false);
  assert.equal(readPersistedSession(storage)?.refreshToken, 'refresh-2');
});

test('logout clears the shared session for every tab', async () => {
  const { storage, lock } = sharedTabs(async () => session());
  writePersistedSession(session(), storage);
  blockToken(storage, 'refresh-1');
  let revoked: string | null = null;
  await logoutUnderRefreshLock({
    lock,
    read: () => readPersistedSession(storage),
    clear: () => {
      clearPersistedSession(storage);
      clearBlockedRefreshTokens(storage);
    },
    revoke: async (accessToken) => {
      revoked = accessToken;
    },
  });
  assert.equal(revoked, 'access-1');
  assert.equal(readPersistedSession(storage), null);
  assert.equal(sessionFromStorageValue(null), null);
  assert.equal(storage.getItem('riders.customer.refresh.blocked'), null);
});

test('a timed-out refresh is not sent again while the access token can still be used', async () => {
  let calls = 0;
  const { storage, openTab } = sharedTabs(async () => {
    calls += 1;
    throw new Error('The request timed out. Check your connection and try again.');
  });
  writePersistedSession(session(), storage);
  const first = await openTab().refresh(session());
  const second = await openTab().refresh(session());
  assert.equal(calls, 1);
  assert.equal(first.accessToken, 'access-1');
  assert.equal(second.accessToken, 'access-1');
  assert.equal(readPersistedSession(storage)?.refreshToken, 'refresh-1');
});

test('a closed PWA reopens the persisted session without another refresh', () => {
  const closed = memoryStore();
  writePersistedSession(session(), closed);
  const reopened = readPersistedSession(closed);
  assert.deepEqual(reopened, session());
});

test('WhatsApp login persists a session and authenticated calls can refresh once', () => {
  const storage = memoryStore();
  const signedIn = readSession({
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    accessTokenExpiresAt: '2026-11-12T12:20:00.000Z',
    refreshTokenExpiresAt: '2026-12-12T12:00:00.000Z',
  });
  writePersistedSession(signedIn, storage);
  assert.deepEqual(readPersistedSession(storage), signedIn);
  assert.equal(canRefreshAfterUnauthorized('/customers/me/deliveries', 401, false), true);
  assert.equal(canRefreshAfterUnauthorized('/customers/me/deliveries', 401, true), false);
  assert.equal(canRefreshAfterUnauthorized('/auth/customer/login/whatsapp/verify', 401, false), false);
  assert.equal(canRefreshAfterUnauthorized('/auth/session/refresh', 401, false), false);
});

test('a browser without a shared lock does not send a refresh', async () => {
  let calls = 0;
  const storage = memoryStore();
  writePersistedSession(session(), storage);
  const tab = createCustomerRefresher({
    getLock: () => null,
    read: () => readPersistedSession(storage),
    write: (next) => writePersistedSession(next, storage),
    remove: () => clearPersistedSession(storage),
    isBlocked: () => false,
    block: () => undefined,
    now: () => now,
    refresh: async () => {
      calls += 1;
      return session('refresh-2', 'access-2');
    },
  });
  const kept = await tab.refresh(session());
  assert.equal(calls, 0);
  assert.equal(kept.accessToken, 'access-1');
});

function sharedTabs(
  refresh: CustomerRefreshShared['refresh'],
  remove: () => void = () => undefined,
): {
  storage: KeyValueStore & { values: Map<string, string> };
  lock: ReturnType<typeof queueRefreshLock>;
  openTab: () => ReturnType<typeof createCustomerRefresher>;
} {
  const storage = memoryStore();
  const lock = queueRefreshLock();
  const blocked = new Set<string>();
  const shared: CustomerRefreshShared = {
    getLock: () => lock,
    read: () => readPersistedSession(storage),
    write: (next) => writePersistedSession(next, storage),
    remove: () => {
      remove();
      clearPersistedSession(storage);
    },
    isBlocked: (token) => blocked.has(token),
    block: (token) => {
      blocked.add(token);
    },
    now: () => now,
    refresh,
  };
  return {
    storage,
    lock,
    openTab: () => createCustomerRefresher(shared),
  };
}

function blockToken(storage: KeyValueStore, token: string): void {
  storage.setItem('riders.customer.refresh.blocked', JSON.stringify([token]));
}

test('logout revokes an expired access token and still finishes offline', async () => {
  const { storage, lock } = sharedTabs(async () => session());
  const expired = session();
  expired.accessTokenExpiresAt = '2026-11-12T11:00:00.000Z';
  writePersistedSession(expired, storage);
  let revoked: string | null = null;
  await logoutUnderRefreshLock({
    lock,
    read: () => readPersistedSession(storage),
    clear: () => {
      clearPersistedSession(storage);
      clearBlockedRefreshTokens(storage);
    },
    revoke: async (accessToken) => {
      revoked = accessToken;
      throw new Error('Network request failed. Check your connection and try again.');
    },
  });
  assert.equal(revoked, 'access-1');
  assert.equal(readPersistedSession(storage), null);
});

test('logout waits for an in-flight refresh and revokes the rotated session', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { storage, lock, openTab } = sharedTabs(async () => {
    await gate;
    const rotated = session('refresh-2', 'access-2');
    writePersistedSession(rotated, storage);
    return rotated;
  });
  writePersistedSession(session(), storage);
  const refreshing = openTab().refresh(session());
  await new Promise((resolve) => setTimeout(resolve, 0));
  let revoked: string | null = null;
  const signingOut = logoutUnderRefreshLock({
    lock,
    read: () => readPersistedSession(storage),
    clear: () => clearPersistedSession(storage),
    revoke: async (accessToken) => {
      revoked = accessToken;
    },
  });
  release();
  await refreshing;
  await signingOut;
  assert.equal(revoked, 'access-2');
  assert.equal(readPersistedSession(storage), null);
});

test('a logout revocation does not clear a session created while it is in flight', async () => {
  const { storage, lock } = sharedTabs(async () => session());
  writePersistedSession(session(), storage);
  await logoutUnderRefreshLock({
    lock,
    read: () => readPersistedSession(storage),
    clear: () => clearPersistedSession(storage),
    revoke: async () => {
      writePersistedSession(session('refresh-new', 'access-new'), storage);
    },
  });
  assert.equal(readPersistedSession(storage)?.refreshToken, 'refresh-new');
});

test('a newer sign-in is neither revoked nor cleared', async () => {
  const { storage, lock } = sharedTabs(async () => session());
  writePersistedSession(session('refresh-new', 'access-new'), storage);
  let calls = 0;
  const kept = await revokeCustomerSessionIfCurrent({
    lock,
    session: session(),
    read: () => readPersistedSession(storage),
    remove: () => clearPersistedSession(storage),
    revoke: async () => {
      calls += 1;
    },
  });
  assert.equal(calls, 0);
  assert.equal(kept?.refreshToken, 'refresh-new');
});

test('an invalidated session is revoked once and removed after an offline logout', async () => {
  const { storage, lock } = sharedTabs(async () => session());
  writePersistedSession(session(), storage);
  let calls = 0;
  const revoke = createSessionRevoker(async () => {
    calls += 1;
    throw new Error('Network request failed. Check your connection and try again.');
  });
  const removed = await revokeCustomerSessionIfCurrent({
    lock,
    session: session(),
    read: () => readPersistedSession(storage),
    remove: () => clearPersistedSession(storage),
    revoke,
  });
  assert.equal(removed, null);
  writePersistedSession(session(), storage);
  await revokeCustomerSessionIfCurrent({
    lock,
    session: session(),
    read: () => readPersistedSession(storage),
    remove: () => clearPersistedSession(storage),
    revoke,
  });
  assert.equal(calls, 1);
  assert.equal(readPersistedSession(storage), null);
});

test('a timed-out refresh stays signed in until the access token expires', async () => {
  let calls = 0;
  const { storage, openTab } = sharedTabs(async () => {
    calls += 1;
    throw new Error('Network request failed. Check your connection and try again.');
  });
  writePersistedSession(session(), storage);
  const kept = await openTab().refresh(session());
  assert.equal(calls, 1);
  assert.equal(kept.accessToken, 'access-1');
  assert.equal(readPersistedSession(storage)?.refreshToken, 'refresh-1');
});

test('a blocked refresh is not retried after its access token expires', async () => {
  const storage = memoryStore();
  const expired = session();
  expired.accessTokenExpiresAt = '2026-11-12T11:00:00.000Z';
  writePersistedSession(expired, storage);
  await blockRefreshToken(storage, 'refresh-1');
  const tab = createCustomerRefresher({
    getLock: () => queueRefreshLock(),
    read: () => readPersistedSession(storage),
    write: (next) => writePersistedSession(next, storage),
    remove: () => clearPersistedSession(storage),
    isBlocked: (token) => refreshTokenIsBlocked(storage, token),
    block: (token) => blockRefreshToken(storage, token),
    now: () => now,
    refresh: async () => session('refresh-2', 'access-2'),
  });
  await assert.rejects(tab.refresh(expired), (error: unknown) => error instanceof RefreshNeedsRevoke);
  assert.equal(readPersistedSession(storage)?.refreshToken, 'refresh-1');
  const stored = storage.getItem(BLOCKED_REFRESH_STORAGE_KEY) ?? '';
  assert.equal(stored.includes('refresh-1'), false);
  assert.equal(await refreshTokenIsBlocked(storage, 'refresh-1'), true);
});

test('a delayed logout keeps a same-account session created while revocation is in flight', async () => {
  const storage = memoryStore();
  writePersistedSession(session(), storage);
  let serial = 1;
  const ownsLogout = () => serial === 1;
  let revoked: string | null = null;
  await logoutUnderRefreshLock({
    lock: queueRefreshLock(),
    read: () => readPersistedSession(storage),
    clear: () => {
      if (!ownsLogout()) return;
      clearPersistedSession(storage);
    },
    revoke: async (accessToken) => {
      serial += 1;
      writePersistedSession(session('refresh-same-account', 'access-same-account'), storage);
      if (!ownsLogout()) return;
      revoked = accessToken;
    },
  });
  assert.equal(ownsLogout(), false);
  assert.equal(revoked, null);
  assert.equal(readPersistedSession(storage)?.refreshToken, 'refresh-same-account');
});

test('logout finishes when the refresh lock stays busy', async () => {
  const storage = memoryStore();
  writePersistedSession(session(), storage);
  const lock: RefreshLock = {
    exclusive(_work, signal) {
      return new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  };
  await logoutUnderRefreshLock({
    lock,
    waitMs: 20,
    read: () => readPersistedSession(storage),
    clear: () => clearPersistedSession(storage),
    revoke: async () => undefined,
  });
  assert.equal(readPersistedSession(storage), null);
});

test('revocation deduplication remembers a fingerprint instead of the raw refresh token', async () => {
  const storage = memoryStore();
  let calls = 0;
  const revoke = createSessionRevoker(async (sessionToRevoke) => {
    calls += 1;
    storage.setItem('seen', sessionToRevoke.refreshToken);
  });
  await revoke(session());
  await revoke(session());
  storage.removeItem('seen');
  assert.equal(calls, 1);
  assert.equal(storage.getItem('seen'), null);
  assert.equal([...storage.values.values()].some((value) => value.includes('refresh-1')), false);
});

test('an existing raw blocked refresh token is migrated to a fingerprint', async () => {
  const storage = memoryStore();
  storage.setItem(BLOCKED_REFRESH_STORAGE_KEY, JSON.stringify(['refresh-1', 'refresh-1']));
  assert.equal(await refreshTokenIsBlocked(storage, 'refresh-1'), true);
  const stored = await blockedRefreshFingerprints(storage);
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.includes('refresh'), false);
  assert.equal(storage.getItem(BLOCKED_REFRESH_STORAGE_KEY)?.includes('refresh-1'), false);
});

function session(refreshToken = 'refresh-1', accessToken = 'access-1'): AuthSession {
  return {
    accessToken,
    refreshToken,
    accessTokenExpiresAt: '2026-11-12T12:20:00.000Z',
    refreshTokenExpiresAt: '2026-12-12T12:00:00.000Z',
  };
}

function memoryStore(): KeyValueStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function cookieSession(access: string): AuthSession {
  return { ...session('cookie', access), refreshTransport: 'cookie' };
}

test('two cookie tabs adopt one rotation without refreshing the successor', async () => {
  let calls = 0;
  const { storage, openTab } = sharedTabs(async (token) => {
    assert.equal(token, 'cookie');
    return cookieSession('rotated-' + ++calls);
  });
  const first = cookieSession('original');
  writePersistedSession(first, storage);
  const results = await Promise.all([openTab().refresh(first), openTab().refresh(first)]);
  assert.equal(calls, 1);
  assert.deepEqual(results.map((value) => value.accessToken), ['rotated-1', 'rotated-1']);
});

test('a late cookie rejection cannot clear another account sign-in', async () => {
  const { storage, openTab } = sharedTabs(async () => {
    writePersistedSession(cookieSession('other-account'), storage);
    throw Object.assign(new Error('Authentication failed.'), { status: 401 });
  });
  const first = cookieSession('original');
  writePersistedSession(first, storage);
  assert.equal((await openTab().refresh(first)).accessToken, 'other-account');
  assert.equal(readPersistedSession(storage)?.accessToken, 'other-account');
});

test('cookie revocation deduplicates per session and still revokes a later sign-in', async () => {
  const calls: string[] = [];
  const revoke = createSessionRevoker(async (value) => { calls.push(value.accessToken); });
  await revoke(cookieSession('first'));
  await revoke(cookieSession('first'));
  await revoke(cookieSession('second'));
  assert.deepEqual(calls, ['first', 'second']);
});

test('a late successful cookie refresh cannot overwrite another account sign-in', async () => {
  const { storage, openTab } = sharedTabs(async () => {
    writePersistedSession(cookieSession('other-account'), storage);
    return cookieSession('late-first-account');
  });
  const first = cookieSession('original');
  writePersistedSession(first, storage);
  assert.equal((await openTab().refresh(first)).accessToken, 'other-account');
  assert.equal(readPersistedSession(storage)?.accessToken, 'other-account');
});

test('a timeout blocks only the affected cookie session', async () => {
  let calls = 0;
  const { storage, openTab } = sharedTabs(async () => {
    if (++calls === 1) throw new Error('The request timed out.');
    return cookieSession('rotated');
  });
  const first = cookieSession('first');
  writePersistedSession(first, storage);
  await openTab().refresh(first);
  await openTab().refresh(first);
  assert.equal(calls, 1);
  const next = cookieSession('next');
  writePersistedSession(next, storage);
  assert.equal((await openTab().refresh(next)).accessToken, 'rotated');
  assert.equal(calls, 2);
});
