import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createGeoapifyClient, GeoapifyRequestError, sampleRoadLine, type RouteManeuver } from './geoapify.js';
import { DISPATCH_AREA_PRIMARY_TYPES, dispatchAreaCandidates, isDispatchAreaTypes } from './dispatch-area.js';
import {
  createGooglePlacesClient,
  GooglePlacesRequestError,
  isPlaceId,
  isSessionToken,
  type GeocodeAddressResult,
  type PlaceSuggestion,
  type ResolvedPlace,
} from './google-places.js';
import { manualPriceBookingsEnabled } from './manual-price.js';
import { assertServiceCoordinates } from './service-area.js';

@Injectable()
export class PlacesService {
  private readonly geoapify = createGeoapifyClient();
  private readonly googlePlaces = createGooglePlacesClient();

  async search(
    text: string,
    bias?: { latitude: number; longitude: number } | null,
    sessionToken?: string,
    coverage: 'zimbabwe' | 'service-area' = 'service-area',
  ): Promise<{ suggestions: PlaceSuggestion[] }> {
    const query = text.trim();
    if (query.length < 3 || query.length > 120) {
      throw new BadRequestException('Enter at least 3 characters.');
    }
    if (!sessionToken || !isSessionToken(sessionToken)) {
      throw new BadRequestException('Enter a valid address search.');
    }
    try {
      return { suggestions: await this.googlePlaces.autocomplete(query, sessionToken, bias, coverage) };
    } catch (error) {
      throw placesFailure(error);
    }
  }

  async textSearch(
    text: string,
    bias?: { latitude: number; longitude: number } | null,
  ): Promise<{ places: Array<PlaceSuggestion & { latitude: number; longitude: number }>; complete: boolean }> {
    const query = text.trim();
    if (query.length < 3 || query.length > 120) {
      throw new BadRequestException('Enter at least 3 characters.');
    }
    try {
      return await this.googlePlaces.textSearch(query, bias);
    } catch (error) {
      throw placesFailure(error);
    }
  }

  async searchAreas(
    text: string,
    bias?: { latitude: number; longitude: number } | null,
    sessionToken?: string,
  ): Promise<{ areas: Array<{ label: string; placeId: string }> }> {
    this.requireManualAreas();
    const query = text.trim();
    if (query.length < 3 || query.length > 120) {
      throw new BadRequestException('Enter at least 3 characters.');
    }
    if (!sessionToken || !isSessionToken(sessionToken)) {
      throw new BadRequestException('Enter a valid address search.');
    }
    try {
      const suggestions = await this.googlePlaces.autocomplete(
        query,
        sessionToken,
        bias,
        'service-area',
        DISPATCH_AREA_PRIMARY_TYPES,
      );
      return { areas: dispatchAreaCandidates(suggestions) };
    } catch (error) {
      throw placesFailure(error);
    }
  }

