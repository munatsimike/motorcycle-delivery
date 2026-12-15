import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkFailureAction } from '../app/lazyRoute.ts';
import {
  activationFailed,
  bannerRefresh,
  bookingReloadOutcome,
  chunkRecoveryOffer,
  controlArrived,
  controlledUpdateAction,
  initialUpdateSession,
  otherTabControl,
  serviceWorkerActivationReload,
  pressRecovery,
  updateRecoveryKeeps,
} from './updateRecovery.ts';

test('a service worker reloads only when it replaces a worker that was already in control', () => {
  assert.equal(serviceWorkerActivationReload({ hadController: false, alreadyReloaded: false }), false);
  assert.equal(serviceWorkerActivationReload({ hadController: true, alreadyReloaded: false }), true);
  assert.equal(serviceWorkerActivationReload({ hadController: true, alreadyReloaded: true }), false);
});

test('a failed lazy chunk with an available update offers one explicit activation', () => {
  assert.equal(chunkFailureAction(0), 'retry');
  assert.equal(chunkFailureAction(1), 'show-recovery');
  const session = initialUpdateSession({ updateAvailable: true, online: true });
  assert.equal(chunkRecoveryOffer(true), 'update');
  const first = pressRecovery(session);
  assert.equal(first.effect, 'activate');
  assert.equal(first.session.listener, true);
  const second = pressRecovery(first.session);
  assert.equal(second.effect, 'none');
  assert.equal(second.session.listener, true);
  const controlled = controlArrived(first.session);
  assert.equal(controlled.effect, 'reload');
  assert.equal(controlArrived(controlled.session).effect, 'none');
});

test('a failed lazy chunk without an update keeps the manual reload', () => {
  const online = pressRecovery(initialUpdateSession({ updateAvailable: false, online: true }));
  assert.equal(chunkRecoveryOffer(false), 'reload');
  assert.equal(online.effect, 'reload');
  assert.equal(pressRecovery(online.session).effect, 'none');
  const offline = pressRecovery(initialUpdateSession({ updateAvailable: false, online: false }));
  assert.equal(offline.effect, 'reload');
});

test('a failed update activation does not reload or start another attempt', () => {
  const started = pressRecovery(initialUpdateSession({ updateAvailable: true, online: false }));
  assert.equal(started.effect, 'activate');
  const failed = activationFailed(started.session);
  assert.equal(failed.failed, true);
  assert.equal(failed.reloaded, false);
  assert.equal(failed.listener, false);
  assert.equal(pressRecovery(failed).effect, 'none');
  assert.equal(controlArrived(failed).effect, 'none');
});

test('repeated recovery presses and several tabs reload once each', () => {
  const first = pressRecovery(initialUpdateSession({ updateAvailable: true, online: true }));
  const repeated = pressRecovery(pressRecovery(first.session).session);
  assert.equal(repeated.effect, 'none');
  const tabs = [first.session, pressRecovery(initialUpdateSession({ updateAvailable: true, online: true })).session];
  const reloads = tabs.map((session) => controlArrived(session));
  assert.deepEqual(reloads.map((result) => result.effect), ['reload', 'reload']);
  assert.deepEqual(reloads.map((result) => controlArrived(result.session).effect), ['none', 'none']);
  assert.equal(otherTabControl({ observedUpdate: true, reloaded: false }), 'reload');
  assert.equal(otherTabControl({ observedUpdate: true, reloaded: true }), 'none');
  assert.equal(otherTabControl({ observedUpdate: false, reloaded: false }), 'none');
});

test('offline update recovery activates a waiting worker and does not reload before it controls the page', () => {
  const session = initialUpdateSession({ updateAvailable: true, online: false });
  const pressed = pressRecovery(session);
  assert.equal(pressed.effect, 'activate');
  assert.equal(pressed.session.reloaded, false);
  assert.equal(controlArrived(pressed.session).effect, 'reload');
});

test('recovery preserves the session and booking and does not repeat a mutation', () => {
  assert.equal(updateRecoveryKeeps.session, true);
  assert.equal(updateRecoveryKeeps.bookingAttempt, true);
  assert.equal(updateRecoveryKeeps.idempotencyKey, true);
  assert.equal(updateRecoveryKeeps.privateCacheIsolation, true);
  assert.equal(updateRecoveryKeeps.delivery, true);
  assert.equal(updateRecoveryKeeps.repeatBooking, false);
  assert.equal(updateRecoveryKeeps.repeatCancellation, false);
  assert.equal(updateRecoveryKeeps.repeatAcceptance, false);
  assert.equal(updateRecoveryKeeps.automaticUpdate, false);
  assert.equal(bookingReloadOutcome({ keyStoredBeforeSend: true, responseReceived: false }), 'replay-same-key');
  assert.equal(bookingReloadOutcome({ keyStoredBeforeSend: true, responseReceived: true }), 'held-result');
  assert.equal(bookingReloadOutcome({ keyStoredBeforeSend: false, responseReceived: false }), 'not-sent');
});

test('an explicit update waits until a critical mutation has settled', () => {
  const session = initialUpdateSession({ updateAvailable: true, online: true });
  const held = pressRecovery(session, true);
  assert.equal(held.effect, 'none');
  assert.equal(held.session.activating, false);
  assert.equal(held.session.reloaded, false);
  const reloadHeld = pressRecovery(initialUpdateSession({ updateAvailable: false, online: true }), true);
  assert.equal(reloadHeld.effect, 'none');
  assert.deepEqual(bannerRefresh({ busy: false, updateAvailable: true, mutationActive: true }), { busy: false, effect: 'none' });
  const after = pressRecovery(session, false);
  assert.equal(after.effect, 'activate');
  assert.equal(after.session.reloaded, false);
  assert.deepEqual(bannerRefresh({ busy: false, updateAvailable: true, mutationActive: false }), { busy: true, effect: 'activate' });
});

test('the normal update notice activates once while the customer asks', () => {
  const first = bannerRefresh({ busy: false, updateAvailable: true });
  assert.deepEqual(first, { busy: true, effect: 'activate' });
  assert.deepEqual(bannerRefresh({ busy: true, updateAvailable: true }), { busy: true, effect: 'none' });
  assert.deepEqual(bannerRefresh({ busy: false, updateAvailable: false }), { busy: false, effect: 'none' });
});

test('another tab taking control during a booking leaves a manual refresh instead of reloading', () => {
  assert.equal(controlledUpdateAction(false, true), 'prompt');
  assert.equal(controlledUpdateAction(false, false), 'reload');
  assert.equal(controlledUpdateAction(true, true), 'none');
  assert.equal(controlledUpdateAction(true, false), 'none');
});
