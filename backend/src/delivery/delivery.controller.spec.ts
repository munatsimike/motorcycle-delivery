import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '../generated/prisma/client.js';
import { DeliveryController } from './delivery.controller.js';

const CUSTOMER = { userId: 'user-1', role: UserRole.CUSTOMER, customerAccountId: 'account-1' };

describe('DeliveryController', () => {
  const seen: { accountId?: string; deliveryId?: string; idempotencyKey?: string } = {};
  const controller = new DeliveryController({
    async quote() {
      return { suggestedPrice: '2.00' };
    },
    async create(customer: { customerAccountId: string }, _body: unknown, idempotencyKey: string) {
      seen.accountId = customer.customerAccountId;
      seen.idempotencyKey = idempotencyKey;
      return { id: 'delivery-1', status: 'CREATED', customerAccountId: customer.customerAccountId };
    },
    async list(customer: { customerAccountId: string }, query: { customerId?: string }) {
      return { customerAccountId: customer.customerAccountId, requestedCustomerId: query.customerId ?? null };
    },
    async getById() {
      return { id: 'delivery-1', status: 'SEARCHING' };
    },
  } as never, {
    async search(customer: { customerAccountId: string }, deliveryId: string) {
      seen.deliveryId = deliveryId;
      if (customer.customerAccountId !== 'account-1') {
        throw new Error('search ignored the session account');
      }
      return { deliveryId, status: 'SEARCHING', searchGeneration: 1 };
    },
    async cancel() {
      return { status: 'CANCELLED' };
    },
    async adjustOffer() {
      return { customerOffer: '1.00' };
    },
  } as never, {} as never);

  it('requires an authenticated customer account', async () => {
    expect(() => controller.quote({}, {})).toThrow(ForbiddenException);
    await expect(controller.create({ headers: { 'idempotency-key': 'booking-1' } }, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(() => controller.list({}, {})).toThrow(ForbiddenException);
    expect(() => controller.getById({}, 'delivery-1')).toThrow(ForbiddenException);
    await expect(controller.estimatedRoute({}, 'delivery-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(() => controller.search({}, 'delivery-1')).toThrow(ForbiddenException);
    expect(() => controller.adjustOffer({}, 'delivery-1', {})).toThrow(ForbiddenException);
    expect(() => controller.cancel({}, 'delivery-1')).toThrow(ForbiddenException);
  });

  it('returns the created booking without starting a search', async () => {
    const created = { id: 'delivery-v2', status: 'CREATED', searchGeneration: 0 };
    let searched = false;
    const flagged = new DeliveryController({
      async create() {
        return created;
      },
    } as never, {
      async search() {
        searched = true;
        return { deliveryId: created.id, status: 'SEARCHING', searchGeneration: 1 };
      },
    } as never, {} as never);
    delete process.env.V2_MARKETPLACE_ENABLED;
    const booking = { customer: CUSTOMER, headers: { 'idempotency-key': ' booking-1 ' } };
    await expect(flagged.create(booking, {})).resolves.toEqual(created);
    process.env.V2_MARKETPLACE_ENABLED = 'true';
    await expect(flagged.create(booking, {})).resolves.toEqual(created);
    delete process.env.V2_MARKETPLACE_ENABLED;
    expect(searched).toBe(false);
    await expect(flagged.create({ customer: CUSTOMER }, {})).rejects.toBeInstanceOf(BadRequestException);

    const response = await controller.create({ customer: CUSTOMER, headers: { 'idempotency-key': ' booking-1 ' } }, { customerId: 'other-account' });
    expect(seen.accountId).toBe('account-1');
    expect(seen.idempotencyKey).toBe('booking-1');
    expect(seen.deliveryId).toBeUndefined();
    expect(response).toEqual({ id: 'delivery-1', status: 'CREATED', customerAccountId: 'account-1' });
  });

  it('draws the cached route from pickup and dropoff', async () => {
    const drawn: number[] = [];
    const mapped = new DeliveryController({
      async getById() {
        return {
          pickup: { latitude: '-17.1000000', longitude: '31.1000000' },
          dropoff: { latitude: '-17.2000000', longitude: '31.2000000' },
          riderLocation: { latitude: '-17.8010000', longitude: '31.1090000' },
        };
      },
    } as never, {} as never, {
      async deliveryMap(
        pickupLatitude: number,
        pickupLongitude: number,
        dropoffLatitude: number,
        dropoffLongitude: number,
      ) {
        drawn.push(pickupLatitude, pickupLongitude, dropoffLatitude, dropoffLongitude);
        return new Uint8Array([1, 2, 3]);
      },
    } as never);

    const file = await mapped.map({ customer: CUSTOMER }, 'delivery-1');
    expect(drawn).toEqual([-17.1, 31.1, -17.2, 31.2]);
    expect(JSON.stringify(drawn)).not.toContain('17.801');
    expect(file.options.type).toBe('image/png');
  });

  it('returns the customer route line without the internal path or manoeuvres', async () => {
    const line = [
      { latitude: -17.1, longitude: 31.1 },
      { latitude: -17.2, longitude: 31.2 },
    ];
    const corner = { latitude: -17.1, longitude: 31.2 };
    const path = [line[0]!, corner, line[1]!];
    const steps = [{ text: 'Turn left', type: 'left', streets: ['Jason Moyo Avenue'] }];
    const routed = new DeliveryController({
      async getById() {
        return {
          pickup: { latitude: '-17.1000000', longitude: '31.1000000' },
          dropoff: { latitude: '-17.2000000', longitude: '31.2000000' },
        };
      },
    } as never, {} as never, {
      async deliveryRoute() {
        return { line, path, steps, metres: 1800, seconds: 240 };
      },
    } as never);

    const response = await routed.route({ customer: CUSTOMER }, 'delivery-1');

    expect(response.metres).toBe(1800);
    expect(response.seconds).toBe(240);
    expect(response.line[0]).toEqual(line[0]);
    expect(response.line).toContainEqual(corner);
    expect(response.line[response.line.length - 1]).toEqual(line[1]);
    expect(response).not.toHaveProperty('path');
    expect(response).not.toHaveProperty('steps');
  });

  it('uses retained areas only for estimated geometry while keeping the legacy endpoint exact', async () => {
    const expires = Date.now() + 60_000;
    const area = (latitude: string, longitude: string, availableUntil = new Date(expires).toISOString()) => ({
      latitude: null, longitude: null, approximateArea: { latitude, longitude, availableUntil },
    });
    const exact = { latitude: '-17.1', longitude: '31.1' };
    const other = { latitude: '-17.2', longitude: '31.2' };
    let pickup: typeof exact | ReturnType<typeof area> = exact;
    let dropoff: typeof exact | ReturnType<typeof area> | { latitude: null; longitude: null } = area('-17.2', '31.2');
    const places = {
      deliveryRoute: vi.fn(async () => ({
        line: [{ latitude: -17.1, longitude: 31.1 }, { latitude: -17.2, longitude: 31.2 }],
        metres: 1800, seconds: 240,
      })),
    };
    const routed = new DeliveryController({ async getById() { return { pickup, dropoff }; } } as never, {} as never, places as never);
    const request = { customer: CUSTOMER };
    expect(await routed.route(request, 'delivery-1')).toEqual({ line: [] });
    expect(places.deliveryRoute).not.toHaveBeenCalled();
    const estimated = await routed.estimatedRoute(request, 'delivery-1');
    expect(estimated.line).toHaveLength(2);
    expect(Object.keys(estimated)).toEqual(['line']);
    expect(places.deliveryRoute).toHaveBeenLastCalledWith(-17.1, 31.1, -17.2, 31.2);

    pickup = area('-17.1', '31.1');
    expect((await routed.estimatedRoute(request, 'delivery-1')).line).toHaveLength(2);
    places.deliveryRoute.mockRejectedValueOnce(new ServiceUnavailableException());
    expect(await routed.estimatedRoute(request, 'delivery-1')).toEqual({ line: [] });
    places.deliveryRoute.mockClear();
    dropoff = area('-17.1', '31.1');
    expect(await routed.estimatedRoute(request, 'delivery-1')).toEqual({ line: [] });
    dropoff = { latitude: null, longitude: null };
    expect(await routed.estimatedRoute(request, 'delivery-1')).toEqual({ line: [] });
    dropoff = area('-17.2', '31.2', new Date(Date.now() - 1).toISOString());
    expect(await routed.estimatedRoute(request, 'delivery-1')).toEqual({ line: [] });
    pickup = exact;
    dropoff = other;
    expect(await routed.estimatedRoute(request, 'delivery-1')).toEqual({ line: [] });
    expect(places.deliveryRoute).not.toHaveBeenCalled();
  });

  it('discards an estimated route if the area expires while it is being fetched', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const routed = new DeliveryController({
        async getById() {
          return {
            pickup: { latitude: '-17.1', longitude: '31.1' },
            dropoff: { latitude: null, longitude: null, approximateArea: {
              latitude: '-17.2', longitude: '31.2', availableUntil: new Date(2000).toISOString(),
            } },
          };
        },
      } as never, {} as never, {
        async deliveryRoute() {
          now.mockReturnValue(2000);
          return { line: [{ latitude: -17.1, longitude: 31.1 }, { latitude: -17.2, longitude: 31.2 }] };
        },
      } as never);
      expect(await routed.estimatedRoute({ customer: CUSTOMER }, 'delivery-1')).toEqual({ line: [] });
    } finally {
      now.mockRestore();
    }
  });

  it('lists with the session account and ignores a customer id in the query', async () => {
    const response = await controller.list({
      customer: { userId: 'user-1', role: UserRole.CUSTOMER, customerAccountId: 'account-1' },
    }, { customerId: 'account-2' });
    expect(response).toEqual({ customerAccountId: 'account-1', requestedCustomerId: 'account-2' });
  });
});