  async area(placeId: string): Promise<{ label: string; placeId: string; latitude: number; longitude: number }> {
    this.requireManualAreas();
    if (!isPlaceId(placeId)) {
      throw new BadRequestException('Confirm the pickup area');
    }
    try {
      const place = await this.googlePlaces.areaDetails(placeId);
      if (!place || !isDispatchAreaTypes(place.types)) {
        throw new BadRequestException('Choose a suburb, neighbourhood, or locality');
      }
      assertServiceCoordinates(place.latitude.toFixed(7), place.longitude.toFixed(7));
      return {
        label: place.displayName,
        placeId: place.placeId,
        latitude: place.latitude,
        longitude: place.longitude,
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw placesFailure(error);
    }
  }

  async place(placeId: string, sessionToken: string): Promise<ResolvedPlace> {
    if (!isPlaceId(placeId) || !isSessionToken(sessionToken)) {
      throw new BadRequestException('Enter a valid address search.');
    }
    try {
      return await this.googlePlaces.details(placeId, sessionToken);
    } catch (error) {
      throw placesFailure(error);
    }
  }

  async reverse(latitude: number, longitude: number, trace?: import('./gps-diagnostics.js').GpsTrace): Promise<{ status: string; results: GeocodeAddressResult[] }> {
    assertCoordinate(latitude, 90);
    assertCoordinate(longitude, 180);
    try {
      return await this.googlePlaces.reverseGeocode(latitude, longitude, trace);
    } catch (error) {
      throw placesFailure(error);
    }
  }

  async pointMap(latitude: number, longitude: number): Promise<Uint8Array> {
    assertCoordinate(latitude, 90);
    assertCoordinate(longitude, 180);
    try {
      return await this.geoapify.pointMap(latitude, longitude);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new ServiceUnavailableException('The map preview is unavailable.');
    }
  }

  async deliveryRoute(
    pickupLatitude: number,
    pickupLongitude: number,
    dropoffLatitude: number,
    dropoffLongitude: number,
  ): Promise<{
    line: Array<{ latitude: number; longitude: number }>;
    path?: Array<{ latitude: number; longitude: number }>;
    steps?: RouteManeuver[];
    metres?: number;
    seconds?: number | null;
  }> {
    assertCoordinate(pickupLatitude, 90);
    assertCoordinate(pickupLongitude, 180);
    assertCoordinate(dropoffLatitude, 90);
    assertCoordinate(dropoffLongitude, 180);
    try {
      const road = await this.geoapify.route(pickupLatitude, pickupLongitude, dropoffLatitude, dropoffLongitude);
      const path = road.line.flatMap(([longitude, latitude]) => (
        Number.isFinite(latitude) && Number.isFinite(longitude) ? [{ latitude, longitude }] : []
      ));
      const line = sampleRoadLine(road.line, 40).flatMap(([longitude, latitude]) => (
        Number.isFinite(latitude) && Number.isFinite(longitude) ? [{ latitude, longitude }] : []
      ));
      return line.length > 1 ? { line, path, steps: road.steps, metres: road.metres, seconds: road.seconds } : { line: [] };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      return { line: [] };
    }
  }

  async deliveryMap(
    pickupLatitude: number,
    pickupLongitude: number,
    dropoffLatitude: number,
    dropoffLongitude: number,
  ): Promise<Uint8Array> {
    assertCoordinate(pickupLatitude, 90);
    assertCoordinate(pickupLongitude, 180);
    assertCoordinate(dropoffLatitude, 90);
    assertCoordinate(dropoffLongitude, 180);
    let line: Array<[number, number]> = [];
    try {
      line = (await this.geoapify.route(pickupLatitude, pickupLongitude, dropoffLatitude, dropoffLongitude)).line;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
    }
    try {
      return await this.geoapify.staticMap(
        pickupLatitude,
        pickupLongitude,
        dropoffLatitude,
        dropoffLongitude,
        line,
      );
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new ServiceUnavailableException('The map preview is unavailable.');
    }
  }

  private requireManualAreas(): void {
    if (!manualPriceBookingsEnabled()) {
      throw new BadRequestException('Manual-price bookings are not available');
    }
  }
}

function placesFailure(error: unknown): ServiceUnavailableException {
  if (error instanceof ServiceUnavailableException) {
    return error;
  }
  if (
    (error instanceof GeoapifyRequestError || error instanceof GooglePlacesRequestError)
    && (error.status === 401 || error.status === 403)
  ) {
    return new ServiceUnavailableException('Address search was rejected.');
  }
  return new ServiceUnavailableException('Address suggestions are unavailable.');
}

export function readSearchBias(
  latitude: unknown,
  longitude: unknown,
): { latitude: number; longitude: number } | null {
  if (typeof latitude !== 'string' || typeof longitude !== 'string' || !latitude.trim() || !longitude.trim()) {
    return null;
  }
  const parsedLatitude = Number(latitude);
  const parsedLongitude = Number(longitude);
  if (
    !Number.isFinite(parsedLatitude)
    || !Number.isFinite(parsedLongitude)
    || parsedLatitude < -90
    || parsedLatitude > 90
    || parsedLongitude < -180
    || parsedLongitude > 180
  ) {
    return null;
  }
  return { latitude: parsedLatitude, longitude: parsedLongitude };
}

function assertCoordinate(value: number, limit: number) {
  if (!Number.isFinite(value) || value < -limit || value > limit) {
    throw new BadRequestException('Enter a valid location.');
  }
}
