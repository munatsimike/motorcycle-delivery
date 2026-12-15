export type PlaceSuggestion = {
  label: string;
  latitude: string;
  longitude: string;
  exact: boolean;
  /** A specific establishment or landmark, distinct from a street address. */
  named?: boolean;
  types?: string[];
  placeId?: string;
  sessionToken?: string;
};

export type ResolvedPlace = {
  label: string;
  latitude: string;
  longitude: string;
  suburb?: string;
  locality?: string;
};

export type ResolvedLocation = {
  label: string;
  latitude: string;
  longitude: string;
  provider: 'google_places' | 'device';
  placeId: string | null;
  precision: 'exact' | 'area' | 'unverified';
};

export type ManualAddressResolution =
  | { status: 'resolved'; location: ResolvedLocation }
  | { status: 'confirm-pin'; location: ResolvedLocation }
  | { status: 'choose-area'; areas: PlaceSuggestion[] }
  | { status: 'unresolved' };

export function createPlaceSessionToken(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function readPlaceSuggestions(value: unknown): PlaceSuggestion[] {
  if (!isRecord(value) || !Array.isArray(value.suggestions)) throw new Error('Address search is unavailable. Type the address.');
  const suggestions: PlaceSuggestion[] = [];
  for (const item of value.suggestions) {
    if (!isRecord(item) || typeof item.label !== 'string' || !item.label.trim() || typeof item.exact !== 'boolean') continue;
    const placeId = typeof item.placeId === 'string' && item.placeId.trim() ? item.placeId.trim() : undefined;
    const latitude = coordinate(item.latitude, 90);
    const longitude = coordinate(item.longitude, 180);
    if ((latitude === null || longitude === null) && !placeId) continue;
    suggestions.push({
      label: suggestionAddress(item.label.trim()),
      latitude: latitude === null ? '' : latitude.toFixed(7),
      longitude: longitude === null ? '' : longitude.toFixed(7),
      exact: item.exact,
      named: item.named === true,
      types: Array.isArray(item.types) ? item.types.filter((type): type is string => typeof type === 'string') : [],
      placeId,
    });
    if (suggestions.length === 10) break;
  }
  return suggestions;
}

export type TextSearchPage = {
  places: Array<PlaceSuggestion & { latitude: string; longitude: string }>;
  /** False when Google returned another page. One match on this page is then not unique. */
  complete: boolean;
};

export function readTextSearchPlaces(value: unknown): TextSearchPage {
  if (!isRecord(value) || !Array.isArray(value.places)) return { places: [], complete: false };
  const places: Array<PlaceSuggestion & { latitude: string; longitude: string }> = [];
  const seen = new Set<string>();
  for (const item of value.places) {
    if (!isRecord(item) || typeof item.label !== 'string' || !item.label.trim() || typeof item.placeId !== 'string') continue;
    const placeId = item.placeId.trim();
    const latitude = coordinate(item.latitude, 90);
    const longitude = coordinate(item.longitude, 180);
    if (!placeId || seen.has(placeId) || latitude === null || longitude === null) continue;
    seen.add(placeId);
    places.push({
      label: suggestionAddress(item.label.trim()),
      latitude: latitude.toFixed(7),
      longitude: longitude.toFixed(7),
      exact: item.exact === true,
      named: item.named === true,
      types: Array.isArray(item.types) ? item.types.filter((type): type is string => typeof type === 'string') : [],
      placeId,
    });
  }
  return { places, complete: value.complete === true };
}

export function readResolvedPlace(value: unknown): ResolvedPlace {
  if (!isRecord(value) || typeof value.label !== 'string' || !value.label.trim()) {
    throw new Error('Address search is unavailable. Type the address.');
  }
  const latitude = coordinate(value.latitude, 90);
  const longitude = coordinate(value.longitude, 180);
  if (latitude === null || longitude === null) throw new Error('Address search is unavailable. Type the address.');
  const suburb = typeof value.suburb === 'string' && value.suburb.trim() ? value.suburb.trim() : undefined;
  const locality = typeof value.locality === 'string' && value.locality.trim() ? value.locality.trim() : undefined;
  return {
    label: suggestionAddress(value.label.trim()),
    latitude: latitude.toFixed(7),
    longitude: longitude.toFixed(7),
    ...(suburb ? { suburb } : {}),
    ...(locality ? { locality } : {}),
  };
}

export function selectedAddressLabel(
  suggestionLabel: string,
  place: { label?: string; suburb?: string; locality?: string },
  named = false,
): string {
  if (named) return suggestionAddress(suggestionLabel) || suggestionAddress(place.label?.trim() || '');
  let formatted = suggestionAddress(place.label?.trim() || suggestionLabel);
  // Preserve an explicitly selected house number only when the street matches.
  const selectedStreet = addressParts(suggestionAddress(suggestionLabel))[0] ?? '';
  const resolvedParts = addressParts(formatted);
  const resolvedStreet = resolvedParts[0] ?? '';
  const numbered = selectedStreet.match(/^(\d+[a-z]?(?:[-/]\d+[a-z]?)?)\s+(.+)$/i);
  if (numbered && numbered[2].trim().toLowerCase() === resolvedStreet.toLowerCase()) {
    resolvedParts[0] = selectedStreet;
    formatted = resolvedParts.join(', ');
  }
  const suburb = place.suburb?.trim() ?? '';
  const parts = addressParts(formatted);
  if (!suburb) return formatted || suggestionAddress(suggestionLabel);
  if (parts.length === 0 || parts[0].toLowerCase() === suburb.toLowerCase()) return suburb;
  return `${parts[0]}, ${suburb}`;
}

export function resolveManualAddress(
  typedAddress: string,
  suggestions: PlaceSuggestion[],
  devicePoint: { latitude: string; longitude: string } | null,
): ManualAddressResolution {
  const exact = suggestions.find((suggestion) => suggestion.exact && suggestion.placeId);
  if (exact?.placeId) {
    return {
      status: 'resolved',
      location: {
        label: withoutCountry(exact.label),
        latitude: exact.latitude,
        longitude: exact.longitude,
        provider: 'google_places',
        placeId: exact.placeId,
        precision: 'exact',
      },
    };
  }
  if (devicePoint) {
    return {
      status: 'confirm-pin',
      location: {
        label: withoutCountry(typedAddress),
        latitude: devicePoint.latitude,
        longitude: devicePoint.longitude,
        provider: 'device',
        placeId: null,
        precision: 'unverified',
      },
    };
  }
  const areas = suggestions.filter((suggestion) => !suggestion.exact);
  if (areas.length > 0) return { status: 'choose-area', areas };
  return { status: 'unresolved' };
}

export const ADDRESS_NOT_LOCATED = 'Address not found. Check and try again.';

/** A geometric centre is a street, business, or local landmark only inside this span. */
export const GEOMETRIC_CENTER_MAX_SPAN_METRES = 1000;

export type ManualGeocodeCandidate = {
  latitude: number;
  longitude: number;
  locationType: string;
  /** Google sets this when the result is not the requested address. */
  partialMatch?: boolean;
  formattedAddress?: string;
  types?: string[];
  north?: number;
  east?: number;
  south?: number;
  west?: number;
};

export function coordinateInZimbabwe(latitude: number, longitude: number): boolean {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return false;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return false;
  return pointInRing(longitude, latitude, ZIMBABWE_EXTENT);
}

export function selectAutomaticPlace(
  suggestions: readonly PlaceSuggestion[],
  typedAddress?: string,
): { status: 'resolve'; suggestion: PlaceSuggestion & { placeId: string } } | { status: 'ambiguous' } | { status: 'unresolved' } {
  const located = suggestions.filter((suggestion): suggestion is PlaceSuggestion & { placeId: string } => {
    if (typeof suggestion.placeId !== 'string' || suggestion.placeId.length === 0) return false;
    if (!suggestion.latitude || !suggestion.longitude) return true;
    const latitude = Number(suggestion.latitude);
    const longitude = Number(suggestion.longitude);
    return !Number.isFinite(latitude) || !Number.isFinite(longitude) || coordinateInsideServiceArea(longitude, latitude);
  });
  if (typedAddress !== undefined && conflictingNamedDestinations(located, typedAddress)) {
    return { status: 'ambiguous' };
  }
  const candidates = typedAddress === undefined
    ? located.filter((suggestion) => suggestion.exact)
    : located.filter((suggestion) => candidateAgrees(typedAddress, suggestion));
  if (candidates.length > 1) return { status: 'ambiguous' };
  const only = candidates[0];
  if (!only) return { status: 'unresolved' };
  return { status: 'resolve', suggestion: only };
}

function candidateAgrees(typedAddress: string, suggestion: PlaceSuggestion): boolean {
  if (suggestion.named) return namedDestinationAgrees(typedAddress, suggestion.label, suggestion.types ?? []);
  if (suggestion.exact) return typedAddressAgrees(typedAddress, suggestion.label);
  return false;
}

export function resolvedAutomaticPlace(
  typedAddress: string,
  place: { label: string; latitude: string; longitude: string },
): boolean {
  const latitude = Number(place.latitude);
  const longitude = Number(place.longitude);
  if (!coordinateInsideServiceArea(longitude, latitude)) return false;
  return typedAddressAgrees(typedAddress, place.label);
}

const NAME_CONNECTORS = new Set(['of', 'the', 'and', 'at', 'no', 'group']);
const GENERIC_PLACE_WORDS: ReadonlyArray<{ types: readonly string[]; words: readonly string[] }> = [
  { types: ['school', 'primary_school', 'secondary_school', 'university', 'preschool', 'educational_institution'], words: ['high', 'higher', 'secondary', 'primary', 'school', 'college', 'university', 'institution', 'academy'] },
  { types: ['hospital', 'doctor', 'dentist', 'pharmacy', 'physiotherapist', 'health', 'medical_center'], words: ['hospital', 'clinic', 'medical', 'health', 'centre', 'center'] },
  { types: ['shopping_mall', 'department_store', 'supermarket', 'grocery_store', 'convenience_store', 'store', 'clothing_store', 'shoe_store', 'electronics_store', 'home_goods_store', 'hardware_store', 'book_store', 'furniture_store', 'jewelry_store', 'pet_store', 'liquor_store'], words: ['shop', 'shopping', 'mall', 'centre', 'center', 'complex', 'market', 'store'] },
  { types: ['church', 'hindu_temple', 'mosque', 'synagogue', 'place_of_worship'], words: ['church', 'chapel', 'mosque', 'temple'] },
  { types: ['restaurant', 'cafe', 'bar', 'bakery', 'meal_takeaway'], words: ['restaurant', 'cafe', 'bar', 'food'] },
  { types: ['gas_station', 'electric_vehicle_charging_station'], words: ['station', 'service', 'petrol', 'fuel', 'filling'] },
  { types: ['bus_station', 'transit_station', 'train_station', 'subway_station', 'light_rail_station'], words: ['station', 'stop', 'bus', 'terminus'] },
];
const BROAD_AREA_TYPES = new Set(['locality', 'sublocality', 'sublocality_level_1', 'sublocality_level_2', 'neighborhood', 'colloquial_area', 'administrative_area_level_1', 'administrative_area_level_2', 'country', 'political', 'postal_code']);
const STREET_TYPES = new Set(['street_address', 'premise', 'subpremise', 'route', 'street_number']);

export type NamedMatch = 'strict' | 'plausible' | 'none';

export function namedDestinationMatch(
  typedAddress: string,
  placeLabel: string,
  types: readonly string[] = [],
): NamedMatch {
  const typed = placeNameTokens(typedAddress);
  const primary = placeNameTokens(placeLabel.split(',')[0] ?? '');
  const locality = placeNameTokens(placeLabel.split(',').slice(1).join(' '));
  if (typed.length === 0 || primary.length === 0) return 'none';
  if (typed.some((token) => genericPlaceWord(token) && !genericWordMatches(token, types))) return 'none';
  const officialWords = significantWords(primary);
  const queryWords = withoutCoveredTokens(significantWords(typed), significantWords(locality), officialWords);
  if (queryWords.length === 0 || officialWords.length === 0) return 'none';
  if (!sameSignificantWords(queryWords, officialWords)) return 'none';
  const queryNumbers = numberTokens(typed);
  const officialNumbers = numberTokens(primary);
  if (queryNumbers.some((number) => !officialNumbers.includes(number))) return 'none';
  if (officialNumbers.some((number) => !queryNumbers.includes(number))) return 'plausible';
  return 'strict';
}

export function namedDestinationAgrees(
  typedAddress: string,
  placeLabel: string,
  types: readonly string[] = [],
): boolean {
  return namedDestinationMatch(typedAddress, placeLabel, types) === 'strict';
}

export function chooseNamedDestinations<T extends { label: string; types?: string[]; placeId?: string; latitude?: string; longitude?: string }>(
  places: readonly T[],
  typedAddress: string,
  options?: { complete?: boolean },
): { status: 'resolve'; place: T } | { status: 'ambiguous' } | { status: 'none' } {
  const unique: T[] = [];
  const seen = new Set<string>();
  for (const place of places) {
    const key = place.placeId || place.label;
    if (seen.has(key)) continue;
    if (place.latitude && place.longitude) {
      const latitude = Number(place.latitude);
      const longitude = Number(place.longitude);
      if (Number.isFinite(latitude) && Number.isFinite(longitude) && !coordinateInsideServiceArea(longitude, latitude)) continue;
    }
    seen.add(key);
    unique.push(place);
  }
  const judged = unique.map((place) => ({ place, match: namedDestinationMatch(typedAddress, place.label, place.types ?? []) }));
  const strict = judged.filter((item) => item.match === 'strict');
  const plausible = judged.filter((item) => item.match === 'plausible');
  const complete = options?.complete !== false;
  if (!complete && (strict.length > 0 || plausible.length > 0)) return { status: 'ambiguous' };
  if (strict.length > 1 || (strict.length === 0 && plausible.length > 1)) return { status: 'ambiguous' };
  const only = strict[0];
  const latitude = Number(only?.place.latitude);
  const longitude = Number(only?.place.longitude);
  const present = Boolean(only?.place.latitude) && Boolean(only?.place.longitude);
  if (strict.length === 1 && only && present && coordinateInsideServiceArea(longitude, latitude)) {
    return { status: 'resolve', place: only.place };
  }
  return { status: 'none' };
}

function placeNameTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map(canonicalPlaceToken);
}

