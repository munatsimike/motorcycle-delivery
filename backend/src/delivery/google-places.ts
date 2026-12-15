import { distanceMetres, record, type GpsTrace } from './gps-diagnostics.js';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { loadBackendEnv } from '../load-env.js';
import { coordinateIsServable, serviceAreaMode } from './service-area.js';

const logger = new Logger('GooglePlaces');

const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const DETAILS_URL = 'https://places.googleapis.com/v1/places/';
const TEXT_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
// displayName makes this Text Search Pro. formattedAddress often omits the
// establishment name. Call it only after autocomplete finds no unique match.
// nextPageToken is response metadata, not another place field. pageSize stays
// at 5 so this does not use the larger Text Search page-size charge.
const TEXT_SEARCH_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.types,places.location,nextPageToken';
const TEXT_SEARCH_PAGE_SIZE = 5;
const AUTOCOMPLETE_FIELDS = [
  'suggestions.placePrediction.placeId',
  'suggestions.placePrediction.text.text',
  'suggestions.placePrediction.structuredFormat.mainText.text',
  'suggestions.placePrediction.structuredFormat.secondaryText.text',
  'suggestions.placePrediction.types',
].join(',');
// displayName is Place Details Pro and would raise every details call above
// Essentials. Autocomplete already returns the establishment name.
const DETAILS_FIELDS = 'id,formattedAddress,location,addressComponents';
const AREA_DETAILS_FIELDS = 'id,displayName,formattedAddress,location,types';
const LOCATION_FIELDS = 'location';
const BIAS_RADIUS_METRES = 50_000;
const SESSION_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLACE_ID = /^[A-Za-z0-9_-]{8,255}$/;
const EXACT_TYPES = new Set(['street_address', 'premise', 'subpremise', 'route', 'street_number']);
const NAMED_DESTINATION_TYPES = new Set([
  'school', 'primary_school', 'secondary_school', 'university', 'preschool',
  'shopping_mall', 'department_store', 'supermarket', 'grocery_store', 'convenience_store', 'store',
  'clothing_store', 'shoe_store', 'electronics_store', 'home_goods_store', 'hardware_store', 'book_store',
  'furniture_store', 'jewelry_store', 'pet_store', 'liquor_store',
  'hospital', 'doctor', 'dentist', 'pharmacy', 'physiotherapist',
  'church', 'hindu_temple', 'mosque', 'synagogue', 'place_of_worship',
  'gas_station', 'electric_vehicle_charging_station',
  'restaurant', 'cafe', 'bar', 'bakery', 'meal_takeaway',
  'bus_station', 'transit_station', 'train_station', 'subway_station', 'light_rail_station', 'airport',
  'tourist_attraction', 'museum', 'library', 'stadium', 'park',
  'city_hall', 'courthouse', 'bank', 'post_office', 'police', 'fire_station',
  'local_government_office', 'embassy',
]);

export type PlaceSuggestion = {
  label: string;
  placeId: string;
  exact: boolean;
  /** A specific establishment or landmark, distinct from a street address. */
  named: boolean;
  types: string[];
};

export function classifyPlaceTypes(types: readonly string[]): { exact: boolean; named: boolean } {
  const named = types.some((type) => NAMED_DESTINATION_TYPES.has(type));
  return {
    exact: !named && types.some((type) => EXACT_TYPES.has(type)),
    named,
  };
}

export type ResolvedPlace = {
  label: string;
  latitude: number;
  longitude: number;
  suburb?: string;
  locality?: string;
};

export class GooglePlacesRequestError extends Error {
  constructor(readonly status: number) {
    super('Google Places request failed');
    this.name = 'GooglePlacesRequestError';
  }
}

export function isSessionToken(value: string): boolean {
  return SESSION_TOKEN.test(value);
}

export function isPlaceId(value: string): boolean {
  return PLACE_ID.test(value);
}

export function textSearchBody(
  text: string,
  bias?: { latitude: number; longitude: number } | null,
  regionCodes: readonly string[] | null = null,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    textQuery: text,
    languageCode: 'en',
    pageSize: TEXT_SEARCH_PAGE_SIZE,
  };
  // Text Search has no country exclusion field. regionCode only ranks results.
  // Places outside the configured coverage are removed after the response.
  if (regionCodes && regionCodes.length > 0) {
    body.regionCode = regionCodes[0]?.toUpperCase();
  }
  if (usableBias(bias)) {
    body.locationBias = biasCircle(bias);
  }
  return body;
}

