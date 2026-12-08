import { describe, expect, it } from 'vitest';
import { Currency, DeliveryPayer, DeliveryStatus, ParcelSize, PaymentMethod, CoordinateSource } from '../generated/prisma/client.js';
import { assignedRiderStatus, customerRoutesToDropoff, freshRiderPoint, toCustomerDelivery, toCustomerDeliveryRoute, toRiderDelivery, withAssignedRider, withCollectingRiderLocation, withPickupApproach, type StoredDelivery } from './delivery-view.js';
import { storageDeadline } from './coordinate-retention.js';

describe('rider delivery view', () => {
  it('omits the suggested price', () => {
    const view = toRiderDelivery(stored());
    expect(view.offeredPrice).toBe('4.00');
    expect(JSON.stringify(view)).not.toContain('suggestedPrice');
    expect(JSON.stringify(view)).not.toContain('1.50');
  });

  it('returns the customer offer apart from the agreed price', () => {
    const view = toCustomerDelivery({ ...stored(), customerOffer: '4.00', price: '9.00', suggestedPrice: '8.00' });
    expect(view.customerOffer).toBe('4.00');
    expect(view.offeredPrice).toBe('9.00');
    expect(view.suggestedPrice).toBe('8.00');
    expect(toCustomerDelivery(stored()).customerOffer).toBeNull();
  });

  it('returns null distance and suggested price without substituting zero', () => {
    const view = toCustomerDelivery({
      ...stored(),
      distanceMeters: null,
      pricingVersion: null,
      suggestedPrice: null,
      customerOffer: '6.00',
      price: null,
    });
    expect(view.distanceMeters).toBeNull();
    expect(view.pricingVersion).toBeNull();
    expect(view.suggestedPrice).toBeNull();
    expect(view.customerOffer).toBe('6.00');
    expect(view.offeredPrice).toBeNull();
    expect(JSON.stringify(view)).not.toContain('"distanceMeters":0');
    expect(JSON.stringify(view)).not.toContain('"suggestedPrice":"0.00"');
  });

  it('keeps a present coordinate and returns null when one is missing', () => {
    const present = toCustomerDelivery(stored());
    expect(present.pickup.latitude).toBe('-17.8292000');
    expect(present.dropoff.longitude).toBe('31.0531000');
    const cleared = toCustomerDelivery({
      ...stored(),
      pickupLatitude: null,
      pickupLongitude: null,
    });
    expect(cleared.pickup.latitude).toBeNull();
    expect(cleared.pickup.longitude).toBeNull();
    expect(cleared.dropoff.latitude).toBe('-17.7833000');
    expect(cleared.pickup.address).toBe('12 Samora Machel Avenue');
  });

  it('withholds restored coordinates that are already due for deletion', () => {
    const restored = toCustomerDelivery({
      ...stored(),
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      pickupCoordinateSource: CoordinateSource.GOOGLE_PLACES,
      pickupPlaceId: 'ChIJstreet0001',
      pickupCoordinateRetrievedAt: new Date('2026-08-01T00:00:00.000Z'),
      dropoffCoordinateSource: CoordinateSource.GOOGLE_PLACES,
      dropoffPlaceId: 'ChIJstreet0001',
      dropoffCoordinateRetrievedAt: new Date('2026-08-01T00:00:00.000Z'),
    });
    expect(restored.pickup.latitude).toBeNull();
    expect(restored.pickup.longitude).toBeNull();
    expect(restored.dropoff.latitude).toBeNull();
    expect(restored.dropoff.longitude).toBeNull();
    expect(restored.pickup.address).toBe('12 Samora Machel Avenue');
    expect(restored.dropoff.address).toBe('4 Jason Moyo Avenue');
    expect(restored.offeredPrice).toBe('4.00');
    expect(restored.status).toBe(DeliveryStatus.CREATED);
  });

  it('exposes confirmed areas separately in customer detail until their retention deadlines', () => {
    const retrievedAt = new Date('2026-12-01T00:00:00Z');
    const deadline = storageDeadline(retrievedAt);
    const delivery = {
      ...stored(),
      pickupLatitude: null,
      pickupLongitude: null,
      pickupCoordinateSource: CoordinateSource.CUSTOMER_ENTERED,
      dispatchLatitude: '-17.8000000',
      dispatchLongitude: '31.0000000',
      dispatchAreaLabel: 'Mufakose',
      dispatchAreaRetrievedAt: retrievedAt,
      dropoffLatitude: null,
      dropoffLongitude: null,
      dropoffCoordinateSource: CoordinateSource.CUSTOMER_ENTERED,
      dropoffAreaLatitude: '-17.8100000',
      dropoffAreaLongitude: '31.0100000',
      dropoffAreaLabel: 'Kuwadzana',
      dropoffAreaRetrievedAt: retrievedAt,
    };
    const before = toCustomerDelivery(delivery, new Date(deadline - 1));
    expect(before.pickup).toMatchObject({
      latitude: null, longitude: null, address: delivery.pickupAddress, unresolvedAddress: true,
      approximateArea: { latitude: '-17.8000000', longitude: '31.0000000', label: 'Mufakose', availableUntil: new Date(deadline).toISOString() },
    });
    expect(before.dropoff).toMatchObject({ latitude: null, longitude: null, approximateArea: { label: 'Kuwadzana' } });
    const expired = toCustomerDelivery(delivery, new Date(deadline));
    expect(expired.pickup).toMatchObject({ latitude: null, unresolvedAddress: true });
    expect(expired.pickup.approximateArea).toBeUndefined();
    expect(expired.dropoff.approximateArea).toBeUndefined();
    const noProvenance = toCustomerDelivery({ ...delivery, dispatchAreaRetrievedAt: null }, retrievedAt);
    expect(noProvenance.pickup.approximateArea).toBeUndefined();
    expect(toRiderDelivery(delivery).pickup.approximateArea).toBeUndefined();
  });

  it('adds the rider point from acceptance until the parcel is out for delivery', () => {
    const point = { latitude: '-17.8010000', longitude: '31.1090000' };
    for (const status of [
      DeliveryStatus.DELIVERED,
      DeliveryStatus.CANCELLED,
      DeliveryStatus.ASSIGNED,
      DeliveryStatus.IN_TRANSIT,
    ]) {
      const hidden = withCollectingRiderLocation(toCustomerDelivery({ ...stored(), status }), point);
      expect(hidden).not.toHaveProperty('riderLocation');
      expect(JSON.stringify(hidden)).not.toContain('-17.8010000');
      expect(customerRoutesToDropoff(status)).toBe(false);
    }
    for (const status of [
      DeliveryStatus.RIDER_ASSIGNED,
      DeliveryStatus.COLLECTING,
      DeliveryStatus.COLLECTED,
      DeliveryStatus.OUT_FOR_DELIVERY,
    ]) {
      const visible = withCollectingRiderLocation(toCustomerDelivery({ ...stored(), status }), point);
      expect(visible).toMatchObject({ status, riderLocation: point });
      expect(customerRoutesToDropoff(status)).toBe(status === DeliveryStatus.COLLECTED || status === DeliveryStatus.OUT_FOR_DELIVERY);
    }
    expect(withCollectingRiderLocation(
      toCustomerDelivery({ ...stored(), status: DeliveryStatus.COLLECTING }),
      null,
    )).not.toHaveProperty('riderLocation');
    const shared = withCollectingRiderLocation(
      toCustomerDelivery({ ...stored(), status: DeliveryStatus.RIDER_ASSIGNED }),
      { ...point, updatedAt: '2026-10-28T16:00:00.000Z', riderProfileId: 'profile-1' },
    );
    expect(shared).toMatchObject({
      riderLocation: { latitude: point.latitude, longitude: point.longitude, updatedAt: '2026-10-28T16:00:00.000Z' },
    });
    expect(JSON.stringify(shared)).not.toContain('profile-1');
    const approach = { metres: 2400, seconds: 420, line: [{ latitude: -17.82, longitude: 31.05 }] };
    expect(withPickupApproach(shared, approach)).toMatchObject({ pickupApproach: approach });
    expect(withPickupApproach(shared, null)).not.toHaveProperty('pickupApproach');
    const internal = {
      ...approach,
      path: [{ latitude: -17.8, longitude: 31.1 }, { latitude: -17.82, longitude: 31.05 }],
      steps: [{ text: 'Continue', type: 'straight', streets: ['Samora Machel Avenue'], metres: 2400, seconds: 420, fromIndex: 0, toIndex: 1, latitude: -17.8, longitude: 31.1 }],
    };
    const published = withPickupApproach(shared, internal);
    expect(published).toMatchObject({ pickupApproach: approach });
    expect(published).not.toHaveProperty('pickupApproach.path');
    expect(published).not.toHaveProperty('pickupApproach.steps');
    expect(internal.path).toHaveLength(2);
    const route = toCustomerDeliveryRoute({
      line: approach.line,
      metres: 2400,
      seconds: 420,
      path: internal.path,
      steps: internal.steps,
    });
    expect(route).toEqual({ line: approach.line, metres: 2400, seconds: 420 });
    expect(route).not.toHaveProperty('path');
    expect(route).not.toHaveProperty('steps');
    expect(toCustomerDeliveryRoute({ line: [] })).toEqual({ line: [] });
    expect(toRiderDelivery({ ...stored(), status: DeliveryStatus.COLLECTING })).not.toHaveProperty('riderLocation');
  });

  it('adds the assigned rider only for an assigned delivery and drops a stale point', () => {
    const rider = { name: 'Tendai Moyo', verified: true, motorcycle: 'Honda Ace', registrationNumber: 'ABC 1234', colour: 'Red', phone: '+263771000001', hasProfilePhoto: false };
    expect(assignedRiderStatus(DeliveryStatus.CREATED)).toBe(false);
    expect(assignedRiderStatus(DeliveryStatus.RIDER_ASSIGNED)).toBe(true);
    expect(withAssignedRider(toCustomerDelivery(stored()), null)).not.toHaveProperty('rider');
    const assigned = withAssignedRider(toCustomerDelivery({ ...stored(), status: DeliveryStatus.RIDER_ASSIGNED }), rider);
    expect(assigned).toMatchObject({ rider });
    expect(JSON.stringify(assigned)).not.toContain('riderProfileId');
    const now = new Date('2026-10-26T12:00:00.000Z');
    const point = { latitude: '-17.8010000', longitude: '31.1090000' };
    expect(freshRiderPoint(point, new Date(now.getTime() - 60_000), now)).toBeNull();
    expect(freshRiderPoint(point, new Date(now.getTime() - 59_000), now)).toEqual(point);
    expect(freshRiderPoint(null, now, now)).toBeNull();
  });
});

function stored(): StoredDelivery {
  return {
    id: 'delivery-1',
    status: DeliveryStatus.CREATED,
    currency: Currency.USD,
    payer: DeliveryPayer.SENDER,
    paymentMethod: PaymentMethod.CASH,
    distanceMeters: 1200,
    pricingVersion: 3,
    price: '4.00',
    suggestedPrice: '1.50',
    pickupLatitude: '-17.8292000',
    pickupLongitude: '31.0522000',
    pickupAddress: '12 Samora Machel Avenue',
    pickupLandmark: null,
    pickupInstructions: null,
    pickupContactName: 'Tendai Moyo',
    pickupContactPhone: '+263771234567',
    dropoffLatitude: '-17.7833000',
    dropoffLongitude: '31.0531000',
    dropoffAddress: '4 Jason Moyo Avenue',
    dropoffLandmark: null,
    dropoffInstructions: null,
    recipientName: 'Rudo Ncube',
    recipientPhone: '+263777654321',
    parcelDescription: 'Documents',
    parcelSize: ParcelSize.MEDIUM,
    parcelInstructions: null,
  };
}
