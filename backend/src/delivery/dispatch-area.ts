import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { GooglePlacesRequestError, createGooglePlacesClient } from './google-places.js';
import { normalizedAddressKey } from './manual-price.js';
import { assertServiceCoordinates } from './service-area.js';

export const DISPATCH_AREA = Symbol('DISPATCH_AREA');
export const DISPATCH_AREA_PRIMARY_TYPES = [
  'locality',
  'sublocality',
  'neighborhood',
  'sublocality_level_1',
  'sublocality_level_2',
] as const;
const AREA_TYPES = new Set<string>(DISPATCH_AREA_PRIMARY_TYPES);
const REJECTED_TYPES = new Set([
  'country',
  'administrative_area_level_1',
  'administrative_area_level_2',
  'street_address',
  'route',
  'premise',
  'subpremise',
  'street_number',
  'postal_code',
  'school',
  'store',
  'shopping_mall',
  'hospital',
  'restaurant',
  'lodging',
  'airport',
  'park',
  'establishment',
]);
const AGREEMENT_METRES = 100;

export type DispatchAreaPlace = {
  placeId: string;
  displayName: string;
  formattedAddress: string;
  latitude: number;
  longitude: number;
  types: string[];
};

export type DispatchAreaInput = {
  placeId: string;
  label: string;
  latitude: string;
  longitude: string;
};

export type ConfirmedDispatchArea = {
  placeId: string;
  label: string;
  latitude: string;
  longitude: string;
};

export type DispatchAreaLookup = {
  confirm(input: DispatchAreaInput): Promise<ConfirmedDispatchArea>;
};

export function isDispatchAreaTypes(types: readonly string[]): boolean {
  return types.some((type) => AREA_TYPES.has(type)) && !types.some((type) => REJECTED_TYPES.has(type));
}

export function dispatchAreaCandidates(
  suggestions: readonly { label: string; placeId: string; types: readonly string[] }[],
): Array<{ label: string; placeId: string }> {
  return suggestions.flatMap((item) => (
    isDispatchAreaTypes(item.types) ? [{ label: item.label, placeId: item.placeId }] : []
  ));
}

export function coordinatesAgree(
  latitude: number,
  longitude: number,
  otherLatitude: number,
  otherLongitude: number,
  limitMetres = AGREEMENT_METRES,
): boolean {
  return metresBetween(latitude, longitude, otherLatitude, otherLongitude) <= limitMetres;
}

export async function confirmDispatchArea(
  input: DispatchAreaInput,
  load: (placeId: string) => Promise<DispatchAreaPlace | null>,
): Promise<ConfirmedDispatchArea> {
  const place = await load(input.placeId);
  if (!place || place.placeId !== input.placeId || !isDispatchAreaTypes(place.types)) {
    throw new BadRequestException('Choose a suburb, neighbourhood, or locality');
  }
  if (!labelsAgree(input.label, place)) {
    throw new BadRequestException('Confirm the pickup area');
  }
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  if (!coordinatesAgree(place.latitude, place.longitude, latitude, longitude)) {
    throw new BadRequestException('Enter a valid pickup area');
  }
  const storedLatitude = place.latitude.toFixed(7);
  const storedLongitude = place.longitude.toFixed(7);
  assertServiceCoordinates(storedLatitude, storedLongitude);
  const label = place.displayName.trim();
  if (label.length < 1 || label.length > 120) {
    throw new BadRequestException('Choose a suburb, neighbourhood, or locality');
  }
  return { placeId: place.placeId, label, latitude: storedLatitude, longitude: storedLongitude };
}

export function createDispatchAreaLookup(
  load: (placeId: string) => Promise<DispatchAreaPlace | null> = loadGoogleDispatchArea,
): DispatchAreaLookup {
  return {
    async confirm(input) {
      try {
        return await confirmDispatchArea(input, load);
      } catch (error) {
        if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) {
          throw error;
        }
        throw new ServiceUnavailableException('Address search is unavailable.');
      }
    },
  };
}

async function loadGoogleDispatchArea(placeId: string): Promise<DispatchAreaPlace | null> {
  try {
    return await createGooglePlacesClient().areaDetails(placeId);
  } catch (error) {
    if (error instanceof GooglePlacesRequestError && (error.status === 400 || error.status === 404)) {
      return null;
    }
    throw error;
  }
}

function labelsAgree(submitted: string, place: Pick<DispatchAreaPlace, 'displayName' | 'formattedAddress'>): boolean {
  const submittedKey = normalizedAddressKey(submitted);
  const nameKey = normalizedAddressKey(place.displayName);
  const formattedKey = normalizedAddressKey(place.formattedAddress);
  if (!submittedKey) return false;
  if (submittedKey === nameKey || submittedKey === formattedKey) return true;
  return place.formattedAddress.trim().toLowerCase().startsWith(`${submitted.trim().toLowerCase()},`);
}

function metresBetween(latitude: number, longitude: number, otherLatitude: number, otherLongitude: number): number {
  const earthMetres = 6_371_000;
  const fromLatitude = latitude * Math.PI / 180;
  const toLatitude = otherLatitude * Math.PI / 180;
  const latitudeDelta = (otherLatitude - latitude) * Math.PI / 180;
  const longitudeDelta = (otherLongitude - longitude) * Math.PI / 180;
  const chord = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthMetres * Math.asin(Math.min(1, Math.sqrt(chord)));
}