const PLACE_WORD_FORMS: Readonly<Record<string, string>> = {
  centre: 'center',
  centres: 'center',
  center: 'center',
  centers: 'center',
  hospital: 'hospital',
  hospitals: 'hospital',
  shop: 'shop',
  shops: 'shop',
  school: 'school',
  schools: 'school',
  church: 'church',
  churches: 'church',
  mall: 'mall',
  malls: 'mall',
  clinic: 'clinic',
  clinics: 'clinic',
  store: 'store',
  stores: 'store',
  market: 'market',
  markets: 'market',
  university: 'university',
  universities: 'university',
  complex: 'complex',
  complexes: 'complex',
  chapel: 'chapel',
  chapels: 'chapel',
  mosque: 'mosque',
  mosques: 'mosque',
  temple: 'temple',
  temples: 'temple',
  restaurant: 'restaurant',
  restaurants: 'restaurant',
  cafe: 'cafe',
  cafes: 'cafe',
  station: 'station',
  stations: 'station',
};

function canonicalPlaceToken(token: string): string {
  return PLACE_WORD_FORMS[token] ?? token;
}

function genericPlaceWord(token: string): boolean {
  return GENERIC_PLACE_WORDS.some((group) => group.words.map(canonicalPlaceToken).includes(token));
}

