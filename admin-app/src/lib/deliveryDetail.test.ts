import { describe, expect, it } from 'vitest';
import { agreedBidAmount, assignedRider, commissionPercent, commissionStateLabel, commissionStateTime, motorcycleLabel } from './deliveryDetail';
import type { AdminAcceptance, DeliveryDetail } from './types';

function acceptance(patch: Partial<AdminAcceptance> = {}): AdminAcceptance {
  return {
    assignmentId: 'assignment-1',
    assignmentStatus: 'ACCEPTED',
    riderProfileId: 'rider-1',
    riderName: 'Tariro Moyo',
    acceptedBidId: 'bid-1',
    acceptedAt: '2026-10-24T11:05:00.000Z',
    bidAmount: '9.50',
    currency: 'USD',
    basisPoints: 1000,
    rateVersion: 3,
    commissionAmount: '0.95',
    reservation: {
      id: 'reservation-1',
      assignmentId: 'assignment-1',
      amount: '0.95',
      currency: 'USD',
      status: 'OPEN',
      createdAt: '2026-10-24T11:05:00.000Z',
      releasedAt: null,
      capturedAt: null,
    },
    commissionState: 'RESERVED',
    ...patch,
  };
}

function delivery(patch: Partial<DeliveryDetail> = {}): DeliveryDetail {
  return {
    deliveryId: 'delivery-1',
    deliveryType: 'PARCEL',
    status: 'RIDER_ASSIGNED',
    pickupAddress: 'Avondale',
    dropoffAddress: 'CBD',
    price: '9.50',
    currency: 'USD',
    paymentMethod: null,
    activeAssignment: { id: 'assignment-1', riderProfileId: 'rider-1', motorcycleId: 'bike-1', status: 'ACCEPTED' },
    createdAt: '2026-10-24T09:00:00.000Z',
    updatedAt: '2026-10-24T11:05:00.000Z',
    parcelSize: 'SMALL',
    suggestedPrice: '8.00',
    distanceMeters: 1000,
    pricingVersion: 4,
    payer: null,
    serviceClass: 'FLEXIBLE',
    deliverBy: '2026-10-24T16:30:00.000Z',
    assignments: [],
    statusTimeline: [],
    bids: [],
    acceptances: [acceptance()],
    unmatchedReservations: [],
    ...patch,
  };
}

describe('delivery detail presentation', () => {
  it('uses the accepted bid as the agreed price', () => {
    expect(agreedBidAmount(delivery())).toBe('9.50');
    expect(agreedBidAmount(delivery({
      price: '8.00',
      activeAssignment: null,
      acceptances: [],
    }))).toBeNull();
  });

  it('formats a snapshotted rate, including zero', () => {
    expect(commissionPercent(1000)).toBe('10.00%');
    expect(commissionPercent(0)).toBe('0.00%');
    expect(commissionPercent(null)).toBe('Rate not recorded');
  });

  it('names each commission state from the stored reservation', () => {
    expect(commissionStateLabel('RESERVED')).toBe('Reserved at acceptance');
    expect(commissionStateLabel('CAPTURED')).toBe('Captured after delivery');
    expect(commissionStateLabel('RELEASED')).toBe('Released after cancellation');
    expect(commissionStateLabel('NOT_RESERVED')).toBe('No commission was reserved');
    expect(commissionStateLabel('UNRECORDED')).toBe('Commission reservation is not recorded');
    expect(commissionStateTime(acceptance({
      commissionState: 'CAPTURED',
      reservation: {
        id: 'reservation-1',
        assignmentId: 'assignment-1',
        amount: '0.95',
        currency: 'USD',
        status: 'CAPTURED',
        createdAt: '2026-10-24T11:05:00.000Z',
        releasedAt: null,
        capturedAt: '2026-10-24T12:00:00.000Z',
      },
    }))).toBe('2026-10-24T12:00:00.000Z');
    expect(commissionStateTime(acceptance({ commissionState: 'NOT_RESERVED', reservation: null }))).toBeNull();
  });

  it('uses the assignment recorded for the delivery, including a completed motorcycle', () => {
    const completed = {
      id: 'assignment-completed',
      riderProfileId: 'rider-1',
      riderName: 'Tariro Moyo',
      motorcycleId: 'bike-then',
      motorcycle: { registrationNumber: 'XYZ 999', make: 'Honda', model: '125', colour: 'Black' },
      status: 'COMPLETED',
      offerExpiresAt: null,
      respondedAt: '2026-10-24T11:05:00.000Z',
      releaseReason: null,
      releasedAt: null,
      createdAt: '2026-10-24T11:00:00.000Z',
    };
    const laterOffer = { ...completed, id: 'later-offer', status: 'CANCELLED', riderName: 'Other rider', motorcycleId: null, motorcycle: null };
    const delivered = delivery({
      status: 'DELIVERED',
      activeAssignment: null,
      assignments: [laterOffer, completed],
    });
    expect(assignedRider(delivered)?.id).toBe('assignment-completed');
    expect(motorcycleLabel(assignedRider(delivered))).toBe('Honda 125 · XYZ 999 · Black');

    const active = delivery({
      status: 'COLLECTED',
      activeAssignment: null,
      assignments: [{ ...completed, id: 'assignment-active', status: 'ACCEPTED', motorcycle: { registrationNumber: 'ABC 123', make: 'Yamaha', model: '125', colour: 'Blue' } }],
    });
    expect(assignedRider(active)?.riderName).toBe('Tariro Moyo');
    expect(motorcycleLabel(assignedRider(active))).toBe('Yamaha 125 · ABC 123 · Blue');
    expect(motorcycleLabel({
      ...assignedRider(active)!,
      motorcycle: { registrationNumber: 'AFS 1234', make: 'HYNDAI', model: 'BINGO', colour: 'BLACK' },
    })).toBe('Hyndai Bingo · AFS 1234 · Black');
    expect(assignedRider(delivery({ status: 'CREATED', activeAssignment: null, assignments: [] }))).toBeNull();
    expect(motorcycleLabel(null)).toBeNull();
  });

  it('shows the released rider on a cancelled delivery and ignores an unassigned offer', () => {
    const released = {
      id: 'assignment-1',
      riderProfileId: 'rider-1',
      riderName: 'Tariro Moyo',
      motorcycleId: 'bike-1',
      motorcycle: { registrationNumber: 'ABC 123', make: 'Honda', model: 'Ace', colour: 'Red' },
      status: 'RELEASED',
      offerExpiresAt: null,
      respondedAt: '2026-10-24T11:05:00.000Z',
      releaseReason: 'CUSTOMER_CANCELLED',
      releasedAt: '2026-10-24T11:20:00.000Z',
      createdAt: '2026-10-24T11:00:00.000Z',
    };
    expect(assignedRider(delivery({
      status: 'CANCELLED',
      activeAssignment: null,
      assignments: [released],
      acceptances: [acceptance({ assignmentStatus: 'RELEASED' })],
    }))?.id).toBe('assignment-1');
    expect(assignedRider(delivery({
      status: 'SEARCHING',
      activeAssignment: null,
      assignments: [{ ...released, status: 'CANCELLED', motorcycle: null, motorcycleId: null }],
      acceptances: [],
    }))).toBeNull();
    expect(assignedRider(delivery({
      status: 'NO_RIDER_FOUND',
      activeAssignment: null,
      assignments: [],
      acceptances: [],
    }))).toBeNull();
  });
});