function usableBias(
  bias?: { latitude: number; longitude: number } | null,
): bias is { latitude: number; longitude: number } {
  return Boolean(
    bias
    && Number.isFinite(bias.latitude)
    && Number.isFinite(bias.longitude)
    && bias.latitude >= -90
    && bias.latitude <= 90
    && bias.longitude >= -180
    && bias.longitude <= 180,
  );
}

function biasCircle(bias: { latitude: number; longitude: number }) {
  return {
    circle: {
      center: { latitude: bias.latitude, longitude: bias.longitude },
      radius: BIAS_RADIUS_METRES,
    },
  };
}

export function autocompleteBody(
  text: string,
  sessionToken: string,
  bias?: { latitude: number; longitude: number } | null,
  regionCodes: readonly string[] | null = null,
  primaryTypes?: readonly string[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    input: text,
    languageCode: 'en',
    sessionToken,
  };
  if (primaryTypes && primaryTypes.length > 0) {
    body.includedPrimaryTypes = [...primaryTypes];
  }
  if (regionCodes && regionCodes.length > 0) {
    body.includedRegionCodes = [...regionCodes];
  }
  if (usableBias(bias)) {
    body.locationBias = biasCircle(bias);
  }
  return body;
}

export function readAutocompleteSuggestions(body: unknown): PlaceSuggestion[] {
  if (!isRecord(body) || !Array.isArray(body.suggestions)) {
    return [];
  }
  const suggestions: PlaceSuggestion[] = [];
  for (const item of body.suggestions) {
    if (!isRecord(item) || !isRecord(item.placePrediction)) {
      continue;
    }
    const prediction = item.placePrediction;
    const placeId = typeof prediction.placeId === 'string' ? prediction.placeId.trim() : '';
    const label = suggestionLabel(prediction);
    if (!isPlaceId(placeId) || !label) {
      continue;
    }
    const types = Array.isArray(prediction.types)
      ? prediction.types.filter((type): type is string => typeof type === 'string')
      : [];
    const classification = classifyPlaceTypes(types);
    suggestions.push({
      label,
      placeId,
      exact: classification.exact,
      named: classification.named,
      types,
    });
  }
  return suggestions;
}

export function readTextSearchPlaces(body: unknown): {
  places: Array<PlaceSuggestion & { latitude: number; longitude: number }>;
  complete: boolean;
} {
  if (!isRecord(body) || !Array.isArray(body.places)) return { places: [], complete: false };
  const places: Array<PlaceSuggestion & { latitude: number; longitude: number }> = [];
  const seen = new Set<string>();
  for (const item of body.places) {
    if (!isRecord(item)) continue;
    const placeId = typeof item.id === 'string' ? item.id.trim() : '';
    const name = isRecord(item.displayName) && typeof item.displayName.text === 'string' ? item.displayName.text.trim() : '';
    const formatted = typeof item.formattedAddress === 'string' ? item.formattedAddress.trim() : '';
    const label = textSearchLabel(name, formatted);
    const types = Array.isArray(item.types) ? item.types.filter((type): type is string => typeof type === 'string') : [];
    const location = isRecord(item.location) ? item.location : null;
    const latitude = location ? finite(location.latitude) : null;
    const longitude = location ? finite(location.longitude) : null;
    if (!isPlaceId(placeId) || !label || latitude === null || longitude === null || seen.has(placeId)) continue;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) continue;
    seen.add(placeId);
    const classification = classifyPlaceTypes(types);
    places.push({ label, placeId, exact: classification.exact, named: classification.named, types, latitude, longitude });
  }
  const nextPage = typeof body.nextPageToken === 'string' && body.nextPageToken.trim().length > 0;
  return { places, complete: !nextPage };
}

