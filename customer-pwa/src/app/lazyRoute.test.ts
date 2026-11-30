import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkFailureAction, isChunkLoadError, loaderForPath } from './lazyRoute.ts';

test('only a failed lazy chunk offers recovery', () => {
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/home.js')), true);
  assert.equal(isChunkLoadError(new TypeError('error loading dynamically imported module')), true);
  assert.equal(isChunkLoadError(new TypeError('Importing a module script failed.')), true);
  const named = new Error('missing');
  named.name = 'ChunkLoadError';
  assert.equal(isChunkLoadError(named), true);
  assert.equal(isChunkLoadError(new Error('Delivery details are unavailable.')), false);
  assert.equal(isChunkLoadError('offline'), false);
});

test('signed-in links select the lazy screen they open', () => {
  assert.equal(loaderForPath('/home')?.name, 'loadHomePage');
  assert.equal(loaderForPath('/book')?.name, 'loadBookPage');
  assert.equal(loaderForPath('/deliveries')?.name, 'loadDeliveriesPage');
  assert.equal(loaderForPath('/deliveries/parcel-1')?.name, 'loadDeliveryDetailsPage');
  assert.equal(loaderForPath('/addresses')?.name, 'loadAddressesPage');
  assert.equal(loaderForPath('/addresses/new')?.name, 'loadAddressEditorPage');
  assert.equal(loaderForPath('/addresses/saved-1')?.name, 'loadAddressEditorPage');
  assert.equal(loaderForPath('/more')?.name, 'loadProfilePage');
  assert.equal(loaderForPath('/help-support')?.name, 'loadHelpSupportPage');
  assert.equal(loaderForPath('/profile')?.name, 'loadProfilePage');
  assert.equal(loaderForPath('/'), null);
  assert.equal(loaderForPath('/sign-in'), null);
  assert.equal(loaderForPath('/create-account'), null);
});

test('a failed lazy chunk retries once and then waits for the customer', () => {
  assert.equal(chunkFailureAction(0), 'retry');
  assert.equal(chunkFailureAction(1), 'show-recovery');
  assert.equal(chunkFailureAction(2), 'show-recovery');
});
