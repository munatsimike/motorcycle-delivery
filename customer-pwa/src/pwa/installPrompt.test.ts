import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INSTALL_DISMISS_MS,
  IOS_INSTALL_DISMISS,
  IOS_INSTALL_STEPS,
  IOS_INSTALL_TITLE,
  completeIosInstallGuide,
  installMenuAvailable,
  installSelection,
  installSurface,
  installToastVisible,
  isIosInstallDevice,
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
    iosDevice: false,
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
  assert.equal(installMenuAvailable(true, true, true), false);
  assert.equal(readInstallDismissedUntil({ getItem: () => { throw new Error('blocked'); } }), 0);
});

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36';

test('an iPhone browser shows install steps without a browser prompt or toast', () => {
  assert.equal(isIosInstallDevice(IPHONE), true);
  assert.equal(isIosInstallDevice(IPHONE_CHROME), true);
  assert.equal(isIosInstallDevice(IPAD), false);
  assert.equal(isIosInstallDevice(ANDROID), false);
  assert.equal(installMenuAvailable(false, false, true), true);
  assert.equal(installMenuAvailable(false, true, true), false);
  assert.equal(installMenuAvailable(true, false, false), true);
  assert.equal(installSelection(true), 'guide');
  assert.equal(installSelection(false), 'prompt');
  assert.equal(IOS_INSTALL_TITLE, 'Install Riders');
  assert.deepEqual(IOS_INSTALL_STEPS, ['Tap Share.', 'Select Add to Home Screen.', 'Tap Add.']);
  assert.equal(IOS_INSTALL_DISMISS, 'Got it');
  const welcome = {
    available: true,
    standalone: false,
    iosDevice: true,
    surface: 'welcome' as const,
    now,
    dismissedUntil: 0,
    blockedByOverlay: false,
  };
  assert.equal(installToastVisible(welcome), false);
  assert.equal(installToastVisible({ ...welcome, surface: 'home' }), false);
  resetInstallPromptForTests();
  assert.deepEqual(completeIosInstallGuide(), { installed: false });
  assert.equal(installPromptSnapshot().installed, false);
  assert.equal(installPromptSnapshot().available, false);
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
