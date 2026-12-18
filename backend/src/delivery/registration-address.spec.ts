import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { RegistrationAddressController } from './registration-address.controller.js';
import { RegistrationPlaceLimiter } from './registration-address-limit.js';

describe('registration address search', () => {
  it('is available before an account exists and does not require a session', () => {
    expect(Reflect.getMetadata(PATH_METADATA, RegistrationAddressController)).toBe('auth/places');
    expect(Reflect.getMetadata(GUARDS_METADATA, RegistrationAddressController)).toBeUndefined();
  });

  it('fails closed before either Google request when the shared budget is unavailable', async () => {
    const limiter = new RegistrationPlaceLimiter({ $queryRaw: async () => { throw new Error('offline'); } } as never);
    const controller = new RegistrationAddressController({} as never, limiter);
    const request = { socket: { remoteAddress: '127.0.0.1' }, headers: {} } as never;
    await expect(controller.search(request, 'Harare', null, null, 'session')).rejects.toMatchObject({ status: 503 });
    await expect(controller.detail(request, 'place', 'session')).rejects.toMatchObject({ status: 503 });
  });
});
