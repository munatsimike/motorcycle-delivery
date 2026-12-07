import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { autocompleteBody } from './google-places.js';
import { OUTSIDE_SERVICE_AREA } from './service-area.js';
import {
  confirmDispatchArea,
  coordinatesAgree,
  dispatchAreaCandidates,
  isDispatchAreaTypes,
  type DispatchAreaPlace,
} from './dispatch-area.js';

const MUFAKOSE: DispatchAreaPlace = {
  placeId: 'place-mufakose',
  displayName: 'Mufakose',
  formattedAddress: 'Mufakose, Harare, Zimbabwe',
  latitude: -17.883,
  longitude: 30.99,
  types: ['neighborhood', 'political'],
};

describe('confirmed pickup areas', () => {
  it('returns every recognised area and does not choose one', () => {
    const areas = dispatchAreaCandidates([
      { label: 'Mufakose', placeId: 'place-mufakose', types: ['neighborhood', 'political'] },
      { label: '12th Street', placeId: 'place-street', types: ['route'] },
      { label: 'Kuwadzana', placeId: 'place-kuwadzana', types: ['sublocality', 'political'] },
    ]);
    expect(areas).toEqual([
      { label: 'Mufakose', placeId: 'place-mufakose' },
      { label: 'Kuwadzana', placeId: 'place-kuwadzana' },
    ]);
    expect(areas).not.toHaveProperty('selected');
  });

  it('rejects a street, a province, a country, and an establishment', () => {
    expect(isDispatchAreaTypes(['locality', 'political'])).toBe(true);
    expect(isDispatchAreaTypes(['route', 'locality'])).toBe(false);
    expect(isDispatchAreaTypes(['administrative_area_level_1', 'political'])).toBe(false);
    expect(isDispatchAreaTypes(['country', 'political'])).toBe(false);
    expect(isDispatchAreaTypes(['school', 'point_of_interest'])).toBe(false);
  });

  it('keeps ordinary address autocomplete unrestricted', () => {
    expect(autocompleteBody('Samora', '11111111-1111-4111-8111-111111111111')).not.toHaveProperty('includedPrimaryTypes');
    expect(autocompleteBody(
      'Mufakose',
      '11111111-1111-4111-8111-111111111111',
      null,
      ['zw'],
      ['locality', 'neighborhood'],
    ).includedPrimaryTypes).toEqual(['locality', 'neighborhood']);
  });

  it('stores the Google area and rejects a moved coordinate', async () => {
    const confirmed = await confirmDispatchArea({
      placeId: 'place-mufakose',
      label: 'Mufakose',
      latitude: '-17.8834000',
      longitude: '30.9900000',
    }, async () => MUFAKOSE);
    expect(confirmed).toEqual({
      placeId: 'place-mufakose',
      label: 'Mufakose',
      latitude: '-17.8830000',
      longitude: '30.9900000',
    });
    expect(coordinatesAgree(-17.883, 30.99, -17.8, 30.99)).toBe(false);
    await expect(confirmDispatchArea({
      placeId: 'place-mufakose',
      label: 'Mufakose',
      latitude: '-17.8000000',
      longitude: '30.9900000',
    }, async () => MUFAKOSE)).rejects.toThrow('Enter a valid pickup area');
  });

  it('rejects an unconfirmed or unsupported place', async () => {
    await expect(confirmDispatchArea({
      placeId: 'place-mufakose',
      label: 'Harare',
      latitude: '-17.8830000',
      longitude: '30.9900000',
    }, async () => MUFAKOSE)).rejects.toThrow('Confirm the pickup area');
    await expect(confirmDispatchArea({
      placeId: 'place-street',
      label: 'Samora Machel Avenue',
      latitude: '-17.8292000',
      longitude: '31.0522000',
    }, async () => ({
      ...MUFAKOSE,
      placeId: 'place-street',
      displayName: 'Samora Machel Avenue',
      types: ['route'],
    }))).rejects.toThrow('Choose a suburb, neighbourhood, or locality');
    await expect(confirmDispatchArea({
      placeId: 'place-missing',
      label: 'Mufakose',
      latitude: '-17.8830000',
      longitude: '30.9900000',
    }, async () => null)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('follows Zimbabwe-only coverage and allows the same area worldwide', async () => {
    const amsterdam: DispatchAreaPlace = {
      placeId: 'place-amsterdam',
      displayName: 'Amsterdam',
      formattedAddress: 'Amsterdam, Netherlands',
      latitude: 52.3731,
      longitude: 4.8922,
      types: ['locality', 'political'],
    };
    const input = {
      placeId: 'place-amsterdam',
      label: 'Amsterdam',
      latitude: '52.3731000',
      longitude: '4.8922000',
    };
    const previous = process.env.SERVICE_AREA;
    delete process.env.SERVICE_AREA;
    try {
      await expect(confirmDispatchArea(input, async () => amsterdam)).resolves.toMatchObject({ label: 'Amsterdam' });
      process.env.SERVICE_AREA = 'zimbabwe';
      await expect(confirmDispatchArea(input, async () => amsterdam)).rejects.toThrow(OUTSIDE_SERVICE_AREA);
      await expect(confirmDispatchArea({
        placeId: 'place-mufakose',
        label: 'Mufakose',
        latitude: '-17.8830000',
        longitude: '30.9900000',
      }, async () => MUFAKOSE)).resolves.toMatchObject({ label: 'Mufakose' });
    } finally {
      if (previous === undefined) delete process.env.SERVICE_AREA;
      else process.env.SERVICE_AREA = previous;
    }
  });
});
