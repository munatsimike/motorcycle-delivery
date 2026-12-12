import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import {
  accountIdFromAccessToken,
  backgroundDisplaysAutomatically,
  backgroundNoticeAction,
  customerPushVisible,
  deliveryPathFromPushData,
  foregroundNoticeKey,
  notificationAccountIdFromAccessToken,
  applyNotificationToggle,
  bookingNotificationRequest,
  bookingPushAlreadyAsked,
  customerBackgroundNotificationOptions,
  DEVELOPMENT_NOTIFICATION_HOST,
  TRANSPARENT_NOTIFICATION_ICON,
  mutedPushAccountIds,
  notificationPermission,
  notificationSettingsAction,
  PUSH_PREFERENCE_KEY,
  pushNotificationsDisabled,
  setPushNotificationsDisabled,
  pushCopy,
  pushDeviceSyncNeeded,
  pushRegistrationAction,
  rememberBookingPushAsked,
  requestBookingPushPermission,
  shouldShowForegroundNotice,
} from './pushPolicy.ts';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const DELIVERY = '22222222-2222-4222-8222-222222222222';

test('notification permission is requested only from an explicit grant', () => {
  assert.equal(notificationPermission({
    notification: true,
    serviceWorker: true,
    permission: 'default',
  }), 'default');
  assert.equal(notificationPermission({
    notification: true,
    serviceWorker: true,
    permission: 'granted',
  }), 'granted');
  assert.equal(notificationPermission({
    notification: true,
    serviceWorker: true,
    permission: 'denied',
  }), 'denied');
  assert.equal(notificationPermission({
    notification: false,
    serviceWorker: true,
    permission: 'default',
  }), 'unsupported');
  assert.equal(notificationPermission({
    notification: true,
    serviceWorker: false,
    permission: null,
  }), 'unsupported');
});

test('More asks for notification permission only while the customer has not decided', () => {
  assert.equal(notificationSettingsAction({ configured: true, permission: 'default' }), 'enable');
  assert.equal(notificationSettingsAction({ configured: true, permission: 'granted' }), 'enabled');
  assert.equal(notificationSettingsAction({ configured: true, permission: 'denied' }), 'blocked');
  assert.equal(notificationSettingsAction({ configured: true, permission: 'unsupported' }), 'unavailable');
  assert.equal(notificationSettingsAction({ configured: false, permission: 'default' }), 'unavailable');
});

test('the first Send a Parcel tap asks once and booking continues after every answer', async () => {
  assert.equal(bookingNotificationRequest({ configured: true, permission: 'default', alreadyAsked: false }), 'request');
  assert.equal(bookingNotificationRequest({ configured: true, permission: 'default', alreadyAsked: true }), 'skip');
  assert.equal(bookingNotificationRequest({ configured: true, permission: 'granted', alreadyAsked: false }), 'skip');
  assert.equal(bookingNotificationRequest({ configured: true, permission: 'denied', alreadyAsked: false }), 'skip');
  assert.equal(bookingNotificationRequest({ configured: false, permission: 'default', alreadyAsked: false }), 'skip');

  const storage = memoryStorage();
  assert.equal(bookingPushAlreadyAsked(storage), false);
  for (const answer of ['granted', 'denied', 'default'] as const) {
    const calls: string[] = [];
    const pending = requestBookingPushPermission({
      configured: true,
      permission: 'default',
      alreadyAsked: false,
      remember: () => {
        calls.push('remember');
        rememberBookingPushAsked(storage);
      },
      request: () => {
        calls.push('request');
        return Promise.resolve(answer);
      },
    });
    assert.deepEqual(calls, ['remember', 'request']);
    await pending;
  }
  assert.equal(bookingPushAlreadyAsked(storage), true);
  assert.equal(requestBookingPushPermission({
    configured: true,
    permission: 'default',
    alreadyAsked: bookingPushAlreadyAsked(storage),
    remember: () => assert.fail('a later tap must not ask again'),
    request: () => Promise.reject(new Error('permission failed')),
  }), null);
  const failed = requestBookingPushPermission({
    configured: true,
    permission: 'default',
    alreadyAsked: false,
    remember: () => undefined,
    request: () => Promise.reject(new Error('permission failed')),
  });
  await failed;
});