function genericWordMatches(token: string, types: readonly string[]): boolean {
  return GENERIC_PLACE_WORDS.some((group) => (
    group.words.map(canonicalPlaceToken).includes(token) && group.types.some((type) => types.includes(type))
  ));
}

function significantWords(tokens: readonly string[]): string[] {
  return tokens.filter((token) => !genericPlaceWord(token) && !NAME_CONNECTORS.has(token) && !/^\d/.test(token) && token.length >= 3);
}

function numberTokens(tokens: readonly string[]): string[] {
  return tokens.filter((token) => /^\d+[a-z]?$/.test(token));
}

function conflictingNamedDestinations(suggestions: readonly PlaceSuggestion[], typedAddress: string): boolean {
  let strict = 0;
  let plausible = 0;
  for (const suggestion of suggestions) {
    if (suggestion.named !== true) continue;
    const match = namedDestinationMatch(typedAddress, suggestion.label, suggestion.types ?? []);
    if (match === 'strict') strict += 1;
    if (match === 'plausible') plausible += 1;
  }
  return strict > 1 || (strict === 0 && plausible > 1);
}

function sameSignificantWords(left: readonly string[], right: readonly string[]): boolean {
  const query = [...left].sort();
  const official = [...right].sort();
  if (query.join('\0') === official.join('\0')) return true;
  return wordsPartition(query, official) || wordsPartition(official, query);
}

