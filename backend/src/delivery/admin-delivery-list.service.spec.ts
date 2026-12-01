import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AdminDeliveryListService } from './admin-delivery-list.service.js';

const DELIVERY_ID = '018f1a00-0000-7000-8000-000000000001';

describe('AdminDeliveryListService detail', () => {
  it('rejects an invalid id before querying', async () => {
    let queried = false;
    const service = new AdminDeliveryListService({
      delivery: { async findUnique() { queried = true; return null; } },
    } as never);
    await expect(service.getById('delivery-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(queried).toBe(false);
  });

  it('returns not found when the delivery is absent', async () => {
    const service = new AdminDeliveryListService({
      delivery: { async findUnique() { return null; } },
    } as never);
    await expect(service.getById(DELIVERY_ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('resolves assigned motorcycles in one lookup and checks ownership', async () => {
    const createdAt = new Date('2026-10-24T09:00:00.000Z');
    const assignment = {
      id: 'assignment-1', riderProfileId: 'rider-1', motorcycleId: 'bike-1',
      status: 'COMPLETED', offerExpiresAt: null, respondedAt: createdAt,
      releaseReason: null, releasedAt: null, createdAt, serviceClass: null,
      acceptedBidAmount: null, acceptedCommissionBasisPoints: null,
      acceptedV2CommissionRateVersion: null, acceptedCommissionAmount: null,
      acceptedBidId: null, riderProfile: { user: { fullName: 'Test rider' } },
    };
    const queriedIds: string[][] = [];
    const service = new AdminDeliveryListService({
      delivery: { async findUnique() {
        return {
          id: DELIVERY_ID, deliveryType: 'PARCEL', status: 'DELIVERED',
          pickupAddress: 'Pickup', dropoffAddress: 'Drop-off', parcelSize: 'SMALL',
          price: '5.00', suggestedPrice: '5.00', distanceMeters: 1000,
          pricingVersion: 4, payer: null, currency: 'USD', paymentMethod: 'CASH',
          serviceClass: null, deliverBy: null, createdAt, updatedAt: createdAt,
          statusEvents: [], bids: [], feeReservations: [],
          assignments: [
            assignment,
            { ...assignment, id: 'assignment-2', riderProfileId: 'rider-2', motorcycleId: 'bike-2', status: 'RELEASED' },
            { ...assignment, id: 'assignment-3', motorcycleId: 'bike-3', status: 'ACCEPTED', riderProfile: { user: { fullName: 'Active rider' } } },
            { ...assignment, id: 'assignment-4', motorcycleId: null, status: 'OFFERED' },
            { ...assignment, id: 'assignment-5', motorcycleId: 'bike-missing', status: 'RELEASED' },
          ],
        };
      } },
      motorcycle: { async findMany(args: { where: { id: { in: string[] } } }) {
        queriedIds.push(args.where.id.in);
        return [
          { id: 'bike-1', riderProfileId: 'rider-1', registrationNumber: 'ABC 123', make: 'Honda', model: '125', colour: 'Blue' },
          { id: 'bike-2', riderProfileId: 'other-rider', registrationNumber: 'OTHER', make: 'Other', model: 'Other', colour: 'Grey' },
          { id: 'bike-3', riderProfileId: 'rider-1', registrationNumber: 'ACT 1', make: 'Yamaha', model: '110', colour: 'Red' },
        ];
      } },
    } as never);
    const detail = await service.getById(DELIVERY_ID);
    expect(queriedIds).toHaveLength(1);
    expect(queriedIds[0]).toEqual(expect.arrayContaining(['bike-1', 'bike-2', 'bike-3', 'bike-missing']));
    expect(queriedIds[0]).not.toContain(null);
    expect(detail.assignments.find((row) => row.id === 'assignment-1')?.motorcycle).toEqual({
      registrationNumber: 'ABC 123', make: 'Honda', model: '125', colour: 'Blue',
    });
    expect(detail.assignments.find((row) => row.id === 'assignment-2')?.motorcycle).toBeNull();
    expect(detail.activeAssignment?.id).toBe('assignment-3');
    expect(detail.activeAssignment?.motorcycle).toEqual({
      registrationNumber: 'ACT 1', make: 'Yamaha', model: '110', colour: 'Red',
    });
    expect(detail.assignments.find((row) => row.id === 'assignment-4')?.motorcycle).toBeNull();
    expect(detail.assignments.find((row) => row.id === 'assignment-5')?.motorcycle).toBeNull();
    expect(detail.assignments.find((row) => row.id === 'assignment-1')?.riderName).toBe('Test rider');
  });

  it('maps the stored row and leaves the list query unchanged', async () => {
    const createdAt = new Date('2026-10-24T09:00:00.000Z');
    let listSelect: unknown;
    const service = new AdminDeliveryListService({
      $transaction(operations: unknown[]) {
        return Promise.all(operations);
      },
      delivery: {
        count() {
          return Promise.resolve(1);
        },
        findMany(args: { select: unknown }) {
          listSelect = args.select;
          return Promise.resolve([]);
        },
        findUnique() {
          return Promise.resolve({
            id: DELIVERY_ID,
            deliveryType: 'PARCEL',
            status: 'CREATED',
            pickupAddress: 'Avondale',
            dropoffAddress: 'CBD',
            parcelSize: 'SMALL',
            price: null,
            suggestedPrice: '8.00',
            distanceMeters: 1000,
            pricingVersion: 4,
            payer: null,
            currency: 'USD',
            paymentMethod: null,
            serviceClass: 'FLEXIBLE',
            deliverBy: null,
            createdAt,
            updatedAt: createdAt,
            statusEvents: [],
            assignments: [],
            bids: [],
            feeReservations: [],
          });
        },
      },
    } as never);

    const detail = await service.getById(DELIVERY_ID);
    expect(detail.serviceClass).toBe('FLEXIBLE');
    expect(detail.suggestedPrice).toBe('8.00');
    expect(detail.price).toBeNull();
    expect(detail.bids).toEqual([]);
    expect(detail.acceptances).toEqual([]);

    await service.list({});
    expect(JSON.stringify(listSelect)).not.toContain('bids');
    expect(JSON.stringify(listSelect)).not.toContain('serviceClass');
  });
});