test('a restored session registers a granted token and a new account replaces the old binding', () => {
  const token = accessToken(ACCOUNT);
  assert.equal(accountIdFromAccessToken(token), ACCOUNT);
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-1',
    binding: null,
    pendingDetach: false,
  }), 'register');
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-1',
    binding: { accountId: ACCOUNT, token: 'device-1' },
    pendingDetach: false,
  }), 'keep');
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-2',
    binding: { accountId: ACCOUNT, token: 'device-1' },
    pendingDetach: false,
  }), 'register');
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: '33333333-3333-4333-8333-333333333333',
    token: 'device-1',
    binding: { accountId: ACCOUNT, token: 'device-1' },
    pendingDetach: true,
  }), 'register');
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'denied',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-1',
    binding: null,
    pendingDetach: false,
  }), 'wait');
  assert.equal(pushRegistrationAction({
    signedIn: false,
    permission: 'granted',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-1',
    binding: null,
    pendingDetach: false,
  }), 'wait');
});

test('a background notification is not shown twice and a click stays on the delivery route', () => {
  assert.equal(backgroundDisplaysAutomatically({ notification: { title: 'Delivered' } }), true);
  assert.equal(backgroundDisplaysAutomatically({ notification: null }), false);
  const payload = {
    messageId: 'message-1',
    data: { type: 'v2_delivered', deliveryId: DELIVERY },
    notification: { title: 'Delivered', body: 'Your parcel has been delivered.' },
  };
  const key = foregroundNoticeKey(payload);
  assert.equal(shouldShowForegroundNotice(null, key, true), true);
  assert.equal(shouldShowForegroundNotice(key, key, true), false);
  assert.equal(shouldShowForegroundNotice(null, key, false), false);
  assert.equal(deliveryPathFromPushData(payload.data), `/deliveries/${DELIVERY}`);
  assert.equal(deliveryPathFromPushData({ FCM_MSG: { data: { deliveryId: DELIVERY } } }), `/deliveries/${DELIVERY}`);
  assert.equal(deliveryPathFromPushData({ deliveryId: 'https://evil.example/deliveries/1' }), null);
  assert.equal(deliveryPathFromPushData({ deliveryId: '../admin' }), null);
  assert.equal(deliveryPathFromPushData({ FCM_MSG: { fcmOptions: { link: 'https://evil.example' } } }), null);
  assert.equal(customerPushVisible(ACCOUNT, ACCOUNT), true);
  assert.equal(customerPushVisible(null, ACCOUNT), false);
  assert.equal(customerPushVisible(ACCOUNT, '33333333-3333-4333-8333-333333333333'), false);
  assert.equal(backgroundNoticeAction({
    accountVisible: false,
    displaysAutomatically: true,
    hasTitle: true,
  }), 'close');
  assert.equal(backgroundNoticeAction({
    accountVisible: true,
    displaysAutomatically: true,
    hasTitle: true,
  }), 'skip');
  assert.equal(backgroundNoticeAction({
    accountVisible: true,
    displaysAutomatically: false,
    hasTitle: true,
  }), 'show');
  assert.equal(backgroundNoticeAction({
    accountVisible: false,
    displaysAutomatically: false,
    hasTitle: true,
  }), 'skip');
});

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('a customer notification uses the account id and still hides another account', () => {
  const token = accessToken(USER, ACCOUNT);
  assert.equal(accountIdFromAccessToken(token), USER);
  assert.equal(notificationAccountIdFromAccessToken(token), ACCOUNT);
  assert.equal(notificationAccountIdFromAccessToken(accessToken(USER)), null);
  assert.notEqual(notificationAccountIdFromAccessToken(token), accountIdFromAccessToken(token));
  const notices = [
    ['v2_bid_received', 'New offer', 'A rider sent an offer on your delivery.'],
    ['v2_counteroffer', 'Counteroffer', 'A rider sent a different offer on your delivery.'],
    ['v2_collecting', 'Rider collecting', 'Your rider is collecting your parcel.'],
    ['v2_collected', 'Parcel collected', 'Your parcel has been collected.'],
    ['v2_out_for_delivery', 'On the way', 'Your parcel is on its way.'],
    ['v2_delivered', 'Delivered', 'Your parcel has been delivered.'],
    ['v2_rider_cancelled', 'Rider cancelled', 'Your rider cancelled the delivery.'],
  ] as const;
  for (const [type, title, body] of notices) {
    const copy = pushCopy({ type, title, body, accountId: ACCOUNT, deliveryId: DELIVERY });
    assert.equal(copy.accountId, ACCOUNT);
    assert.equal(customerPushVisible(notificationAccountIdFromAccessToken(token), copy.accountId), true);
    assert.equal(customerPushVisible(accountIdFromAccessToken(token), copy.accountId), false);
    assert.equal(customerPushVisible(notificationAccountIdFromAccessToken(token), USER), false);
    assert.equal(deliveryPathFromPushData({ type, deliveryId: DELIVERY, accountId: ACCOUNT }), `/deliveries/${DELIVERY}`);
    assert.equal(backgroundNoticeAction({
      accountVisible: customerPushVisible(notificationAccountIdFromAccessToken(token), copy.accountId),
      displaysAutomatically: false,
      hasTitle: Boolean(title),
    }), 'show');
  }
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: notificationAccountIdFromAccessToken(token),
    token: 'device-1',
    binding: { accountId: USER, token: 'device-1' },
    pendingDetach: false,
  }), 'register');
  const cached = pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-1',
    binding: { accountId: ACCOUNT, token: 'device-1' },
    pendingDetach: false,
  });
  assert.equal(cached, 'keep');
  assert.equal(pushDeviceSyncNeeded(cached), true);
  assert.equal(pushDeviceSyncNeeded('wait'), false);
  assert.equal(pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId: ACCOUNT,
    token: 'device-1',
    binding: null,
    pendingDetach: true,
    notificationsEnabled: false,
  }), 'wait');
});

