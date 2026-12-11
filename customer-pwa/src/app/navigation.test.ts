import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authSlideDirection,
  isAuthPagePath,
  isProtectedPath,
  restoredSessionTree,
  shouldPrefetchHome,
  showsTabBar,
  visibleTree,
  visibleTreeDuringLogout,
  signedInDestination,
  signedOutDestination,
} from './navigation.ts';

test('signed-out customers cannot open protected pages', () => {
  for (const path of ['/home', '/deliveries', '/deliveries/parcel-1', '/profile', '/more', '/help-support', '/book', '/addresses', '/addresses/new']) {
    assert.equal(isProtectedPath(path), true);
    assert.equal(signedOutDestination(path), '/sign-in');
    assert.equal(showsTabBar(path) && signedOutDestination(path) === null, false);
  }
  assert.equal(signedOutDestination('/'), null);
  assert.equal(signedOutDestination('/sign-in'), null);
  assert.equal(signedOutDestination('/create-account'), null);
});

test('an unauthenticated booking visit returns to Send a Parcel after sign-in', () => {
  assert.equal(isProtectedPath('/book'), true);
  assert.equal(signedOutDestination('/book'), '/sign-in');
  assert.equal(showsTabBar('/profile'), false);
  assert.equal(showsTabBar('/book'), false);
  assert.equal(signedInDestination('/book'), null);
});

test('a signed-in customer opening the welcome address reaches Home', () => {
  assert.equal(signedInDestination('/'), '/home');
  assert.equal(signedInDestination('/sign-in'), '/home');
  assert.equal(signedInDestination('/create-account'), '/home');
  assert.equal(signedInDestination('/home'), null);
});

test('bottom navigation is only on the three main tabs', () => {
  assert.equal(showsTabBar('/home'), true);
  assert.equal(showsTabBar('/deliveries'), true);
  assert.equal(showsTabBar('/more'), true);
  assert.equal(showsTabBar('/profile'), false);
  assert.equal(showsTabBar('/book'), false);
  assert.equal(showsTabBar('/addresses'), false);
  assert.equal(showsTabBar('/help-support'), false);
  assert.equal(showsTabBar('/deliveries/parcel-1'), false);
  assert.equal(showsTabBar('/'), false);
  assert.equal(showsTabBar('/sign-in'), false);
});

test('a stored session prefetches Home only when Home is the screen being opened', () => {
  assert.equal(shouldPrefetchHome('/', true), true);
  assert.equal(shouldPrefetchHome('/sign-in', true), true);
  assert.equal(shouldPrefetchHome('/create-account', true), true);
  assert.equal(shouldPrefetchHome('/home', true), true);
  assert.equal(shouldPrefetchHome('/home?ready=1', true), true);
  assert.equal(shouldPrefetchHome('/book', true), false);
  assert.equal(shouldPrefetchHome('/deliveries/parcel-1', true), false);
  assert.equal(shouldPrefetchHome('/', false), false);
  assert.equal(shouldPrefetchHome('/home', false), false);
});

test('session restoration stays on the session check instead of a protected screen', () => {
  assert.equal(isAuthPagePath('/sign-in?step=code'), true);
  assert.equal(isAuthPagePath('/create-account'), true);
  assert.equal(isAuthPagePath('/'), true);
  assert.equal(isAuthPagePath('/home'), false);
  assert.equal(isAuthPagePath('/book'), false);
  assert.equal(restoredSessionTree('signed-out'), 'signed-out');
  assert.equal(restoredSessionTree('use'), 'signed-in');
  assert.equal(restoredSessionTree('refresh'), 'session-check');
  assert.equal(visibleTree('loading'), 'session-check');
  assert.notEqual(visibleTree('loading'), 'signed-in');
  assert.equal(visibleTree('signed-out'), 'signed-out');
  assert.equal(visibleTree('signed-in'), 'signed-in');
});

test('authentication moves slide forward and back', () => {
  assert.equal(authSlideDirection('/', '/sign-in'), 'forward');
  assert.equal(authSlideDirection('/', '/create-account'), 'forward');
  assert.equal(authSlideDirection('/sign-in', '/create-account'), 'forward');
  assert.equal(authSlideDirection('/create-account', '/sign-in'), 'back');
  assert.equal(authSlideDirection('/sign-in', '/'), 'back');
  assert.equal(authSlideDirection('/create-account', '/'), 'back');
  assert.equal(authSlideDirection('/sign-in', '/sign-in?step=code'), 'forward');
  assert.equal(authSlideDirection('/create-account', '/create-account?step=code'), 'forward');
  assert.equal(authSlideDirection('/sign-in?step=code', '/sign-in'), 'back');
  assert.equal(authSlideDirection('/create-account?step=code', '/create-account?step=details'), 'forward');
  assert.equal(authSlideDirection('/create-account?step=details', '/create-account'), 'back');
  assert.equal(authSlideDirection('/sign-in?step=code', '/home'), 'forward');
  assert.equal(authSlideDirection('/create-account?step=details', '/home'), 'forward');
  assert.equal(authSlideDirection('/more', '/'), 'back');
  assert.equal(authSlideDirection('/home', '/deliveries'), null);
  assert.equal(authSlideDirection('/sign-in', '/sign-in'), null);
});

test('logout keeps the authenticated screen until the welcome transition', () => {
  assert.equal(visibleTreeDuringLogout('signed-out', true), 'signed-in');
  assert.equal(visibleTreeDuringLogout('signed-in', true), 'signed-in');
  assert.equal(visibleTreeDuringLogout('signed-out', false), 'signed-out');
  assert.equal(visibleTreeDuringLogout('loading', false), 'session-check');
});
