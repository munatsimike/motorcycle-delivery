import { apiRequest, isDiscardedRequest } from '../api/client';
import { readDeliveryEstimate } from '../deliveries/estimate';
import { estimateBody, quoteBody, v2CreateBody, type PreparedBooking } from './draft';
import { readConfirmedPickupArea, readPickupAreas, type ConfirmedPickupArea, type PickupAreaSuggestion } from './pickupArea';
import { readPlaceSuggestions, readResolvedPlace, readReverseGeocodeBody, readTextSearchPlaces, type PlaceSuggestion, type ResolvedPlace, type TextSearchPage } from './places';
import { readDeliveryQuote, readOpenBidRequest, type DeliveryQuote, type OpenBidRequest } from './quote';

const SEARCH_CACHE_MS = 30_000;
const searchCache = new Map<string, { at: number; suggestions: PlaceSuggestion[] }>();

export function searchPlaces(
  accessToken: string,
  text: string,
  bias: { latitude: number; longitude: number } | null,
  sessionToken: string,
  signal?: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const params = new URLSearchParams({ text, sessionToken });
  if (bias && Number.isFinite(bias.latitude) && Number.isFinite(bias.longitude)) {
    params.set('latitude', String(bias.latitude));
    params.set('longitude', String(bias.longitude));
  }
  const key = `${sessionToken}|${text.trim().toLowerCase()}|${bias ? `${bias.latitude.toFixed(3)},${bias.longitude.toFixed(3)}` : ''}`;
  const saved = searchCache.get(key);
  if (saved && Date.now() - saved.at < SEARCH_CACHE_MS) return Promise.resolve(saved.suggestions);
  return apiRequest<unknown>(`/customers/me/places?${params.toString()}`, { accessToken, signal }).then((body) => {
    const suggestions = readPlaceSuggestions(body);
    searchCache.set(key, { at: Date.now(), suggestions });
    if (searchCache.size > 20) {
      const oldest = searchCache.keys().next().value;
      if (oldest) searchCache.delete(oldest);
    }
    return suggestions;
  });
}

export function searchTextPlaces(
  accessToken: string,
  text: string,
  bias: { latitude: number; longitude: number } | null,
  signal?: AbortSignal,
): Promise<TextSearchPage> {
  const params = new URLSearchParams({ text });
  if (bias && Number.isFinite(bias.latitude) && Number.isFinite(bias.longitude)) {
    params.set('latitude', String(bias.latitude));
    params.set('longitude', String(bias.longitude));
  }
  return apiRequest<unknown>(`/customers/me/places/text?${params.toString()}`, { accessToken, signal }).then(readTextSearchPlaces);
}

export function reverseGeocodePlace(accessToken: string, latitude: number, longitude: number, signal?: AbortSignal, trace?: string) {
  const params = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude) });
  if (trace) params.set('gpsTrace', trace);
  return apiRequest<unknown>(`/customers/me/places/reverse?${params.toString()}`, { accessToken, signal }).then(readReverseGeocodeBody);
}

export function searchPickupAreas(
  accessToken: string,
  text: string,
  sessionToken: string,
  signal?: AbortSignal,
): Promise<PickupAreaSuggestion[]> {
  const params = new URLSearchParams({ text, sessionToken });
  return apiRequest<unknown>(`/customers/me/places/areas?${params.toString()}`, { accessToken, signal }).then(readPickupAreas);
}

export function readPickupArea(accessToken: string, placeId: string, signal?: AbortSignal): Promise<ConfirmedPickupArea | null> {
  const params = new URLSearchParams({ placeId });
  return apiRequest<unknown>(`/customers/me/places/areas/detail?${params.toString()}`, { accessToken, signal }).then(readConfirmedPickupArea);
}

export function resolvePlace(accessToken: string, placeId: string, sessionToken: string, signal?: AbortSignal): Promise<ResolvedPlace> {
  const params = new URLSearchParams({ placeId, sessionToken });
  return apiRequest<unknown>(`/customers/me/places/detail?${params.toString()}`, { accessToken, signal }).then(readResolvedPlace);
}

export async function estimateDelivery(accessToken: string, booking: PreparedBooking): Promise<DeliveryQuote> {
  const { currency, serviceClass } = booking;
  const manual = { distanceMeters: null, pricingVersion: null, suggestedPrice: null, currency, serviceClass, estimated: true };
  if (!booking.dispatchArea && !booking.dropoffArea) return manual;
  try {
    const body = await apiRequest<unknown>('/customers/me/deliveries/estimate', {
      method: 'POST',
      body: estimateBody(booking),
      accessToken,
    });
    const estimate = isRecord(body) ? readDeliveryEstimate(body.estimate) : null;
    return estimate ? { ...manual, ...estimate } : manual;
  } catch (error) {
    // Older servers have no estimate endpoint. An unavailable quote still allows a manual offer.
    if (isDiscardedRequest(error)) throw error;
    return manual;
  }
}

export function quoteDelivery(accessToken: string, booking: PreparedBooking): Promise<DeliveryQuote> {
  return apiRequest<unknown>('/customers/me/deliveries/quote', {
    method: 'POST',
    body: quoteBody(booking),
    accessToken,
  }).then(readDeliveryQuote);
}

export function bookingAttemptStatus(accessToken: string, idempotencyKey: string): Promise<BookingAttemptStatusBody> {
  return apiRequest<unknown>(`/customers/me/booking-attempts/${encodeURIComponent(idempotencyKey)}`, { accessToken })
    .then(readBookingAttemptStatus);
}

export function abandonBookingAttempt(accessToken: string, idempotencyKey: string): Promise<BookingAttemptStatusBody> {
  return apiRequest<unknown>(`/customers/me/booking-attempts/${encodeURIComponent(idempotencyKey)}/abandonment`, {
    method: 'POST',
    accessToken,
  }).then(readBookingAttemptStatus);
}

export type BookingAttemptStatusBody = {
  state: 'absent' | 'in_progress' | 'completed' | 'failed' | 'abandoned';
  deliveryId: string | null;
};

export function readBookingAttemptStatus(body: unknown): BookingAttemptStatusBody {
  if (!isRecord(body) || typeof body.state !== 'string') {
    throw new Error('Invalid response from server (200).');
  }
  if (body.state !== 'absent' && body.state !== 'in_progress' && body.state !== 'completed' && body.state !== 'failed' && body.state !== 'abandoned') {
    throw new Error('Invalid response from server (200).');
  }
  const deliveryId = typeof body.deliveryId === 'string' && body.deliveryId.trim() ? body.deliveryId : null;
  if (body.state === 'completed' && !deliveryId) {
    throw new Error('Invalid response from server (200).');
  }
  return { state: body.state, deliveryId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createDelivery(accessToken: string, booking: PreparedBooking, offeredPrice: string, idempotencyKey: string, trace?: string): Promise<OpenBidRequest> {
  const suffix = trace ? '?gpsTrace=' + encodeURIComponent(trace) : '';
  return apiRequest<unknown>('/customers/me/deliveries' + suffix, {
    method: 'POST',
    body: v2CreateBody(booking, offeredPrice),
    accessToken,
    headers: { 'Idempotency-Key': idempotencyKey },
  }).then(readOpenBidRequest);
}