test('background notifications keep the message and leave the second logo unset', () => {
  const options = customerBackgroundNotificationOptions('A rider sent an offer on your delivery.', {
    deliveryId: DELIVERY,
  });
  assert.equal(options.body, 'A rider sent an offer on your delivery.');
  assert.deepEqual(options.data, { deliveryId: DELIVERY });
  assert.equal('icon' in options, false);
  assert.equal('image' in options, false);
  assert.equal('silent' in options, false);
  assert.equal('vibrate' in options, false);
  const production = customerBackgroundNotificationOptions('Delivered', { deliveryId: DELIVERY }, 'app.riders.co.zw');
  assert.equal('icon' in production, false);
  const development = customerBackgroundNotificationOptions('Delivered', { deliveryId: DELIVERY }, DEVELOPMENT_NOTIFICATION_HOST);
  assert.equal(development.icon, TRANSPARENT_NOTIFICATION_ICON);
  assert.equal(development.body, 'Delivered');
  assert.equal('image' in development, false);
  assert.equal('silent' in development, false);
  assert.equal('vibrate' in development, false);
  assertTransparentPng(new URL(`../../public${TRANSPARENT_NOTIFICATION_ICON}`, import.meta.url));
  assert.equal(backgroundNoticeAction({
    accountVisible: true,
    displaysAutomatically: false,
    hasTitle: true,
    suppressed: true,
  }), 'skip');
  assert.equal(backgroundNoticeAction({
    accountVisible: true,
    displaysAutomatically: true,
    hasTitle: true,
    suppressed: true,
  }), 'close');
});

test('notification preference is per account and an explicit off blocks registration and the booking prompt', () => {
  const storage = memoryStorage();
  const other = '33333333-3333-4333-8333-333333333333';
  assert.equal(pushNotificationsDisabled(storage, ACCOUNT), false);
  setPushNotificationsDisabled(storage, ACCOUNT, true);
  assert.equal(pushNotificationsDisabled(storage, ACCOUNT), true);
  assert.equal(pushNotificationsDisabled(storage, other), false);
  assert.deepEqual(mutedPushAccountIds(storage), [ACCOUNT]);
  assert.equal(storage.getItem(PUSH_PREFERENCE_KEY)?.includes(other), false);
  setPushNotificationsDisabled(storage, ACCOUNT, false);
  assert.equal(pushNotificationsDisabled(storage, ACCOUNT), false);
  assert.equal(bookingNotificationRequest({
    configured: true,
    permission: 'default',
    alreadyAsked: false,
    explicitlyDisabled: true,
  }), 'skip');
  assert.equal(requestBookingPushPermission({
    configured: true,
    permission: 'default',
    alreadyAsked: false,
    explicitlyDisabled: true,
    remember: () => assert.fail('a disabled preference must not ask'),
    request: () => Promise.reject(new Error('permission failed')),
  }), null);
});

