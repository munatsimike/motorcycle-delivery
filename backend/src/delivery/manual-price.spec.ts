import { describe, expect, it } from 'vitest';
import { CoordinateSource } from '../generated/prisma/client.js';
import { readQuotePins, readV2DeliveryDraft } from './delivery-request.js';
import {
  acceptsManualPrice,
  confirmedDispatchArea,
  dispatchSearchReady,
  manualPriceBookingsEnabled,
  manualPriceDelivery,
  normalizedAddressKey,
  riderCapabilities,
  riderOpportunityDeviceWhere,
} from './manual-price.js';

const NOW = new Date('2026-12-07T12:00:00.000Z');

describe('manual-price booking validation', () => {
  it('keeps the booking mode disabled unless the flag is true', () => {
    expect(manualPriceBookingsEnabled({})).toBe(false);
    expect(manualPriceBookingsEnabled({ MANUAL_PRICE_BOOKINGS_ENABLED: 'false' })).toBe(false);
    expect(manualPriceBookingsEnabled({ MANUAL_PRICE_BOOKINGS_ENABLED: ' true ' })).toBe(true);
  });

  it('rejects an unresolved address while the flag is disabled', () => {
    const previous = process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
    delete process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
    try {
      expect(() => readV2DeliveryDraft(body({ pickup: unresolvedStop('House 12, Mufakose') }), NOW)).toThrow(
        'Manual-price bookings are not available',
      );
    } finally {
      if (previous === undefined) delete process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
      else process.env.MANUAL_PRICE_BOOKINGS_ENABLED = previous;
    }
  });

  it('accepts unresolved text and still requires a valid offer when the flag is enabled', () => {
    const previous = process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
    process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'true';
    try {
      const pickupOnly = readV2DeliveryDraft(body({ dropoff: unresolvedStop('Blue gate, Damrak') }), NOW);
      expect(pickupOnly.pickupLatitude).toBe('-17.8292000');
      expect(pickupOnly.dropoffLatitude).toBeNull();
      expect(pickupOnly.dropoffAddress).toBe('Blue gate, Damrak');
      expect(pickupOnly.dropoffLandmark).toBe('Opposite the shop');
      expect(pickupOnly.dispatchArea).toBeNull();
      expect(pickupOnly.offeredPriceCents).toBe(450);
      const dropoffOnly = readV2DeliveryDraft(body({
        pickup: unresolvedStop('  House   12, Mufakose '),
        dispatchArea: confirmedArea(),
      }), NOW);
      expect(dropoffOnly.pickupAddress).toBe('House 12, Mufakose');
      expect(dropoffOnly.pickupLandmark).toBe('Opposite the shop');
      expect(dropoffOnly.pickupLatitude).toBeNull();
      expect(dropoffOnly.dispatchArea?.label).toBe('Mufakose');
      expect(dropoffOnly.dropoffCoordinateSource).toBe(CoordinateSource.GOOGLE_PLACES);
      const both = readV2DeliveryDraft(body({
        pickup: unresolvedStop('House 12, Mufakose'),
        dropoff: unresolvedStop('Blue gate, Damrak'),
        dispatchArea: confirmedArea(),
      }), NOW);
      expect(both.pickupLatitude).toBeNull();
      expect(both.dropoffLongitude).toBeNull();
      expect(both.dispatchArea?.placeId).toBe('place-mufakose');
      expect(manualPriceDelivery(both)).toBe(true);
      expect(() => readV2DeliveryDraft(body({ pickup: unresolvedStop('House 12, Mufakose') }), NOW)).toThrow(
        'Confirm the pickup area',
      );
      expect(() => readV2DeliveryDraft(body({ dispatchArea: confirmedArea() }), NOW)).toThrow(
        'Enter a valid pickup location',
      );
      expect(() => readV2DeliveryDraft(body({ offeredPrice: '0.00', dropoff: unresolvedStop('Blue gate') }), NOW)).toThrow(
        'Enter an offered price',
      );
      expect(() => readV2DeliveryDraft(body({ offeredPrice: '1000.01', dropoff: unresolvedStop('Blue gate') }), NOW)).toThrow(
        '1000.00 or less',
      );
      expect(() => readV2DeliveryDraft(body({ dropoff: unresolvedStop('') }), NOW)).toThrow('Enter the drop-off address');
      expect(() => readV2DeliveryDraft(body({ dropoff: unresolvedStop('Bad\u0000address') }), NOW)).toThrow('Enter the drop-off address');
      expect(() => readV2DeliveryDraft(body({
        dropoff: { ...unresolvedStop('Blue gate'), latitude: 52.37, longitude: 4.89 },
      }), NOW)).toThrow('Enter a valid drop-off location');
      expect(() => readV2DeliveryDraft(body({
        pickup: { ...resolvedStop(), coordinateSource: CoordinateSource.GOOGLE_PLACES, placeId: null },
      }), NOW)).toThrow('Enter a valid pickup location');
    } finally {
      if (previous === undefined) delete process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
      else process.env.MANUAL_PRICE_BOOKINGS_ENABLED = previous;
    }
  });

  it('trims a hint when saving and keeps the typed letters', () => {
    const previous = process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
    process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'true';
    try {
      const draft = readV2DeliveryDraft(body({
        dropoff: { ...unresolvedStop('Blue gate, Damrak'), landmark: '  NEXT TO THE PARK  ' },
      }), NOW);
      expect(draft.dropoffLandmark).toBe('NEXT TO THE PARK');
      expect(draft.dropoffAddress).toBe('Blue gate, Damrak');
      expect(draft.dropoffContactName).toBe('Tendai Moyo');
      const blank = readV2DeliveryDraft(body({
        dropoff: { ...unresolvedStop('Blue gate, Damrak'), landmark: '   ' },
      }), NOW);
      expect(blank.dropoffLandmark).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
      else process.env.MANUAL_PRICE_BOOKINGS_ENABLED = previous;
    }
  });

  it('still requires coordinates for a quote', () => {
    expect(() => readQuotePins(body({ dropoff: unresolvedStop('Blue gate') }))).toThrow('Enter a valid drop-off location');
  });

  it('does not treat different unresolved addresses as the same place', () => {
    expect(normalizedAddressKey('  House   12, Mufakose ')).toBe('house 12, mufakose');
    expect(normalizedAddressKey('House 12, Mufakose')).toBe(normalizedAddressKey('house   12, mufakose'));
    expect(normalizedAddressKey('Blue gate, Damrak')).not.toBe(normalizedAddressKey('House 12, Mufakose'));
    expect(normalizedAddressKey('   ')).toBeNull();
  });

  it('dispatches from an exact pickup or a separate confirmed area', () => {
    expect(dispatchSearchReady({ pickupLatitude: '-17.8', pickupLongitude: '31.0' })).toBe(true);
    expect(dispatchSearchReady({
      pickupLatitude: null,
      pickupLongitude: null,
      dispatchLatitude: null,
      dispatchLongitude: null,
      dispatchAreaLabel: null,
    })).toBe(false);
    expect(confirmedDispatchArea({
      dispatchLatitude: '-17.88',
      dispatchLongitude: '30.98',
      dispatchAreaLabel: 'Mufakose',
    })).toBe(true);
    expect(dispatchSearchReady({
      pickupLatitude: null,
      pickupLongitude: null,
      dispatchLatitude: '-17.88',
      dispatchLongitude: '30.98',
      dispatchAreaLabel: 'Mufakose',
    })).toBe(true);
    expect(dispatchSearchReady({})).toBe(true);
  });

  it('hides unresolved requests from riders that do not advertise support', () => {
    expect(acceptsManualPrice(riderCapabilities(undefined))).toBe(false);
    expect(acceptsManualPrice(riderCapabilities('manual-price'))).toBe(true);
    expect(acceptsManualPrice(riderCapabilities([' Manual-Price , other ']))).toBe(true);
  });

  it('limits a manual-price opportunity to devices that registered support', () => {
    expect(riderOpportunityDeviceWhere('rider-1', false)).toEqual({
      invalidatedAt: null,
      riderProfileId: 'rider-1',
    });
    expect(riderOpportunityDeviceWhere('rider-1', true)).toEqual({
      invalidatedAt: null,
      riderProfileId: 'rider-1',
      manualPrice: true,
    });
  });
});

