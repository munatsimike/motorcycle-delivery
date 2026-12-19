import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { registrationPreviewEnabled } from './preview.ts';
import {
  beginVisit,
  clearSession,
  readRegistrationProof,
  readSession,
  readVerifiedPhone,
  refreshSession,
  registrationRequest,
  rememberRegistrationProof,
  rememberSession,
  type RiderBrowserSession,
} from './session.ts';

const first: RiderBrowserSession = {
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  accessTokenExpiresAt: '2026-12-06T21:00:00.000Z',
  refreshTokenExpiresAt: '2027-01-05T21:00:00.000Z',
};

test('registration preview is excluded from a production build', () => {
  assert.equal(registrationPreviewEnabled(true), false);
  assert.equal(registrationPreviewEnabled(false), true);
});

test('the production site does not contain the simulated registration interface', () => {
  const dist = fileURLToPath(new URL('../../dist', import.meta.url));
  const page = readFileSync(join(dist, 'become-a-rider', 'index.html'), 'utf8');
  assert.match(page, /Online registration is not open yet/);
  assert.match(page, /src="\/menu\.js"/);
  assert.doesNotMatch(page, /<script type="module">/);
  assert.doesNotMatch(page, /Preview numbers/);
  assert.doesNotMatch(page, /0771 000 001/);
  assert.doesNotMatch(page, /registration-app/);
  const scripts = walk(dist).filter((file) => file.endsWith('.js'));
  const bundled = scripts.map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(bundled, /TAKEN 1/);
  assert.doesNotMatch(bundled, /0771000001/);
  assert.doesNotMatch(bundled, /motorcycle-delivery-production/);
});

test('a visit starts signed out and a reload requires verification again', () => {
  rememberSession(first);
  rememberRegistrationProof('registration-proof-value-123456');
  beginVisit();
  assert.equal(readSession(), null);
  assert.equal(readRegistrationProof(), null);
  assert.equal(readVerifiedPhone(), null);
});

test('one refresh is shared by concurrent callers and failure clears the session', async () => {
  clearSession();
  rememberSession(first);
  let calls = 0;
  let release: (session: RiderBrowserSession) => void = () => undefined;
  const pending = new Promise<RiderBrowserSession>((resolve) => {
    release = resolve;
  });
  const rotate = (token: string) => {
    calls += 1;
    assert.equal(token, 'refresh-1');
    return pending;
  };
  const firstCall = refreshSession(rotate);
  const secondCall = refreshSession(rotate);
  assert.equal(calls, 1);
  const next = { ...first, accessToken: 'access-2', refreshToken: 'refresh-2' };
  release(next);
  assert.deepEqual(await firstCall, next);
  assert.deepEqual(await secondCall, next);
  assert.equal(readSession()?.refreshToken, 'refresh-2');

  rememberSession(first);
  await assert.rejects(refreshSession(async () => {
    throw new Error('Authentication failed');
  }), /Authentication failed/);
  assert.equal(readSession(), null);
});

test('logout during refresh does not store the replacement token', async () => {
  clearSession();
  rememberSession(first);
  let release: (session: RiderBrowserSession) => void = () => undefined;
  const pending = new Promise<RiderBrowserSession>((resolve) => {
    release = resolve;
  });
  const call = refreshSession(() => pending);
  clearSession();
  release({ ...first, refreshToken: 'refresh-late' });
  await assert.rejects(call, /Sign in again/);
  assert.equal(readSession(), null);
});

test('live registration cannot send a request', async () => {
  await assert.rejects(registrationRequest(), /Live registration is not connected/);
});

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}
