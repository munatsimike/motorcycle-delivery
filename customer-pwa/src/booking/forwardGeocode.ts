import { mapsBrowserKey } from '../config/env';
import { serviceAreaReady } from '../config/serviceArea.ts';
import { loadGoogleMaps } from '../home/googleMap';
import { AddressLookupUnavailable } from './resolveTypedAddress';
import { selectManualGeocode, serviceAreaMode, type ManualGeocodeCandidate } from './places';

type LatLng = { lat: () => number; lng: () => number };

type ForwardResult = {
  formatted_address?: string;
  types?: string[];
  partial_match?: boolean;
  geometry?: {
    location?: LatLng;
    location_type?: string;
    viewport?: { getNorthEast: () => LatLng; getSouthWest: () => LatLng };
  };
};

type ForwardGeocoder = {
  geocode: (
    request: { address: string; componentRestrictions?: { country: string } },
    callback: (results: ForwardResult[] | null, status: string) => void,
  ) => void;
};

export async function geocodeManualAddress(address: string): Promise<{ latitude: string; longitude: string } | null> {
  await serviceAreaReady();
  const text = address.trim();
  if (text.length < 3) return null;
  let results: ForwardResult[] | null = null;
  try {
    await loadGoogleMaps(mapsBrowserKey());
    const Geocoder = (window as Window & { google?: { maps?: { Geocoder?: new () => ForwardGeocoder } } }).google?.maps?.Geocoder;
    if (!Geocoder) throw new AddressLookupUnavailable();
    results = await new Promise<ForwardResult[] | null>((resolve, reject) => {
      const request = serviceAreaMode() === 'zimbabwe'
        ? { address: text, componentRestrictions: { country: 'zw' } }
        : { address: text };
      new Geocoder().geocode(request, (found, status) => {
        if (status === 'OK') resolve(found ?? []);
        else if (status === 'ZERO_RESULTS' || status === 'INVALID_REQUEST') resolve(null);
        else reject(new AddressLookupUnavailable());
      });
    });
  } catch (error) {
    if (error instanceof AddressLookupUnavailable) throw error;
    throw new AddressLookupUnavailable();
  }
  if (!results) return null;
  return selectManualGeocode(results.flatMap(manualGeocodeCandidate), text);
}

function manualGeocodeCandidate(result: ForwardResult): ManualGeocodeCandidate[] {
  const location = result.geometry?.location;
  const latitude = location?.lat();
  const longitude = location?.lng();
  if (latitude === undefined || longitude === undefined || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  const northEast = result.geometry?.viewport?.getNorthEast();
  const southWest = result.geometry?.viewport?.getSouthWest();
  return [{
    latitude,
    longitude,
    locationType: result.geometry?.location_type ?? '',
    partialMatch: result.partial_match === true,
    formattedAddress: result.formatted_address,
    types: result.types,
    north: northEast?.lat(),
    east: northEast?.lng(),
    south: southWest?.lat(),
    west: southWest?.lng(),
  }];
}