function textSearchLabel(name: string, formatted: string): string {
  const locality = formatted.split(',').map((part) => part.trim()).find((part) => (
    /[A-Za-z]{3,}/.test(part) && !part.includes('+') && part.toLowerCase() !== name.toLowerCase()
  ));
  if (!name) return suggestionAddress(formatted);
  if (!locality || name.toLowerCase().includes(locality.toLowerCase())) return name;
  return `${name}, ${locality}`;
}

export type DispatchAreaDetails = {
  placeId: string;
  displayName: string;
  formattedAddress: string;
  latitude: number;
  longitude: number;
  types: string[];
};

export function readDispatchAreaDetails(body: unknown): DispatchAreaDetails | null {
  if (!isRecord(body)) return null;
  const placeId = typeof body.id === 'string' ? body.id.trim() : '';
  const displayName = isRecord(body.displayName) && typeof body.displayName.text === 'string'
    ? body.displayName.text.trim()
    : '';
  const formattedAddress = typeof body.formattedAddress === 'string' ? body.formattedAddress.trim() : '';
  const types = Array.isArray(body.types) ? body.types.filter((type): type is string => typeof type === 'string') : [];
  const location = isRecord(body.location) ? body.location : null;
  const latitude = location ? finite(location.latitude) : null;
  const longitude = location ? finite(location.longitude) : null;
  if (!isPlaceId(placeId) || !displayName || latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { placeId, displayName, formattedAddress, latitude, longitude, types };
}

export function readResolvedPlace(body: unknown): ResolvedPlace | null {
  if (!isRecord(body)) {
    return null;
  }
  const parts = readAddressParts(body.addressComponents);
  const formatted = typeof body.formattedAddress === 'string' ? suggestionAddress(body.formattedAddress.trim()) : '';
  const label = streetLabel(parts) || formatted;
  const location = isRecord(body.location) ? body.location : null;
  const latitude = location ? finite(location.latitude) : null;
  const longitude = location ? finite(location.longitude) : null;
  if (!label || latitude === null || longitude === null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return null;
  }
  return {
    label,
    latitude,
    longitude,
    ...(parts.suburb ? { suburb: parts.suburb } : {}),
    ...(parts.locality ? { locality: parts.locality } : {}),
  };
}

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const GEOCODE_STATUSES = new Set(['OK', 'ZERO_RESULTS', 'OVER_QUERY_LIMIT', 'REQUEST_DENIED', 'INVALID_REQUEST', 'UNKNOWN_ERROR']);

export type GeocodeAddressResult = {
  formatted_address: string;
  address_components: Array<{ long_name: string; short_name: string; types: string[] }>;
};

export function readGeocodeBody(body: unknown): { status: string; results: GeocodeAddressResult[] } {
  if (!isRecord(body) || typeof body.status !== 'string' || !GEOCODE_STATUSES.has(body.status)) {
    return { status: 'UNKNOWN_ERROR', results: [] };
  }
  if (body.status !== 'OK' || !Array.isArray(body.results)) {
    return { status: body.status, results: [] };
  }
  const results: GeocodeAddressResult[] = [];
  for (const item of body.results) {
    const parsed = readGeocodeResult(item);
    if (parsed) results.push(parsed);
  }
  return { status: results.length > 0 ? 'OK' : 'ZERO_RESULTS', results };
}

function readGeocodeResult(value: unknown): GeocodeAddressResult | null {
  if (!isRecord(value)) return null;
  const formatted = typeof value.formatted_address === 'string' ? value.formatted_address.trim() : '';
  const addressComponents: GeocodeAddressResult['address_components'] = [];
  if (Array.isArray(value.address_components)) {
    for (const component of value.address_components) {
      if (!isRecord(component)) continue;
      const types = Array.isArray(component.types)
        ? component.types.filter((type): type is string => typeof type === 'string' && type.trim().length > 0)
        : [];
      const longName = typeof component.long_name === 'string' ? component.long_name.trim() : '';
      const shortName = typeof component.short_name === 'string' ? component.short_name.trim() : '';
      if (!longName && !shortName) continue;
      addressComponents.push({ long_name: longName, short_name: shortName, types });
    }
  }
  if (!formatted && addressComponents.length === 0) return null;
  return { formatted_address: formatted, address_components: addressComponents };
}

export function readPlaceLocation(body: unknown): { latitude: number; longitude: number } | null {
  if (!isRecord(body) || !isRecord(body.location)) {
    return null;
  }
  const latitude = finite(body.location.latitude);
  const longitude = finite(body.location.longitude);
  if (latitude === null || longitude === null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return null;
  }
  return { latitude, longitude };
}

export class GooglePlacesClient {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async autocomplete(
    text: string,
    sessionToken: string,
    bias?: { latitude: number; longitude: number } | null,
    coverage: 'zimbabwe' | 'service-area' = 'service-area',
    primaryTypes?: readonly string[],
  ): Promise<PlaceSuggestion[]> {
    const regionCodes = coverage === 'zimbabwe' || serviceAreaMode() !== 'worldwide' ? ['zw'] : null;
    const response = await this.request(AUTOCOMPLETE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': this.key(),
        'X-Goog-FieldMask': AUTOCOMPLETE_FIELDS,
      },
      body: JSON.stringify(autocompleteBody(
        text,
        sessionToken,
        bias,
        regionCodes,
        primaryTypes,
      )),
    });
    const suggestions = readAutocompleteSuggestions(await response.json());
    logger.log(`Google Places autocomplete results=${suggestions.length}`);
    return suggestions;
  }

  async textSearch(
    text: string,
    bias?: { latitude: number; longitude: number } | null,
  ): Promise<{ places: Array<PlaceSuggestion & { latitude: number; longitude: number }>; complete: boolean }> {
    const regionCodes = serviceAreaMode() === 'zimbabwe' ? ['zw'] : null;
    const response = await this.request(TEXT_SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': this.key(),
        'X-Goog-FieldMask': TEXT_SEARCH_FIELDS,
      },
      body: JSON.stringify(textSearchBody(text, bias, regionCodes)),
    });
    const page = readTextSearchPlaces(await response.json());
    page.places = page.places.filter((place) => coordinateIsServable(place.latitude, place.longitude));
    logger.log(`Google Places text search results=${page.places.length} complete=${page.complete}`);
    return page;
  }

  async details(placeId: string, sessionToken: string): Promise<ResolvedPlace> {
    const url = new URL(`${DETAILS_URL}${encodeURIComponent(placeId)}`);
    url.searchParams.set('sessionToken', sessionToken);
    const response = await this.request(url, {
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': this.key(),
        'X-Goog-FieldMask': DETAILS_FIELDS,
      },
    });
    const place = readResolvedPlace(await response.json());
    if (!place) {
      throw new GooglePlacesRequestError(502);
    }
    return place;
  }

  async areaDetails(placeId: string): Promise<DispatchAreaDetails | null> {
    const url = new URL(`${DETAILS_URL}${encodeURIComponent(placeId)}`);
    const response = await this.request(url, {
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': this.key(),
        'X-Goog-FieldMask': AREA_DETAILS_FIELDS,
      },
    });
    return readDispatchAreaDetails(await response.json());
  }

  async location(placeId: string): Promise<{ latitude: number; longitude: number }> {
    if (!isPlaceId(placeId)) {
      throw new GooglePlacesRequestError(400);
    }
    const url = new URL(`${DETAILS_URL}${encodeURIComponent(placeId)}`);
    const response = await this.request(url, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache',
        'X-Goog-Api-Key': this.key(),
        'X-Goog-FieldMask': LOCATION_FIELDS,
      },
    });
    const point = readPlaceLocation(await response.json());
    if (!point) {
      throw new GooglePlacesRequestError(502);
    }
    logger.log('Google Places location refresh completed');
    return point;
  }

  async reverseGeocode(latitude: number, longitude: number, trace?: GpsTrace): Promise<{ status: string; results: GeocodeAddressResult[] }> {
    const url = new URL(GEOCODE_URL);
    url.searchParams.set('latlng', `${latitude},${longitude}`);
    url.searchParams.set('key', this.key());
    const response = await this.request(url, { method: 'GET', cache: 'no-store' });
    const raw: unknown = await response.json();
    const read = readGeocodeBody(raw);
    if (trace && isRecord(raw) && Array.isArray(raw.results)) {
      let returnedIndex = 0;
      const candidates = raw.results.map((item, index) => {
        if (!isRecord(item)) return { index, returnedIndex: null };
        const geometry = isRecord(item.geometry) ? item.geometry : {};
        const location = isRecord(geometry.location) ? geometry.location : {};
        return {
          index, returnedIndex: read.status === 'OK' && readGeocodeResult(item) ? returnedIndex++ : null,
          address: item.formatted_address, components: item.address_components, types: item.types,
          geometry, locationType: geometry.location_type, placeId: item.place_id, partialMatch: item.partial_match,
          distanceMetres: distanceMetres(latitude, longitude, location.lat, location.lng),
        };
      });
      record(trace, 'google', { latitude, longitude, status: read.status, candidates });
    }
    logger.log(`Google reverse geocode status=${read.status}`);
    return read;
  }

  private key(): string {
    const key = (this.apiKey || process.env.GOOGLE_MAPS_API_KEY || '').trim();
    if (!key) {
      logger.warn('Google Maps API key is not configured');
      throw new ServiceUnavailableException('Address search is unavailable.');
    }
    return key;
  }

  private async request(url: string | URL, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'Error';
      logger.warn(`Google Places request failed reason=${reason}`);
      throw new GooglePlacesRequestError(0);
    }
    if (!response.ok) {
      logger.warn(`Google Places request failed status=${response.status}`);
      throw new GooglePlacesRequestError(response.status);
    }
    return response;
  }
}

