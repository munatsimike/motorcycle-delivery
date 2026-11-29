import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkFailureAction } from './lazyRoute.ts';
import { recoveryFor, redactLogArgument, safeDiagnostic, SCREEN_RECOVERY_MESSAGE, type GuardedScreen } from './screenRecovery.ts';

const renderError = new Error('Cannot read properties of undefined');
const chunkError = new TypeError('Failed to fetch dynamically imported module: /assets/home.js');

test('a rendering failure on a signed-out screen offers a manual reset', () => {
  for (const screen of ['welcome', 'sign-in', 'create-account'] as const) {
    const plan = recoveryFor(renderError, screen);
    assert.equal(plan.action, 'reset');
    if (plan.action === 'reset') {
      assert.equal(plan.automatic, false);
      assert.equal(plan.reload, false);
      assert.equal(plan.message, SCREEN_RECOVERY_MESSAGE);
      assert.equal(plan.message.includes('Cannot read properties'), false);
    }
  }
});

test('a rendering failure on a signed-in screen offers the same manual reset', () => {
  const plan = recoveryFor(renderError, 'shell');
  assert.equal(plan.action, 'reset');
  assert.equal(plan.action === 'reset' && plan.reload, false);
});

test('a rendering failure in a lazy-loaded page resets instead of using chunk recovery', () => {
  const plan = recoveryFor(renderError, 'lazy');
  assert.equal(plan.action, 'reset');
  assert.equal(chunkFailureAction(0), 'retry');
});

test('a failed lazy chunk keeps its existing recovery', () => {
  assert.equal(recoveryFor(chunkError, 'lazy').action, 'chunk');
  assert.equal(chunkFailureAction(0), 'retry');
  assert.equal(chunkFailureAction(1), 'show-recovery');
});

test('recovery after a rendering failure waits for the customer and does not reload', () => {
  const plan = recoveryFor(renderError);
  assert.equal(plan.action, 'reset');
  if (plan.action !== 'reset') return;
  assert.equal(plan.automatic, false);
  assert.equal(plan.reload, false);
  assert.equal(plan.message, 'Something went wrong on this screen. Try again.');
});

test('recovery preserves the session and does not repeat a mutation', () => {
  const screens: GuardedScreen[] = ['welcome', 'sign-in', 'create-account', 'shell', 'lazy'];
  for (const screen of screens) {
    const plan = recoveryFor(renderError, screen);
    assert.equal(plan.action, 'reset');
    if (plan.action !== 'reset') continue;
    assert.equal(plan.clearSession, false);
    assert.equal(plan.repeatMutation, false);
  }
  assert.equal(recoveryFor(chunkError).action, 'chunk');
});

test('the app stays on its normal path when no rendering error occurs', () => {
  assert.deepEqual(recoveryFor(null, 'welcome'), { action: 'none' });
  assert.deepEqual(recoveryFor(undefined, 'shell'), { action: 'none' });
  assert.deepEqual(recoveryFor(null, 'lazy'), { action: 'none' });
});

test('unexpected errors stay diagnosable without secrets or a stack', () => {
  const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjdXN0b21lci0xIn0.signaturevalue';
  const error = new Error(`Failed for bearer ${token} password hunter2 ada@example.com +263771234567 address 12 Samora Machel`);
  error.stack = `Error: ${token}\n    at BookPage`;
  const diagnostic = safeDiagnostic(error);
  assert.equal(diagnostic, 'Error');
  assert.equal(diagnostic.includes(token), false);
  assert.equal(diagnostic.includes('hunter2'), false);
  assert.equal(diagnostic.includes('ada@example.com'), false);
  assert.equal(diagnostic.includes('263771234567'), false);
  assert.equal(diagnostic.includes('Samora'), false);
  assert.equal(diagnostic.includes('BookPage'), false);
  assert.equal(safeDiagnostic(new TypeError("Cannot read properties of undefined (reading 'map')")), "TypeError: Cannot read properties of undefined (reading 'map')");
  assert.equal(SCREEN_RECOVERY_MESSAGE.includes(token), false);
});

test('console arguments cannot carry a token, password, phone number, or address', () => {
  const leaked = new Error('password hunter2 phone +263771234567 address 12 Samora Machel Avenue');
  leaked.stack = 'Error: password hunter2\n    at HomePage';
  assert.equal(redactLogArgument(leaked), 'Error');
  assert.equal(redactLogArgument('bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjdXN0b21lci0xIn0.signaturevalue'), 'Error');
  assert.equal(redactLogArgument('at HomePage'), 'at HomePage');
});