function wordsPartition(parts: readonly string[], wholes: readonly string[]): boolean {
  return consumeWords([...parts], [...wholes]);
}

function consumeWords(parts: string[], wholes: string[]): boolean {
  if (wholes.length === 0) return parts.length === 0;
  const whole = wholes[0];
  const rest = wholes.slice(1);
  if (!whole) return false;
  return consumeWhole(parts, whole, rest);
}

function consumeWhole(parts: string[], remaining: string, rest: string[]): boolean {
  if (remaining.length === 0) return consumeWords(parts, rest);
  for (let index = 0; index < parts.length; index += 1) {
    const token = parts[index];
    if (!token || !remaining.startsWith(token)) continue;
    const next = parts.slice(0, index).concat(parts.slice(index + 1));
    if (consumeWhole(next, remaining.slice(token.length), rest)) return true;
  }
  return false;
}

function withoutCoveredTokens(query: string[], locality: readonly string[], official: readonly string[]): string[] {
  const remaining = [...query];
  for (const token of locality) {
    if (official.includes(token)) continue;
    const index = remaining.indexOf(token);
    if (index >= 0) remaining.splice(index, 1);
  }
  return remaining;
}

export function typedAddressAgrees(typedAddress: string, resolvedLabel: string): boolean {
  const typed = addressTokens(typedAddress);
  const resolved = addressTokens(resolvedLabel);
  if (typed.length === 0 || resolved.length === 0) return false;
  const houses = typed.filter(isHouseNumber);
  if (houses.some((house) => !resolved.includes(house))) return false;
  const words = typed.filter((token) => token.length >= 3 && !isHouseNumber(token));
  if (words.length === 0 && houses.length === 0) return false;
  const resolvedText = resolved.join(' ');
  return words.every((token) => resolvedText.includes(token));
}

