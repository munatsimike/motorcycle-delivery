import { describe, expect, it } from 'vitest';
import { DeliveryStatus, DeliveryStopStage } from '../generated/prisma/client.js';
import { arrivalMatches, confirmationStage, eligibilityFromArrivals } from './stop-arrival.js';
import { stopFixQualifies } from './stop-proximity.js';

const NOW = new Date('2026-12-24T08:00:00.000Z');
const delivery = {
  id: 'delivery-1',
  status: DeliveryStatus.RIDER_ASSIGNED,
  pickupLatitude: '-17.8000000',
  pickupLongitude: '31.0000000',
  pickupCoordinateSource: 'GOOGLE_PLACES' as const,
  pickupPlaceId: 'pickup',
  dropoffLatitude: '-17.8100000',
  dropoffLongitude: '31.0000000',
  dropoffCoordinateSource: 'GOOGLE_PLACES' as const,
  dropoffPlaceId: 'dropoff',
};

describe('stop arrival eligibility', () => {
  it('keeps the existing unlock radius, accuracy and freshness', () => {
    const atStop = { latitude: -17.8, longitude: 31, accuracyMetres: 12, capturedAt: NOW };
    expect(stopFixQualifies(atStop, -17.8, 31, NOW)).toBe(true);
    expect(stopFixQualifies({ ...atStop, latitude: -17.8006 }, -17.8, 31, NOW)).toBe(false);
    expect(stopFixQualifies({ ...atStop, accuracyMetres: 101 }, -17.8, 31, NOW)).toBe(false);
    expect(stopFixQualifies({ ...atStop, capturedAt: new Date(NOW.getTime() - 45_001) }, -17.8, 31, NOW)).toBe(false);
  });

  it('binds arrival to rider, assignment, delivery, stage and stop coordinates', () => {
    const arrival = {
      riderProfileId: 'rider-1',
      assignmentId: 'assignment-1',
      deliveryId: 'delivery-1',
      stage: DeliveryStopStage.PICKUP,
      stopLatitude: '-17.8000000',
      stopLongitude: '31.0000000',
    };
    expect(arrivalMatches(arrival, 'rider-1', 'assignment-1', delivery, 'pickup')).toBe(true);
    expect(arrivalMatches(arrival, 'rider-2', 'assignment-1', delivery, 'pickup')).toBe(false);
    expect(arrivalMatches(arrival, 'rider-1', 'assignment-2', delivery, 'pickup')).toBe(false);
    expect(arrivalMatches(arrival, 'rider-1', 'assignment-1', { ...delivery, id: 'delivery-2' }, 'pickup')).toBe(false);
    expect(arrivalMatches(arrival, 'rider-1', 'assignment-1', delivery, 'dropoff')).toBe(false);
    expect(arrivalMatches(arrival, 'rider-1', 'assignment-1', { ...delivery, pickupLatitude: '-17.8010000' }, 'pickup')).toBe(false);
  });

  it('exposes eligibility only for the current live stage', () => {
    const arrivals = [{
      riderProfileId: 'rider-1',
      assignmentId: 'assignment-1',
      deliveryId: 'delivery-1',
      stage: DeliveryStopStage.PICKUP,
      stopLatitude: '-17.8000000',
      stopLongitude: '31.0000000',
    }];
    expect(confirmationStage(DeliveryStatus.RIDER_ASSIGNED)).toBe('pickup');
    expect(eligibilityFromArrivals('rider-1', 'assignment-1', delivery, arrivals)).toEqual({
      assignmentId: 'assignment-1',
      pickupConfirmationEligible: true,
      dropoffConfirmationEligible: false,
    });
    expect(eligibilityFromArrivals('rider-1', 'assignment-1', { ...delivery, status: DeliveryStatus.COLLECTED }, arrivals)).toEqual({
      assignmentId: 'assignment-1',
      pickupConfirmationEligible: false,
      dropoffConfirmationEligible: false,
    });
  });
});