export function createGooglePlacesClient(): GooglePlacesClient {
  loadBackendEnv();
  return new GooglePlacesClient(process.env.GOOGLE_MAPS_API_KEY ?? '');
}

function readAddressParts(components: unknown): { suburb: string; locality: string; street: string } {
  const streetNumber = componentText(components, 'street_number');
  const route = componentText(components, 'route');
  const suburb = componentText(components, 'sublocality_level_1')
    || componentText(components, 'neighborhood')
    || componentText(components, 'sublocality');
  return {
    suburb,
    locality: componentText(components, 'locality'),
    street: [streetNumber, route].filter((part) => part.length > 0).join(' '),
  };
}

function streetLabel(parts: { suburb: string; locality: string; street: string }): string {
  const street = parts.street.trim();
  const suburb = parts.suburb.trim();
  const locality = parts.locality.trim();
  const area = suburb || locality;
  if (street && area && area.toLowerCase() !== street.toLowerCase()) {
    return `${street}, ${area}`;
  }
  return street || area;
}

function componentText(components: unknown, type: string): string {
  if (!Array.isArray(components)) {
    return '';
  }
  for (const component of components) {
    if (!isRecord(component) || !Array.isArray(component.types) || !component.types.includes(type)) {
      continue;
    }
    const text = typeof component.longText === 'string'
      ? component.longText.trim()
      : typeof component.shortText === 'string'
        ? component.shortText.trim()
        : '';
    if (text) {
      return text;
    }
  }
  return '';
}

