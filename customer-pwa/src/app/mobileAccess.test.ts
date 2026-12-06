import assert from 'node:assert/strict';
import test from 'node:test';
import {
  customerAppVisibility,
  isCustomerMobileAllowed,
  type MobileAccessSignals,
} from './mobileAccess.ts';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function phone(overrides: Partial<MobileAccessSignals> = {}): MobileAccessSignals {
  const viewportWidth = overrides.viewportWidth ?? 390;
  const viewportHeight = overrides.viewportHeight ?? 844;
  return {
    viewportWidth,
    viewportHeight,
    screenWidth: overrides.screenWidth ?? viewportWidth,
    screenHeight: overrides.screenHeight ?? viewportHeight,
    coarsePointer: overrides.coarsePointer ?? true,
    hoverNone: overrides.hoverNone ?? true,
    userAgent: overrides.userAgent ?? IPHONE,
    standalone: overrides.standalone ?? false,
  };
}

test('phones and installed phone apps are allowed, including landscape', () => {
  assert.equal(isCustomerMobileAllowed(phone()), true);
  assert.equal(isCustomerMobileAllowed(phone({ viewportWidth: 844, viewportHeight: 390 })), true);
  assert.equal(isCustomerMobileAllowed(phone({ viewportWidth: 956, viewportHeight: 440 })), true);
  assert.equal(isCustomerMobileAllowed(phone({
    userAgent: ANDROID,
    viewportWidth: 412,
    viewportHeight: 915,
  })), true);
  assert.equal(isCustomerMobileAllowed(phone({
    userAgent: ANDROID,
    viewportWidth: 915,
    viewportHeight: 412,
  })), true);
  assert.equal(isCustomerMobileAllowed(phone({
    userAgent: ANDROID,
    viewportWidth: 480,
    viewportHeight: 960,
  })), true);
  assert.equal(isCustomerMobileAllowed(phone({ standalone: true })), true);
  assert.equal(isCustomerMobileAllowed(phone({ userAgent: ANDROID, standalone: true })), true);
  assert.equal(isCustomerMobileAllowed(phone({
    coarsePointer: false,
    hoverNone: false,
  })), true);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 900,
    viewportHeight: 1600,
    screenWidth: 390,
    screenHeight: 844,
  })), true);
  assert.equal(isCustomerMobileAllowed(phone({
    userAgent: ANDROID,
    standalone: true,
    coarsePointer: false,
    hoverNone: false,
    viewportWidth: 800,
    viewportHeight: 360,
    screenWidth: 360,
    screenHeight: 800,
  })), true);
});

test('desktops, laptops, and large tablets are blocked even when the window is narrow', () => {
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 1440,
    viewportHeight: 900,
    coarsePointer: false,
    hoverNone: false,
    userAgent: WINDOWS,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 1280,
    viewportHeight: 800,
    coarsePointer: false,
    hoverNone: false,
    userAgent: MAC,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 390,
    viewportHeight: 800,
    screenWidth: 1920,
    screenHeight: 1080,
    coarsePointer: false,
    hoverNone: false,
    userAgent: WINDOWS,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 400,
    viewportHeight: 700,
    screenWidth: 820,
    screenHeight: 1180,
    userAgent: IPAD,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 1366,
    viewportHeight: 768,
    coarsePointer: true,
    hoverNone: false,
    userAgent: WINDOWS,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 768,
    viewportHeight: 1024,
    userAgent: IPAD,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 1024,
    viewportHeight: 768,
    userAgent: IPAD,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 820,
    viewportHeight: 1180,
    userAgent: IPAD,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 800,
    viewportHeight: 1280,
    userAgent: ANDROID_TABLET,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 1280,
    viewportHeight: 800,
    coarsePointer: false,
    hoverNone: false,
    userAgent: WINDOWS,
    standalone: true,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 480,
    viewportHeight: 768,
    userAgent: IPAD,
  })), false);
  assert.equal(isCustomerMobileAllowed(phone({
    viewportWidth: 507,
    viewportHeight: 768,
    userAgent: IPAD,
  })), false);
});

test('a desktop resize keeps an open booking mounted and a desktop arrival does not mount it', () => {
  assert.deepEqual(customerAppVisibility(false, false), { showApp: false, showRestriction: true });
  assert.deepEqual(customerAppVisibility(true, false), { showApp: true, showRestriction: false });
  assert.deepEqual(customerAppVisibility(false, true), { showApp: true, showRestriction: true });
  assert.deepEqual(customerAppVisibility(true, true), { showApp: true, showRestriction: false });
});