test('turning notifications off or on reports failure without saving the opposite preference', async () => {
  let disabled = false;
  const removed: string[] = [];
  const added: string[] = [];
  const off = await applyNotificationToggle({
    target: 'off',
    permission: 'granted',
    token: 'device-1',
    stillCurrent: () => true,
    requestPermission: () => Promise.reject(new Error('permission failed')),
    unregister: async () => {
      throw new Error('offline');
    },
    register: async (token) => {
      added.push(token);
    },
    obtainToken: async () => 'device-live',
    persistDisabled: async (next) => {
      disabled = next;
    },
    clearBinding: () => undefined,
    rememberBinding: () => undefined,
  });
  assert.equal(off, 'failed');
  assert.equal(disabled, false);
  assert.deepEqual(removed, []);

  const on = await applyNotificationToggle({
    target: 'on',
    permission: 'granted',
    token: 'device-1',
    stillCurrent: () => true,
    requestPermission: () => {
      assert.fail('granted permission must not ask again');
      return Promise.resolve('granted');
    },
    unregister: async (token) => {
      removed.push(token);
    },
    register: async () => {
      throw new Error('offline');
    },
    obtainToken: async () => null,
    persistDisabled: async (next) => {
      disabled = next;
    },
    clearBinding: () => undefined,
    rememberBinding: () => undefined,
  });
  assert.equal(on, 'failed');
  assert.equal(disabled, false);
  assert.deepEqual(added, []);
});

test('a stale notification toggle does not save over a newer one', async () => {
  let current = true;
  let saved: boolean | null = null;
  const result = await applyNotificationToggle({
    target: 'off',
    permission: 'granted',
    token: 'device-1',
    stillCurrent: () => current,
    requestPermission: () => Promise.resolve('granted'),
    unregister: async () => {
      current = false;
    },
    register: async () => undefined,
    obtainToken: async () => null,
    persistDisabled: async (next) => {
      saved = next;
    },
    clearBinding: () => undefined,
    rememberBinding: () => undefined,
  });
  assert.equal(result, 'stale');
  assert.equal(saved, null);
});

test('turning notifications on asks only while permission is undecided', async () => {
  let asked = 0;
  let saved = true;
  const dismissed = await applyNotificationToggle({
    target: 'on',
    permission: 'default',
    token: null,
    stillCurrent: () => true,
    requestPermission: async () => {
      asked += 1;
      return 'default';
    },
    unregister: async () => undefined,
    register: async () => undefined,
    obtainToken: async () => 'device-1',
    persistDisabled: async (next) => {
      saved = next;
    },
    clearBinding: () => undefined,
    rememberBinding: () => undefined,
  });
  assert.equal(dismissed, 'off');
  assert.equal(asked, 1);
  assert.equal(saved, true);
  const blocked = await applyNotificationToggle({
    target: 'on',
    permission: 'denied',
    token: null,
    stillCurrent: () => true,
    requestPermission: () => Promise.reject(new Error('permission failed')),
    unregister: async () => undefined,
    register: async () => undefined,
    obtainToken: async () => null,
    persistDisabled: async () => undefined,
    clearBinding: () => undefined,
    rememberBinding: () => undefined,
  });
  assert.equal(blocked, 'blocked');
  assert.equal(asked, 1);
});

function assertTransparentPng(file: URL) {
  const bytes = readFileSync(file);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let offset = 8;
  let width = 0;
  let height = 0;
  const compressed: Buffer[] = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8);
      assert.equal(data[9], 6);
    }
    if (type === 'IDAT') compressed.push(data);
    if (type === 'IEND') break;
  }
  assert.ok(width > 0 && height > 0);
  const raw = inflateSync(Buffer.concat(compressed));
  assert.equal(raw.length, height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 4);
    assert.equal(raw[row], 0);
    for (let i = 1; i <= width * 4; i += 1) assert.equal(raw[row + i], 0);
  }
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

function accessToken(userId: string, customerAccountId?: string): string {
  const body = Buffer.from(JSON.stringify({
    sub: userId,
    ...(customerAccountId ? { cid: customerAccountId } : {}),
  })).toString('base64url');
  return `header.${body}.signature`;
}
