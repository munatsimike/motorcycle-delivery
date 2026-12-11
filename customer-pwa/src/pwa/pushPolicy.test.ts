import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountIdFromAccessToken,
  backgroundDisplaysAutomatically,
  backgroundNoticeAction,
  customerPushVisible,
  deliveryPathFromPushData,
  foregroundNoticeKey,
  notificationAccountIdFromAccessToken,
  bookingNotificationRequest,
  bookingPushAlreadyAsked,
  notificationPermission,
  notificationSettingsAction,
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
});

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
