import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { readGps, readGpsAccuracy, readLocationCapture } from './rider-location.js';
import { RiderLocationService } from './rider-location.service.js';
import { OUTSIDE_SERVICE_AREA } from '../delivery/service-area.js';

const RIDER = { userId: 'user-1', riderProfileId: 'profile-1' };
const NOW = new Date('2026-10-14T12:00:00.000Z');

describe('rider location updates', () => {
  it('accepts a 45-second capture and clamps up to five seconds of clock skew', () => {
    const capture = (offset: number) => readLocationCapture({ capturedAt: NOW.getTime() + offset }, NOW);
    expect(capture(-45_000)).toEqual(new Date(NOW.getTime() - 45_000));
    expect(capture(5_000)).toEqual(NOW);
    expect(() => capture(-45_001)).toThrow('current location');
    expect(() => capture(5_001)).toThrow('current location');
  });

  it('accepts the latitude and longitude limits', () => {
    expect(readGps({ latitude: -90, longitude: -180 })).toEqual({
      latitude: '-90.0000000',
      longitude: '-180.0000000',
    });
    expect(readGps({ latitude: '90', longitude: '180' })).toEqual({
      latitude: '90.0000000',
      longitude: '180.0000000',
    });
  });

  it('keeps a usable accuracy in metres and ignores an invalid one', () => {
    expect(readGpsAccuracy({ latitude: -17.8, longitude: 31, accuracyMetres: 12.5 })).toBe(12.5);
    expect(readGpsAccuracy({ latitude: -17.8, longitude: 31, accuracy: '8' })).toBe(8);
    expect(readGpsAccuracy({ latitude: -17.8, longitude: 31 })).toBeNull();
    expect(readGpsAccuracy({ latitude: -17.8, longitude: 31, accuracy: 0 })).toBeNull();
    expect(readGpsAccuracy({ latitude: -17.8, longitude: 31, accuracy: 5_000 })).toBeNull();
    expect(readGps({ latitude: -17.8, longitude: 31.05, accuracy: 'nope' })).toEqual({
      latitude: '-17.8000000',
      longitude: '31.0500000',
    });
  });

  it('rejects a coordinate outside the valid range', () => {
    expect(() => readGps({ latitude: 90.0000001, longitude: 0 })).toThrow(BadRequestException);
    expect(() => readGps({ latitude: 0, longitude: -180.0000001 })).toThrow(BadRequestException);
    expect(() => readGps({ latitude: null, longitude: 0 })).toThrow(BadRequestException);
    expect(() => readGps(null)).toThrow(BadRequestException);
  });

  it('stores the authenticated rider point with parameterized geography SQL', async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const service = new RiderLocationService({
      async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
        calls.push({ sql: strings.join(' '), values });
        return 1;
      },
    } as unknown as PrismaService);

    await expect(service.update(RIDER, { riderProfileId: 'other', latitude: 91, longitude: 0 }, NOW))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.update(RIDER, { latitude: -17.8, longitude: 31, accuracyMetres: -1 }, NOW))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(calls).toHaveLength(0);

    const response = await service.update(RIDER, { latitude: -17.8, longitude: 31.05 }, NOW);
    expect(response).toEqual({ updatedAt: NOW.toISOString(), confirmations: [] });
    expect(calls[0]?.sql).toContain('WHEN "rider_locations"."captured_at" IS NULL');
    expect(calls[0]?.sql).not.toContain('"captured_at" = NULL');
    const captured = new Date(NOW.getTime() - 20_000);
    const stamped = await service.update(RIDER, { latitude: -17.8, longitude: 31.05, capturedAt: captured.getTime() }, NOW);
    expect(stamped).toEqual({ updatedAt: NOW.toISOString(), confirmations: [] });
    expect(calls.at(-1)?.values).toContainEqual(captured);
    await expect(service.update(RIDER, { latitude: -17.8, longitude: 31, capturedAt: 'later' }, NOW))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.update(RIDER, { latitude: -17.8, longitude: 31, capturedAt: NOW.getTime() + 60_000 }, NOW))
      .rejects.toThrow('current location');
    await expect(service.update(RIDER, { latitude: -17.8, longitude: 31, capturedAt: NOW.getTime() - 45_001 }, NOW))
      .rejects.toThrow('current location');
    expect(readLocationCapture({ capturedAt: NOW.getTime() + 3_000 }, NOW)).toEqual(NOW);
    expect(readLocationCapture({ latitude: 1 }, NOW)).toBeNull();
    expect(calls[0]?.sql).toContain('ST_SetSRID');
    expect(calls[0]?.sql).toContain('ST_MakePoint');
    expect(calls[0]?.sql).toContain('::geography');
    expect(calls[0]?.sql).not.toContain('other');
    expect(calls[0]?.values[0]).toBe('profile-1');
    expect(calls[0]?.values[3]).toBeCloseTo(31.05);
    expect(calls[0]?.values[4]).toBeCloseTo(-17.8);
  });

  it('rejects a delayed capture that is older than the stored fix', async () => {
    let writes = 0;
    const service = new RiderLocationService({
      async $executeRaw() {
        writes += 1;
        return writes === 1 ? 1 : 0;
      },
    } as unknown as PrismaService);
    const earlier = new Date(NOW.getTime() - 20_000);
    await expect(service.update(RIDER, { latitude: -17.8, longitude: 31, capturedAt: NOW.getTime() }, NOW))
      .resolves.toEqual({ updatedAt: NOW.toISOString(), confirmations: [] });
    await expect(service.update(RIDER, { latitude: -17.81, longitude: 31.01, capturedAt: earlier.getTime() }, NOW))
      .rejects.toThrow('newer rider location');
    expect(writes).toBe(2);
  });

  it('stores a location while marketplace bidding is unavailable', async () => {
    const previous = process.env.V2_MARKETPLACE_ENABLED;
    process.env.V2_MARKETPLACE_ENABLED = 'false';
    const calls: unknown[] = [];
    const service = new RiderLocationService({
      async $executeRaw() {
        calls.push(true);
        return 1;
      },
    } as unknown as PrismaService);
    try {
      await expect(service.update(RIDER, { latitude: -17.8292, longitude: 31.0522 }, NOW))
        .resolves.toEqual({ updatedAt: NOW.toISOString(), confirmations: [] });
      expect(calls).toHaveLength(1);
    } finally {
      if (previous === undefined) {
        delete process.env.V2_MARKETPLACE_ENABLED;
      } else {
        process.env.V2_MARKETPLACE_ENABLED = previous;
      }
    }
  });

  it('stores a valid rider point outside Zimbabwe', async () => {
    const calls: unknown[] = [];
    const service = new RiderLocationService({
      async $executeRaw() {
        calls.push(true);
        return 1;
      },
    } as unknown as PrismaService);
    await expect(service.update(RIDER, { latitude: 52.3676, longitude: 4.9041 }, NOW))
      .resolves.toEqual({ updatedAt: NOW.toISOString(), confirmations: [] });
    expect(calls).toHaveLength(1);

    const previous = process.env.SERVICE_AREA;
    process.env.SERVICE_AREA = 'zimbabwe';
    try {
      await expect(service.update(RIDER, { latitude: 52.37, longitude: 4.9 }, NOW))
        .rejects.toThrow(OUTSIDE_SERVICE_AREA);
      expect(calls).toHaveLength(1);
    } finally {
      if (previous === undefined) delete process.env.SERVICE_AREA;
      else process.env.SERVICE_AREA = previous;
    }
  });
});
