export const PICKUP_AREA_PROMPT = 'Confirm your pickup area to find nearby riders.';
export const MANUAL_PRICE_PROMPT = 'Distance unavailable. Enter your delivery offer.';
export const UNRESOLVED_ADDRESS_SAVE = 'This address cannot be saved because it was not found.';

export type PickupAreaSuggestion = {
  label: string;
  placeId: string;
};

export type ConfirmedPickupArea = {
  placeId: string;
  label: string;
  latitude: string;
  longitude: string;
};

export function readPickupAreas(value: unknown): PickupAreaSuggestion[] {
  if (!isRecord(value) || !Array.isArray(value.areas)) return [];
  const areas: PickupAreaSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of value.areas) {
    if (!isRecord(item) || typeof item.label !== 'string' || typeof item.placeId !== 'string') continue;
    const label = item.label.trim();
    const placeId = item.placeId.trim();
    if (!label || !placeId || seen.has(placeId)) continue;
    seen.add(placeId);
    areas.push({ label, placeId });
  }
  return areas;
}

export function readConfirmedPickupArea(value: unknown): ConfirmedPickupArea | null {
  if (!isRecord(value) || typeof value.label !== 'string' || typeof value.placeId !== 'string') return null;
  const latitude = coordinate(value.latitude, 90);
  const longitude = coordinate(value.longitude, 180);
  const label = value.label.trim();
  const placeId = value.placeId.trim();
  if (!label || !placeId || latitude === null || longitude === null) return null;
  return { label, placeId, latitude: latitude.toFixed(7), longitude: longitude.toFixed(7) };
}

export function acceptPickupArea(
  choice: PickupAreaSuggestion,
  detail: ConfirmedPickupArea | null,
): ConfirmedPickupArea | null {
  if (!detail || detail.placeId !== choice.placeId) return null;
  return detail;
}

export function pickupAreaAfterAddressEdit(
  area: ConfirmedPickupArea | null,
  previousAddress: string,
  nextAddress: string,
): ConfirmedPickupArea | null {
  return previousAddress.trim() === nextAddress.trim() ? area : null;
}

export function areaSuggestionsAfterBlur<T>(focusInside: boolean, suggestions: readonly T[]): T[] {
  return focusInside ? [...suggestions] : [];
}

function coordinate(value: unknown, limit: number): number | null {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < -limit || numeric > limit) return null;
  return numeric;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