function body(overrides: Record<string, unknown> = {}) {
  return {
    currency: 'USD',
    offeredPrice: '4.50',
    serviceClass: 'EXPRESS',
    paymentMethod: 'CASH',
    pickup: resolvedStop(),
    dropoff: { ...resolvedStop(), latitude: -17.7833, longitude: 31.0531, address: '4 Jason Moyo Avenue', placeId: 'place-drop' },
    parcel: { description: 'Documents', size: 'SMALL' },
    ...overrides,
  };
}

function resolvedStop() {
  return {
    latitude: -17.8292,
    longitude: 31.0522,
    address: '12 Samora Machel Avenue',
    placeId: 'place-pickup',
    coordinateSource: CoordinateSource.GOOGLE_PLACES,
    landmark: 'Opposite the shop',
    contactName: 'Tendai Moyo',
    contactPhone: '0771234567',
  };
}

function confirmedArea() {
  return { placeId: 'place-mufakose', label: 'Mufakose', latitude: -17.883, longitude: 30.99 };
}

function unresolvedStop(address: string) {
  return {
    latitude: null,
    longitude: null,
    address,
    placeId: null,
    coordinateSource: CoordinateSource.CUSTOMER_ENTERED,
    landmark: 'Opposite the shop',
    contactName: 'Tendai Moyo',
    contactPhone: '0771234567',
  };
}