function addressTokens(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((token) => token.length > 0);
}

function isHouseNumber(token: string): boolean {
  return /^\d+[a-z]?$/.test(token);
}

export function selectManualGeocode(
  candidates: readonly ManualGeocodeCandidate[],
  typedAddress?: string,
): { latitude: string; longitude: string } | null {
  const reliable = candidates.filter((candidate) => isReliableManualGeocode(candidate) && geocodedAddressAgrees(candidate, typedAddress));
  if (reliable.length !== 1) return null;
  const chosen = reliable[0];
  if (!chosen) return null;
  return { latitude: chosen.latitude.toFixed(7), longitude: chosen.longitude.toFixed(7) };
}

function geocodedAddressAgrees(candidate: ManualGeocodeCandidate, typedAddress?: string): boolean {
  if (!typedAddress) return true;
  const types = candidate.types ?? [];
  const label = candidate.formattedAddress?.trim() ?? '';
  if (!label || types.some((type) => BROAD_AREA_TYPES.has(type))) return false;
  if (types.some((type) => GENERIC_PLACE_WORDS.some((group) => group.types.includes(type)))) {
    return namedDestinationAgrees(typedAddress, label, types);
  }
  if (types.some((type) => STREET_TYPES.has(type))) return typedAddressAgrees(typedAddress, label);
  return false;
}

function isReliableManualGeocode(candidate: ManualGeocodeCandidate): boolean {
  if (candidate.partialMatch) return false;
  if (!coordinateInsideServiceArea(candidate.longitude, candidate.latitude)) return false;
  if (candidate.locationType === 'ROOFTOP' || candidate.locationType === 'RANGE_INTERPOLATED') return true;
  if (candidate.locationType !== 'GEOMETRIC_CENTER') return false;
  const span = viewportSpanMetres(candidate);
  return span !== null && span <= GEOMETRIC_CENTER_MAX_SPAN_METRES;
}

function viewportSpanMetres(candidate: ManualGeocodeCandidate): number | null {
  const { north, east, south, west } = candidate;
  if (north === undefined || east === undefined || south === undefined || west === undefined) return null;
  if (![north, east, south, west].every(Number.isFinite)) return null;
  if (north < south || east < west) return null;
  return Math.max(distanceMetres(north, west, north, east), distanceMetres(north, east, south, east));
}

