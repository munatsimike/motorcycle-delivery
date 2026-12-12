import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INSTALL_DISMISS_MS,
  installMenuAvailable,
  installSurface,
  installToastVisible,
  listenForInstallPrompt,
  markAppInstalled,
  nextInstallDismissal,
  readInstallDismissedUntil,
  requestAppInstall,
  resetInstallPromptForTests,
  retainInstallPrompt,
  writeInstallDismissal,
  installPromptSnapshot,
} from './installPrompt.ts';

const now = 1_700_000_000_000;

test('installation is offered on Welcome and Home only', () => {
  assert.equal(installSurface('/', ''), 'welcome');
  assert.equal(installSurface('/home', ''), 'home');
  assert.equal(installSurface('/sign-in', '?step=code'), 'blocked');
  assert.equal(installSurface('/create-account', '?step=code'), 'blocked');
  assert.equal(installSurface('/create-account', '?step=details'), 'other');
  assert.equal(installSurface('/book', ''), 'blocked');
  assert.equal(installSurface('/deliveries/delivery-1', ''), 'blocked');
  assert.equal(installSurface('/deliveries', ''), 'other');
  assert.equal(installSurface('/more', ''), 'other');
  const open = {
    available: true,
    standalone: false,
    surface: 'welcome' as const,
    now,
    dismissedUntil: 0,
    blockedByOverlay: false,
  };
  assert.equal(installToastVisible(open), true);
  assert.equal(installToastVisible({ ...open, surface: 'home' }), true);
  assert.equal(installToastVisible({ ...open, surface: 'blocked' }), false);
  assert.equal(installToastVisible({ ...open, surface: 'other' }), false);
  assert.equal(installToastVisible({ ...open, standalone: true }), false);
  assert.equal(installToastVisible({ ...open, available: false }), false);
  assert.equal(installToastVisible({ ...open, blockedByOverlay: true }), false);
  assert.equal(installToastVisible({ ...open, dismissedUntil: now + 1 }), false);
  assert.equal(installToastVisible({ ...open, dismissedUntil: now }), true);
});

test('dismissal lasts seven days and the More action stays available', () => {
  assert.equal(nextInstallDismissal(now) - now, INSTALL_DISMISS_MS);
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  };
  const until = writeInstallDismissal(storage, now);
  assert.equal(readInstallDismissedUntil(storage), until);
  assert.equal(installMenuAvailable(true, false), true);
  assert.equal(installMenuAvailable(true, true), false);
  assert.equal(installMenuAvailable(false, false), false);
  assert.equal(readInstallDismissedUntil({ getItem: () => { throw new Error('blocked'); } }), 0);
});

test('the browser prompt is kept until Install is used', async () => {
  resetInstallPromptForTests();
  const target = new EventTarget();
  const stop = listenForInstallPrompt(target);
  let prompted = 0;
  let outcome: 'accepted' | 'dismissed' = 'dismissed';
  const event = new Event('beforeinstallprompt', { cancelable: true });
  Object.assign(event, {
    prompt: async () => { prompted += 1; },
    userChoice: Promise.resolve({ outcome }),
  });
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(installPromptSnapshot().available, true);
  target.dispatchEvent(new Event('beforeinstallprompt'));
  assert.equal(installPromptSnapshot().available, true);
  outcome = 'accepted';
  Object.assign(event, { userChoice: Promise.resolve({ outcome: 'accepted' }) });
  retainInstallPrompt(event);
  assert.equal(await requestAppInstall(), 'accepted');
  assert.equal(prompted, 1);
  assert.equal(installPromptSnapshot().available, false);
  assert.equal(installPromptSnapshot().installed, true);
  assert.equal(await requestAppInstall(), 'unavailable');
  markAppInstalled();
  assert.equal(installPromptSnapshot().installed, true);
  stop();
  resetInstallPromptForTests();
});
