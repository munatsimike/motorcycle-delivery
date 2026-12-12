import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SUCCESS_TOAST_DISMISS_MS,
  toastDuration,
  toastActionForPath,
  acceptToast,
  currentSuccessToast,
  deliveryCancelledToast,
  dismissSuccessToast,
  resetSuccessToastForTests,
  pushNoticeToast,
  riderConfirmedToast,
  showSuccessToast,
  toastDismissed,
} from './successToast.ts';

test('a success toast is accepted once and dismissed after three seconds', () => {
  resetSuccessToastForTests();
  const consumed = new Set<string>();
  assert.equal(acceptToast('  ', consumed), null);
  assert.equal(acceptToast('delivery-cancelled:1', consumed), 'delivery-cancelled:1');
  consumed.add('delivery-cancelled:1');
  assert.equal(acceptToast('delivery-cancelled:1', consumed), null);
  assert.equal(acceptToast('rider-confirmed:1', consumed), 'rider-confirmed:1');
  assert.equal(toastDismissed(1_000, 3_999), false);
  assert.equal(toastDismissed(1_000, 1_000 + SUCCESS_TOAST_DISMISS_MS), true);
});

test('cancellation and rider confirmation each show once and stay until dismissed', () => {
  resetSuccessToastForTests();
  assert.equal(showSuccessToast({ id: 'delivery-cancelled:1', message: '   ' }), false);
  assert.equal(currentSuccessToast(), null);
  assert.equal(showSuccessToast(deliveryCancelledToast('1')), true);
  assert.deepEqual(currentSuccessToast(), { id: 'delivery-cancelled:1', message: 'Delivery cancelled' });
  assert.equal(showSuccessToast(deliveryCancelledToast('1')), false);
  assert.equal(currentSuccessToast()?.message, 'Delivery cancelled');
  dismissSuccessToast('someone-else');
  assert.equal(currentSuccessToast()?.id, 'delivery-cancelled:1');
  dismissSuccessToast('delivery-cancelled:1');
  assert.equal(currentSuccessToast(), null);
  assert.equal(showSuccessToast(deliveryCancelledToast('1')), false);
  assert.equal(showSuccessToast(riderConfirmedToast('1')), true);
  assert.deepEqual(currentSuccessToast(), { id: 'rider-confirmed:1', message: 'Rider confirmed' });
});

test('a foreground push reuses the toast once, with its title, message, and delivery link', () => {
  resetSuccessToastForTests();
  const offer = pushNoticeToast({
    id: 'offer-1',
    title: 'New offer',
    message: 'A rider offered to collect your parcel.',
    href: '/deliveries/delivery-1',
  });
  assert.deepEqual(offer, {
    id: 'offer-1',
    kind: 'push',
    title: 'New offer',
    message: 'A rider offered to collect your parcel.',
    action: { label: 'Open delivery', href: '/deliveries/delivery-1' },
  });
  assert.equal(offer ? showSuccessToast(offer) : false, true);
  assert.equal(showSuccessToast(offer!), false);
  assert.equal(currentSuccessToast()?.title, 'New offer');
  assert.equal(currentSuccessToast()?.action?.href, '/deliveries/delivery-1');
  const status = pushNoticeToast({
    id: 'status-1',
    title: 'Parcel collected',
    message: '',
    href: null,
  });
  assert.deepEqual(status, { id: 'status-1', kind: 'push', message: 'Parcel collected' });
  assert.equal(pushNoticeToast({ id: 'empty', title: '  ', message: ' ', href: '/deliveries/1' }), null);
  assert.equal(pushNoticeToast({
    id: 'external',
    title: 'Update',
    message: 'On the way',
    href: 'https://example.test/deliveries/1',
  })?.action, undefined);
});

test('push notifications last eight seconds and hide redundant delivery links', () => {
  const notice = pushNoticeToast({ id: 'push', title: 'New offer', message: 'Offer received', href: '/deliveries/1' })!;
  assert.equal(toastDuration(notice), 8000);
  assert.equal(toastDuration(riderConfirmedToast('1')), 3000);
  assert.equal(toastActionForPath(notice, '/deliveries/1'), undefined);
  assert.equal(toastActionForPath(notice, '/deliveries/2')?.href, '/deliveries/1');
  assert.equal(toastActionForPath(notice, '/home')?.href, '/deliveries/1');
});