function distanceMetres(fromLatitude: number, fromLongitude: number, toLatitude: number, toLongitude: number): number {
  const earthMetres = 6_371_000;
  const fromLat = fromLatitude * Math.PI / 180;
  const toLat = toLatitude * Math.PI / 180;
  const deltaLat = (toLatitude - fromLatitude) * Math.PI / 180;
  const deltaLng = (toLongitude - fromLongitude) * Math.PI / 180;
  const haversine = Math.sin(deltaLat / 2) ** 2 + Math.cos(fromLat) * Math.cos(toLat) * Math.sin(deltaLng / 2) ** 2;
  return 2 * earthMetres * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function confirmMapPin(area: PlaceSuggestion): ResolvedLocation {
  return {
    label: withoutCountry(area.label),
    latitude: area.latitude,
    longitude: area.longitude,
    provider: 'google_places',
    placeId: area.placeId ?? null,
    precision: area.exact ? 'exact' : 'area',
  };
}

export function acceptSearchResult<T>(started: number, current: number, value: T): T | null {
  return started === current ? value : null;
}

/** Suggestions dismissed by the customer reopen only for the same query, and never as an automatic choice. */
export function cachedAddressSuggestions<T>(
  query: string,
  cachedQuery: string,
  suggestions: readonly T[],
  located: boolean,
): readonly T[] {
  const text = query.trim();
  if (located || text.length < 3 || text !== cachedQuery || suggestions.length === 0) return [];
  return suggestions;
}

export function placeSelectionStillCurrent(
  started: number,
  current: number,
  addressAtSelection: string,
  addressNow: string,
): boolean {
  return started === current && addressAtSelection === addressNow;
}

const ZIMBABWE_EXTENT: ReadonlyArray<readonly [number, number]> = [
  [25.24, -17.78],
  [25.24, -19.30],
  [26.50, -21.20],
  [28.20, -22.40],
  [31.20, -22.42],
  [32.95, -21.60],
  [33.07, -18.20],
  [32.75, -16.05],
  [30.40, -15.61],
  [28.20, -15.70],
  [26.40, -17.10],
];

export const MAX_PICKUP_FIX_AGE_MS = 120_000;

/** A reading at least this accurate can be treated as an exact street pin. */
export const EXACT_CUSTOMER_ACCURACY_METRES = 50;

/** Readings worse than this are not used as an automatic location. */
export const MAX_CUSTOMER_ACCURACY_METRES = 100;

/** Keeps the more accurate finite reading. A failed or empty later reading does not replace it. */
export function chooseCustomerAccuracy(current: number | null, next: number | null): number | null {
  const currentOk = current != null && Number.isFinite(current);
  const nextOk = next != null && Number.isFinite(next);
  if (!currentOk) return nextOk ? next : null;
  if (!nextOk) return current;
  return Math.min(current, next);
}

export type PickupLocateFailure = 'denied' | 'timeout' | 'unavailable';

export function geolocationFailure(code: number): PickupLocateFailure {
  if (code === 1) return 'denied';
  if (code === 3) return 'timeout';
  return 'unavailable';
}

export function canRetryLocation(failure: PickupLocateFailure): boolean {
  return failure !== 'denied';
}

type ObserveSelection = (choice: { index: number; reason: string; number: string; source: string }) => void;

export function reverseGeocodeOutcome(
  status: string,
  results: ReadonlyArray<{ address_components?: readonly GeocoderComponent[] | null; formatted_address?: string | null }> | null | undefined,
  observe?: ObserveSelection,
): { ok: true; address: { display: string; fullAddress: string; needsStreet: boolean } } | { ok: false; reason: 'geocode-failed' | 'geocode-empty'; status: string } {
  const safeStatus = GEOCODE_DIAGNOSTICS.has(status) ? status : 'UNKNOWN_ERROR';
  if (safeStatus !== 'OK') return { ok: false, reason: 'geocode-failed', status: safeStatus };
  const address = readReverseGeocode(results, observe);
  if (!address?.display) return { ok: false, reason: 'geocode-empty', status: 'OK' };
  return { ok: true, address };
}

export function readReverseGeocodeBody(value: unknown): { status: string; results: Array<{ formatted_address: string; address_components: GeocoderComponent[] }> } {
  if (!isRecord(value) || typeof value.status !== 'string') return { status: 'UNAVAILABLE', results: [] };
  const results: Array<{ formatted_address: string; address_components: GeocoderComponent[] }> = [];
  if (Array.isArray(value.results)) {
    for (const item of value.results) {
      if (!isRecord(item)) continue;
      const components: GeocoderComponent[] = [];
      if (Array.isArray(item.address_components)) {
        for (const component of item.address_components) {
          if (!isRecord(component)) continue;
          const types = Array.isArray(component.types) ? component.types.filter((type): type is string => typeof type === 'string') : [];
          components.push({
            long_name: typeof component.long_name === 'string' ? component.long_name : '',
            short_name: typeof component.short_name === 'string' ? component.short_name : '',
            types,
          });
        }
      }
      const formatted = typeof item.formatted_address === 'string' ? item.formatted_address : '';
      if (!formatted && components.length === 0) continue;
      results.push({ formatted_address: formatted, address_components: components });
    }
  }
  return { status: value.status, results };
}

export type ServiceAreaMode = 'worldwide' | 'zimbabwe';

let runtimeServiceArea: ServiceAreaMode | null = null;
let manualPriceBookings = false;

export function manualPriceBookingsEnabled(): boolean {
  return manualPriceBookings;
}

export function applyManualPriceBookings(enabled: boolean): void {
  manualPriceBookings = enabled === true;
}

// Worldwide is the testing default. VITE_SERVICE_AREA=zimbabwe or the
// backend /service-area response restores the polygon without changing this logic.
export function serviceAreaMode(): ServiceAreaMode {
  if (runtimeServiceArea) return runtimeServiceArea;
  const configured = import.meta.env?.VITE_SERVICE_AREA;
  return typeof configured === 'string' && configured.trim().toLowerCase() === 'zimbabwe' ? 'zimbabwe' : 'worldwide';
}

export function applyServiceAreaMode(mode: string | null): void {
  const value = mode?.trim().toLowerCase();
  runtimeServiceArea = value === 'zimbabwe' || value === 'worldwide' ? value : null;
}

function coordinateInsideServiceArea(longitude: number, latitude: number): boolean {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return false;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return false;
  if (serviceAreaMode() === 'worldwide') return true;
  return pointInRing(longitude, latitude, ZIMBABWE_EXTENT);
}

export function coordinateInsideCoverage(latitude: number, longitude: number): boolean {
  return coordinateInsideServiceArea(longitude, latitude);
}

export type PickupAutofillRejection = 'denied' | 'invalid-accuracy' | 'inaccurate' | 'stale-location' | 'outside-area';

const LOCATE_DIAGNOSTICS = new Set([
  'denied',
  'timeout',
  'unavailable',
  'stale-location',
  'invalid-accuracy',
  'inaccurate',
  'outside-area',
  'geocode-failed',
  'geocode-empty',
  'kept-manual',
  'applied',
]);

const GEOCODE_DIAGNOSTICS = new Set(['OK', 'ZERO_RESULTS', 'OVER_QUERY_LIMIT', 'REQUEST_DENIED', 'INVALID_REQUEST', 'UNKNOWN_ERROR', 'UNAVAILABLE']);

export function pickupLocateDiagnostic(reason: string): string {
  const parts = reason.split(':');
  const name = parts[0] ?? '';
  const status = parts[1] ?? '';
  if (parts.length > 2 || !LOCATE_DIAGNOSTICS.has(name)) return 'unknown';
  if (!status) return name;
  return GEOCODE_DIAGNOSTICS.has(status) ? `${name}:${status}` : name;
}

export function pickupAutofillRejection(input: {
  permission: 'granted' | 'prompt' | 'denied' | 'unknown';
  latitude: number;
  longitude: number;
  accuracyMetres: number | null;
  capturedAt: number;
  now: number;
}): PickupAutofillRejection | null {
  if (input.permission !== 'granted') return 'denied';
  if (input.accuracyMetres == null || !Number.isFinite(input.accuracyMetres)) return 'inaccurate';
  if (input.accuracyMetres < 0) return 'invalid-accuracy';
  if (input.accuracyMetres > MAX_CUSTOMER_ACCURACY_METRES) return 'inaccurate';
  if (input.now - input.capturedAt > MAX_PICKUP_FIX_AGE_MS) return 'stale-location';
  if (!coordinateInsideServiceArea(input.longitude, input.latitude)) return 'outside-area';
  return null;
}

export function pickupAutofillFix(input: {
  permission: 'granted' | 'prompt' | 'denied' | 'unknown';
  latitude: number;
  longitude: number;
  accuracyMetres: number | null;
  capturedAt: number;
  now: number;
}): { latitude: string; longitude: string } | null {
  if (pickupAutofillRejection(input)) return null;
  return { latitude: String(input.latitude), longitude: String(input.longitude) };
}

export type GeocoderComponent = { long_name?: string; short_name?: string; types?: string[] };

export function readGeocodedAddress(
  components: readonly GeocoderComponent[] | null | undefined,
  formatted?: string | null,
): { display: string; fullAddress: string; needsStreet: boolean } | null {
  const part = (type: string) => components?.find((item) => item.types?.includes(type))?.long_name?.trim() ?? '';
  const country = part('country');
  const countryCode = components?.find((item) => item.types?.includes('country'))?.short_name?.trim().toLowerCase() ?? '';
  const city = part('locality') || part('administrative_area_level_1');
  const suburb = part('sublocality') || part('sublocality_level_1') || part('neighborhood');
  const route = part('route');
  const street = [part('street_number') || numberOnSameRoute(formatted, route), route].filter(Boolean).join(' ');
  const zimbabwe = countryCode === 'zw' || country.toLowerCase() === 'zimbabwe';
  const composed = uniqueAddress(street ? (zimbabwe ? [street, suburb] : [street, suburb, city]) : [suburb, city]);
  const formattedLabel = readableFormattedAddress(formatted, country);
  const display = street ? composed : (formattedLabel || composed);
  const fullAddress = uniqueAddress([street, suburb, city, country]) || formatted?.trim() || display;
  if (!display && !fullAddress) return null;
  return { display, fullAddress, needsStreet: display.length === 0 };
}

function componentName(components: readonly GeocoderComponent[] | null | undefined, type: string): string {
  return components?.find((item) => item.types?.includes(type))?.long_name?.trim() ?? '';
}

function numberOnSameRoute(formatted: string | null | undefined, route: string): string {
  if (!formatted || !route) return '';
  const routeText = route.toLowerCase();
  for (const part of formatted.split(',')) {
    const text = part.trim();
    if (!text.toLowerCase().includes(routeText)) continue;
    const match = text.match(/^(\d+[A-Za-z]?(?:\/\d+[A-Za-z]?)?)\b/);
    if (match?.[1]) return match[1];
  }
  return '';
}

export function readReverseGeocode(
  results: ReadonlyArray<{ address_components?: readonly GeocoderComponent[] | null; formatted_address?: string | null }> | null | undefined,
  observe?: ObserveSelection,
): { display: string; fullAddress: string; needsStreet: boolean } | null {
  const ranked: Array<{ index: number; read: { display: string; fullAddress: string; needsStreet: boolean }; route: string; number: string }> = [];
  for (const [index, result] of (results ?? []).entries()) {
    const read = readGeocodedAddress(result.address_components, result.formatted_address);
    if (!read?.display) continue;
    ranked.push({
      index, read,
      route: componentName(result.address_components, 'route').toLowerCase(),
      number: componentName(result.address_components, 'street_number') || numberOnSameRoute(result.formatted_address, componentName(result.address_components, 'route')),
    });
  }
  const firstStreet = ranked.find((item) => item.route);
  if (firstStreet) {
    const numbered = ranked.find((item) => item.route === firstStreet.route && item.number);
    const chosen = numbered ?? firstStreet;
    observe?.({
      index: chosen.index, number: chosen.number,
      reason: numbered ? 'first-number-on-first-route' : 'first-route-without-number',
      source: !numbered ? 'none' : componentName(results?.[chosen.index]?.address_components, 'street_number')
        ? 'street_number' : 'formatted_address',
    });
    return chosen.read;
  }
  if (ranked[0]) observe?.({ index: ranked[0].index, reason: 'first-readable-no-route',
    number: ranked[0].number, source: ranked[0].number ? 'street_number' : 'none' });
  return ranked[0]?.read ?? null;
}

function readableFormattedAddress(formatted: string | null | undefined, country: string): string {
  const parts = formatted?.split(',').map((part) => part.trim()).filter((part) => part.length > 0) ?? [];
  const last = parts[parts.length - 1]?.toLowerCase() ?? '';
  if (parts.length > 1 && (last === country.trim().toLowerCase() || last === 'zimbabwe')) parts.pop();
  return parts.join(', ');
}

function uniqueAddress(parts: string[]): string {
  const seen = new Set<string>();
  return parts.filter((part) => {
    const key = part.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join(', ');
}

export function decideAddressAutofill(userEdited: boolean, result: { display: string; fullAddress: string; needsStreet: boolean } | null) {
  if (userEdited || !result) return { status: 'ignore' as const, display: '', fullAddress: '' };
  if (result.needsStreet || !result.display) return { status: 'needs-street' as const, display: '', fullAddress: result.fullAddress };
  return { status: 'apply' as const, display: result.display, fullAddress: result.fullAddress };
}

function withoutCountry(label: string): string {
  return suggestionAddress(label);
}

export function suggestionAddress(label: string): string {
  let parts = addressParts(label);
  if (parts.length > 1 && parts[parts.length - 1]?.toLowerCase() === 'zimbabwe') parts.pop();
  if (parts.length >= 3) parts = [parts[0], localityName(parts[1])];
  else if (parts.length === 2) parts = [parts[0], localityName(parts[1])];
  return parts.filter((part) => part.length > 0).join(', ');
}

function localityName(part: string): string {
  const words = part.split(/\s+/).filter((word) => word.length > 0);
  let index = 0;
  while (index < words.length - 1 && /\d/.test(words[index])) index += 1;
  while (index < words.length - 1 && /^[A-Z]{1,3}$/.test(words[index])) index += 1;
  return words.slice(index).join(' ');
}

function addressParts(label: string): string[] {
  return label.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
}

function coordinate(value: unknown, limit: number): number | null {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < -limit || numeric > limit) return null;
  return numeric;
}

function pointInRing(longitude: number, latitude: number, ring: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const currentPoint = ring[index];
    const previousPoint = ring[previous];
    if (!currentPoint || !previousPoint) continue;
    const crossesLatitude = (currentPoint[1] > latitude) !== (previousPoint[1] > latitude);
    if (!crossesLatitude) continue;
    const edgeLongitude = ((previousPoint[0] - currentPoint[0]) * (latitude - currentPoint[1])) / (previousPoint[1] - currentPoint[1]) + currentPoint[0];
    if (longitude < edgeLongitude) inside = !inside;
  }
  return inside;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
