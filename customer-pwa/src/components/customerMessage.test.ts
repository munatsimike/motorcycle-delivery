import assert from 'node:assert/strict';
import test from 'node:test';
import { customerFacingMessage } from './customerMessage.ts';

test('customer messages hide technical booking and provider errors', () => {
  assert.equal(customerFacingMessage('Verification code is invalid'), 'Incorrect verification code.');
  assert.equal(customerFacingMessage('Authentication failed.'), 'Could not sign in. Try again.');
  assert.equal(customerFacingMessage('Invalid response from server (500).'), 'Something went wrong. Try again.');
  assert.equal(customerFacingMessage('Request failed (503).'), 'Something went wrong. Try again.');
  assert.equal(customerFacingMessage('The published tariff cannot be quoted'), 'Could not get a price. Try again.');
  assert.equal(customerFacingMessage('This idempotency key was already used'), 'Check Deliveries before trying again.');
  assert.equal(customerFacingMessage('Enter an idempotency key'), 'Could not complete that. Try again.');
  assert.equal(customerFacingMessage('ROUTE_COOLDOWN_UNTIL 2026-12-06T18:00:00.000Z'), 'Request expired. Try again shortly.');
  assert.equal(customerFacingMessage('This booking attempt was abandoned'), 'This booking was not sent. Confirm again.');
  assert.equal(
    customerFacingMessage('WhatsApp could not deliver the verification code to this number.'),
    'Could not send the code to this number.',
  );
  assert.equal(customerFacingMessage('The request timed out. Check your connection and try again.'), 'The request timed out. Check your connection.');
  assert.equal(customerFacingMessage('Network request failed. Check your connection and try again.'), 'No connection. Try again.');
  assert.equal(customerFacingMessage('WhatsApp verification is unavailable'), 'Could not send the code. Try again.');
  assert.equal(customerFacingMessage('landmark must be a string'), 'Something went wrong. Try again.');
  assert.equal(
    customerFacingMessage('A verification code is still valid for this phone number. Wait for it to expire before requesting another code.'),
    'A code is still active. Wait before requesting another.',
  );
  assert.equal(customerFacingMessage('Choose a parcel size'), 'Select a parcel type.');
  assert.equal(customerFacingMessage('Enter the parcel description'), 'Select a parcel type.');
  assert.equal(customerFacingMessage('Payment is made directly to the rider.'), 'Payment is made directly to the rider.');
  assert.equal(customerFacingMessage("We couldn't locate this address. Try a nearby street, business or landmark."), 'Address not found. Check and try again.');
  assert.equal(customerFacingMessage('Enter a valid location'), 'Address not found. Check and try again.');
});

test('minimum-trip validation retains the configured distance while technical errors stay hidden', () => {
  assert.equal(customerFacingMessage('Pickup and drop-off must be at least 1 km apart.'), 'Pickup and drop-off must be at least 1 km apart.');
  assert.equal(customerFacingMessage('Pickup and drop-off must be at least 1.5 km apart.'), 'Pickup and drop-off must be at least 1.5 km apart.');
  assert.equal(customerFacingMessage('Pickup and drop-off must be at least 1 km apart. Prisma stack trace'), 'Something went wrong. Try again.');
});