function suggestionLabel(prediction: Record<string, unknown>): string {
  const full = nestedText(prediction.text);
  const structured = isRecord(prediction.structuredFormat) ? prediction.structuredFormat : null;
  const main = structured ? nestedText(structured.mainText) : '';
  const secondary = structured ? nestedText(structured.secondaryText) : '';
  if (main) {
    const area = areaFromSecondary(secondary, full);
    if (!area || area.toLowerCase() === main.toLowerCase()) return main;
    return `${main}, ${area}`;
  }
  return suggestionAddress(full);
}

function nestedText(value: unknown): string {
  if (!isRecord(value) || typeof value.text !== 'string') return '';
  return value.text.trim();
}

function areaFromSecondary(secondary: string, full: string): string {
  const country = addressParts(full).at(-1)?.toLowerCase() ?? '';
  const areas = addressParts(secondary).filter((part) => part.toLowerCase() !== country && !postalOnly(part));
  return localityName(areas[0] ?? '');
}

export function suggestionAddress(label: string): string {
  let parts = addressParts(label);
  if (parts.length > 1 && parts[parts.length - 1].toLowerCase() === 'zimbabwe') parts.pop();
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

function postalOnly(part: string): boolean {
  return /\d/.test(part) && !/[A-Za-z]{3,}/.test(part);
}

function addressParts(label: string): string[] {
  return label.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
}

function finite(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(numeric) ? numeric : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
