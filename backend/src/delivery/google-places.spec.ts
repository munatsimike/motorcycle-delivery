import { describe, expect, it } from 'vitest';

import {
  autocompleteBody,
  textSearchBody,
  GooglePlacesClient,
  isPlaceId,
  isSessionToken,
  classifyPlaceTypes,
  readAutocompleteSuggestions,
  readTextSearchPlaces,
  readGeocodeBody,
  readPlaceLocation,
  readResolvedPlace,
  suggestionAddress,
} from './google-places.js';
import { readSearchBias } from './places.service.js';

const TOKEN = '4f3b2a10-6c2d-4b1a-8f3e-9a1b2c3d4e5f';

describe('Google Places autocomplete', () => {
  it('searches worldwide and biases a provided point without a city centre', () => {
    const body = autocompleteBody('Budiriro', TOKEN, { latitude: -17.88, longitude: 30.93 });
    expect(body.includedRegionCodes).toBeUndefined();
    expect(autocompleteBody('Amsterdam', TOKEN, null, ['zw']).includedRegionCodes).toEqual(['zw']);
    expect(body.sessionToken).toBe(TOKEN);
    expect(body.locationBias).toEqual({
      circle: {
        center: { latitude: -17.88, longitude: 30.93 },
        radius: 50_000,
      },
    });
    expect(autocompleteBody('Budiriro', TOKEN, null).locationBias).toBeUndefined();
    expect(autocompleteBody('Amsterdam', TOKEN, null, null).includedRegionCodes).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('31.05');
  });

  it('reads streets, suburbs, and landmarks without expecting coordinates', () => {
    const suggestions = readAutocompleteSuggestions({
      suggestions: [
        {
          placePrediction: {
            placeId: 'ChIJstreet0001',
            text: { text: 'Samora Machel Avenue, Harare, Zimbabwe' },
            types: ['route'],
          },
        },
        {
          placePrediction: {
            placeId: 'ChIJsuburb0001',
            text: { text: 'Mufakose, Harare, Zimbabwe' },
            types: ['sublocality', 'political'],
          },
        },
        {
          placePrediction: {
            placeId: 'ChIJhouse00001',
            text: { text: '66 Mungongoma Road, Mufakose, Harare, Zimbabwe' },
            structuredFormat: {
              mainText: { text: '66 Mungongoma Road' },
              secondaryText: { text: 'Mufakose, Harare, Zimbabwe' },
            },
            types: ['street_address'],
          },
        },
        {
          placePrediction: {
            placeId: 'ChIJdamrak0001',
            text: { text: 'Damrak 1, 1012 LG Amsterdam, Netherlands' },
            structuredFormat: {
              mainText: { text: 'Damrak 1' },
              secondaryText: { text: '1012 LG Amsterdam, Netherlands' },
            },
            types: ['street_address'],
          },
        },
        { queryPrediction: { text: { text: 'Budiriro shops' } } },
      ],
    });
    expect(suggestions).toEqual([
      { label: 'Samora Machel Avenue, Harare', placeId: 'ChIJstreet0001', exact: true, named: false, types: ['route'] },
      { label: 'Mufakose, Harare', placeId: 'ChIJsuburb0001', exact: false, named: false, types: ['sublocality', 'political'] },
      { label: '66 Mungongoma Road, Mufakose', placeId: 'ChIJhouse00001', exact: true, named: false, types: ['street_address'] },
      { label: 'Damrak 1, Amsterdam', placeId: 'ChIJdamrak0001', exact: true, named: false, types: ['street_address'] },
    ]);
    expect(suggestionAddress('12 Samora Machel Avenue, Harare, Zimbabwe')).toBe('12 Samora Machel Avenue, Harare');
  });

  it('classifies named destinations without treating areas or generic places as exact', () => {
    expect(classifyPlaceTypes(['school', 'secondary_school', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['shopping_mall', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['store', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['restaurant', 'food', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['church', 'place_of_worship', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['hospital', 'health', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['gas_station', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['bus_station', 'transit_station', 'point_of_interest', 'establishment'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['school', 'premise'])).toEqual({ exact: false, named: true });
    expect(classifyPlaceTypes(['street_address'])).toEqual({ exact: true, named: false });
    expect(classifyPlaceTypes(['premise'])).toEqual({ exact: true, named: false });
    expect(classifyPlaceTypes(['point_of_interest', 'establishment'])).toEqual({ exact: false, named: false });
    expect(classifyPlaceTypes(['locality', 'political'])).toEqual({ exact: false, named: false });
    expect(classifyPlaceTypes(['sublocality', 'political'])).toEqual({ exact: false, named: false });
    expect(classifyPlaceTypes(['country', 'political'])).toEqual({ exact: false, named: false });
    expect(classifyPlaceTypes(['administrative_area_level_1', 'political'])).toEqual({ exact: false, named: false });
  });

  it('restricts delivery autocomplete to Zimbabwe without removing a proximity bias', async () => {
    let body = '';
    const client = new GooglePlacesClient('test-maps-key', async (_url, init) => {
      body = String(init?.body);
      return new Response(JSON.stringify({ suggestions: [] }));
    });
    await client.autocomplete('Mufakose High', TOKEN, { latitude: -17.88, longitude: 30.93 }, 'zimbabwe');
    expect(JSON.parse(body).includedRegionCodes).toEqual(['zw']);
    expect(JSON.parse(body).locationBias.circle.center).toEqual({ latitude: -17.88, longitude: 30.93 });
    await client.autocomplete('Amsterdam', TOKEN, null, 'service-area');
    expect(JSON.parse(body).includedRegionCodes).toBeUndefined();
    expect(textSearchBody('Damrak', null, null).regionCode).toBeUndefined();
    expect(textSearchBody('Damrak', null, null).includedRegionCodes).toBeUndefined();
    expect(textSearchBody('Mufakose High', { latitude: -17.88, longitude: 30.93 }, ['zw'])).toMatchObject({
      regionCode: 'ZW',
      locationBias: { circle: { center: { latitude: -17.88, longitude: 30.93 } } },
    });
    const previous = process.env.SERVICE_AREA;
    process.env.SERVICE_AREA = 'zimbabwe';
    try {
      await client.autocomplete('Amsterdam', TOKEN, null, 'service-area');
      expect(JSON.parse(body).includedRegionCodes).toEqual(['zw']);
    } finally {
      if (previous === undefined) delete process.env.SERVICE_AREA;
      else process.env.SERVICE_AREA = previous;
    }
  });

  it('keeps foreign text-search places worldwide and removes them in Zimbabwe coverage', async () => {
    const payload = {
      places: [
        {
          id: 'ChIJdamrak0001',
          displayName: { text: 'Damrak' },
          formattedAddress: 'Amsterdam, Netherlands',
          types: ['school'],
          location: { latitude: 52.3731, longitude: 4.8922 },
        },
        {
          id: 'ChIJharare0001',
          displayName: { text: 'Mufakose 1' },
          formattedAddress: 'Harare, Zimbabwe',
          types: ['school'],
          location: { latitude: -17.8733, longitude: 30.9299 },
        },
      ],
    };
    const client = new GooglePlacesClient('test-maps-key', async () => new Response(JSON.stringify(payload)));
    const worldwide = await client.textSearch('school');
    expect(worldwide.places.map((place) => place.placeId)).toEqual(['ChIJdamrak0001', 'ChIJharare0001']);
    const previous = process.env.SERVICE_AREA;
    process.env.SERVICE_AREA = 'zimbabwe';
    try {
      const limited = await client.textSearch('school');
      expect(limited.places.map((place) => place.placeId)).toEqual(['ChIJharare0001']);
    } finally {
      if (previous === undefined) delete process.env.SERVICE_AREA;
      else process.env.SERVICE_AREA = previous;
    }
  });

  it('reads a Zimbabwe text search without a second place details call', () => {
    const places = readTextSearchPlaces({
      places: [
        {
          id: 'ChIJyXDmzjqnMRkRWP_MeXL9Y2E',
          displayName: { text: 'Mufakose 1' },
          formattedAddress: '4WGH+MX2, Harare',
          types: ['secondary_school', 'school', 'point_of_interest', 'establishment'],
          location: { latitude: -17.8733577, longitude: 30.9299016 },
        },
        {
          id: 'ChIJyXDmzjqnMRkRWP_MeXL9Y2E',
          displayName: { text: 'Mufakose 1 duplicate' },
          formattedAddress: 'Harare',
          types: ['school'],
          location: { latitude: -17.87, longitude: 30.93 },
        },
      ],
    });
    expect(places).toEqual({
      complete: true,
      places: [{
        label: 'Mufakose 1, Harare',
        placeId: 'ChIJyXDmzjqnMRkRWP_MeXL9Y2E',
        exact: false,
        named: true,
        types: ['secondary_school', 'school', 'point_of_interest', 'establishment'],
        latitude: -17.8733577,
        longitude: 30.9299016,
      }],
    });
    expect(readTextSearchPlaces({
      nextPageToken: 'more-places',
      places: [{
        id: 'ChIJyXDmzjqnMRkRWP_MeXL9Y2E',
        displayName: { text: 'Mufakose 1' },
        formattedAddress: 'Harare',
        types: ['school'],
        location: { latitude: -17.8733577, longitude: 30.9299016 },
      }],
    }).complete).toBe(false);
  });

  it('reads coordinates only from place details', () => {
    expect(readResolvedPlace({
      id: 'ChIJstreet0001',
      formattedAddress: '66 Mungongoma Road, Mufakose, Harare, Zimbabwe',
      location: { latitude: -17.89, longitude: 30.96 },
    })).toEqual({
      label: '66 Mungongoma Road, Mufakose',
      latitude: -17.89,
      longitude: 30.96,
    });
    expect(readResolvedPlace({
      id: 'ChIJmungongoma',
      formattedAddress: 'Mungongoma Rd, Harare, Zimbabwe',
      location: { latitude: -17.89, longitude: 30.96 },
      addressComponents: [
        { longText: 'Mungongoma Road', types: ['route'] },
        { longText: 'Mufakose', types: ['sublocality_level_1', 'sublocality', 'political'] },
        { longText: 'Harare', types: ['locality', 'political'] },
        { longText: 'Zimbabwe', types: ['country', 'political'] },
      ],
    })).toEqual({
      label: 'Mungongoma Road, Mufakose',
      latitude: -17.89,
      longitude: 30.96,
      suburb: 'Mufakose',
      locality: 'Harare',
    });
    expect(readResolvedPlace({
      formattedAddress: 'Galloway Rd, Norton, Zimbabwe',
      location: { latitude: -17.88, longitude: 30.7 },
      addressComponents: [
        { longText: '208', types: ['street_number'] },
        { longText: 'Galloway Road', types: ['route'] },
        { longText: 'Norton', types: ['locality', 'political'] },
      ],
    })).toMatchObject({ label: '208 Galloway Road, Norton', locality: 'Norton' });
    expect(readResolvedPlace({ formattedAddress: 'Mufakose, Harare' })).toBeNull();
    expect(isSessionToken(TOKEN)).toBe(true);
    expect(isSessionToken('not-a-token')).toBe(false);
    expect(isPlaceId('ChIJstreet0001')).toBe(true);
    expect(readSearchBias('-17.88', '30.93')).toEqual({ latitude: -17.88, longitude: 30.93 });
    expect(readSearchBias('south', '30.93')).toBeNull();
  });

  it('refreshes a place location without putting the API key in the URL', async () => {
    const key = 'test-maps-key';
    let requested = '';
    let fieldMask = '';
    let cacheMode = '';
    let cacheHeader = '';
    const client = new GooglePlacesClient(key, async (url, init) => {
      requested = String(url);
      fieldMask = new Headers(init?.headers).get('X-Goog-FieldMask') ?? '';
      cacheMode = init?.cache ?? '';
      cacheHeader = new Headers(init?.headers).get('Cache-Control') ?? '';
      return new Response(JSON.stringify({ location: { latitude: -17.89, longitude: 30.96 } }));
    });
    expect(await client.location('ChIJstreet0001')).toEqual({ latitude: -17.89, longitude: 30.96 });
    expect(requested).not.toContain(key);
    expect(requested).not.toContain('sessionToken');
    expect(requested).not.toContain('-17.8292123');
    expect(fieldMask).toBe('location');
    expect(cacheMode).toBe('no-store');
    expect(cacheHeader).toBe('no-cache');
    expect(readPlaceLocation({ location: { latitude: 91, longitude: 0 } })).toBeNull();
  });

  it('keeps only the address from a reverse geocode response', async () => {
    let requested = '';
    const client = new GooglePlacesClient('test-maps-key', async (url) => {
      requested = String(url);
      return new Response(JSON.stringify({
        status: 'REQUEST_DENIED',
        error_message: 'Request received from IP address 2001:db8::1',
        results: [{ formatted_address: 'Hidden', geometry: { location: { lat: 52.37, lng: 4.89 } } }],
      }));
    });
    const denied = await client.reverseGeocode(52.37, 4.89);
    expect(denied).toEqual({ status: 'REQUEST_DENIED', results: [] });
    expect(JSON.stringify(denied)).not.toContain('2001:db8');
    expect(requested).toContain('latlng=');
    expect(readGeocodeBody({
      status: 'OK',
      results: [{
        formatted_address: 'Damrak 1, Amsterdam, Netherlands',
        address_components: [{ long_name: 'Damrak', short_name: 'Damrak', types: ['route'] }],
        geometry: { location: { lat: 52.37, lng: 4.89 } },
      }],
    })).toEqual({
      status: 'OK',
      results: [{
        formatted_address: 'Damrak 1, Amsterdam, Netherlands',
        address_components: [{ long_name: 'Damrak', short_name: 'Damrak', types: ['route'] }],
      }],
    });
  });
});
