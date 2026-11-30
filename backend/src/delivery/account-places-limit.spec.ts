import { ArgumentsHost, HttpStatus } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { UserRole } from '../generated/prisma/client.js';
import {
  ACCOUNT_MAP_PREVIEW_LIMIT,
  ACCOUNT_PLACE_LOOKUP_LIMIT,
  ACCOUNT_PLACE_WINDOW_MS,
  AccountPlacesLimiter,
  MAP_PREVIEW_LIMIT_MESSAGE,
  PLACE_LOOKUP_LIMIT_MESSAGE,
  PlacesRateLimitException,
} from './account-places-limit.js';
import { PlacesController } from './places.controller.js';
import { PlacesRateLimitFilter } from './places-rate-limit.filter.js';

const NOW = Date.parse('2026-11-30T20:00:00.000Z');
const CUSTOMER = { userId: 'user-1', role: UserRole.CUSTOMER, customerAccountId: 'account-1' };

describe('account places rate limit', () => {
  it('allows a normal booking burst and isolates accounts', () => {
    const limiter = new AccountPlacesLimiter();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      limiter.consumeLookup('customer:account-1', NOW + attempt);
    }
    limiter.consumeLookup('customer:account-2', NOW);
    limiter.consumeMap('customer:account-1', NOW);
  });

  it('rejects the next lookup after the account budget and leaves another account alone', () => {
    const limiter = new AccountPlacesLimiter();
    for (let attempt = 0; attempt < ACCOUNT_PLACE_LOOKUP_LIMIT; attempt += 1) {
      limiter.consumeLookup('customer:account-1', NOW);
    }
    expect(() => limiter.consumeLookup('customer:account-1', NOW)).toThrow(PlacesRateLimitException);
    expect(() => limiter.consumeLookup('customer:account-2', NOW)).not.toThrow();
  });

  it('does not call the place provider once the account is over the limit', async () => {
    const calls: string[] = [];
    const limiter = new AccountPlacesLimiter();
    const controller = new PlacesController({
      async search() {
        calls.push('search');
        return [];
      },
    } as never, limiter);
    const request = { customer: CUSTOMER };
    for (let attempt = 0; attempt < ACCOUNT_PLACE_LOOKUP_LIMIT; attempt += 1) {
      await controller.search(request, 'harare', undefined, undefined, 'session');
    }
    expect(() => controller.search(request, 'harare', undefined, undefined, 'session')).toThrow(PlacesRateLimitException);
    try {
      controller.search(request, 'harare', undefined, undefined, 'session');
    } catch (error) {
      expect(error).toMatchObject({
        message: PLACE_LOOKUP_LIMIT_MESSAGE,
        retryAfterSeconds: ACCOUNT_PLACE_WINDOW_MS / 1000,
      });
    }
    expect(calls).toHaveLength(ACCOUNT_PLACE_LOOKUP_LIMIT);
  });

  it('keeps map previews on a separate budget', () => {
    const limiter = new AccountPlacesLimiter();
    for (let attempt = 0; attempt < ACCOUNT_MAP_PREVIEW_LIMIT; attempt += 1) {
      limiter.consumeMap('customer:account-1', NOW);
    }
    expect(() => limiter.consumeMap('customer:account-1', NOW)).toThrow(MAP_PREVIEW_LIMIT_MESSAGE);
    expect(() => limiter.consumeLookup('customer:account-1', NOW)).not.toThrow();
  });

  it('allows the account again after the window and does not extend it for rejected calls', () => {
    const limiter = new AccountPlacesLimiter();
    limiter.consumeLookup('customer:account-1', NOW);
    for (let attempt = 1; attempt < ACCOUNT_PLACE_LOOKUP_LIMIT; attempt += 1) {
      limiter.consumeLookup('customer:account-1', NOW);
    }
    expect(() => limiter.consumeLookup('customer:account-1', NOW + 5_000)).toThrow(PlacesRateLimitException);
    expect(() => limiter.consumeLookup('customer:account-1', NOW + ACCOUNT_PLACE_WINDOW_MS)).not.toThrow();
  });

  it('returns retry information on HTTP 429', () => {
    const headers: Record<string, string> = {};
    let body: unknown;
    const response = {
      status: (code: number) => {
        expect(code).toBe(HttpStatus.TOO_MANY_REQUESTS);
        return {
          setHeader: (name: string, value: string) => {
            headers[name] = value;
            return { json: (value: unknown) => { body = value; } };
          },
        };
      },
    };
    new PlacesRateLimitFilter().catch(
      new PlacesRateLimitException(PLACE_LOOKUP_LIMIT_MESSAGE, 37),
      { switchToHttp: () => ({ getResponse: () => response }) } as ArgumentsHost,
    );
    expect(headers['Retry-After']).toBe('37');
    expect(body).toEqual({ statusCode: 429, message: PLACE_LOOKUP_LIMIT_MESSAGE });
  });
});
