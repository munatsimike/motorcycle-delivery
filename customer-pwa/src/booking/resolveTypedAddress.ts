import { ApiError } from '../api/client.ts';
import { serviceAreaReady } from '../config/serviceArea.ts';
import { applyManualPoint, applyResolvedStop, hasSelectedCoordinates, type StopDraft } from './draft.ts';
import {
  createPlaceSessionToken,
  placeSelectionStillCurrent,
  coordinateInsideCoverage,
  chooseNamedDestinations,
  namedDestinationAgrees,
  resolvedAutomaticPlace,
  selectAutomaticPlace,
  selectedAddressLabel,
  suggestionAddress,
  typedAddressAgrees,
  type PlaceSuggestion,
  type ResolvedPlace,
  type TextSearchPage,
} from './places.ts';

export type TypedAddressResolution =
  | { status: 'ready'; stop: StopDraft }
  | { status: 'stale' }
  | { status: 'failed' }
  | { status: 'unavailable'; reason: 'authentication' | 'unavailable' };

export class AddressLookupUnavailable extends Error {
  constructor(message = 'Address search is unavailable. Try again.') {
    super(message);
    this.name = 'AddressLookupUnavailable';
  }
}

export function classifyAddressLookupError(error: unknown): 'authentication' | 'unavailable' | null {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return 'authentication';
    if (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500) return 'unavailable';
    return null;
  }
  if (error instanceof AddressLookupUnavailable) return 'unavailable';
  if (error instanceof TypeError) return 'unavailable';
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (message.includes('sign in')) return 'authentication';
  if (message.includes('unavailable') || message.includes('network') || message.includes('failed to fetch')) return 'unavailable';
  return null;
}

export type AddressResolutionGate = { current: Promise<TypedAddressResolution> | null };

type ResolveTypedAddressInput = {
  stop: StopDraft;
  addressNow: () => string;
  search: (text: string, sessionToken: string) => Promise<PlaceSuggestion[]>;
  resolve: (placeId: string, sessionToken: string) => Promise<ResolvedPlace>;
  textSearch?: (text: string) => Promise<TextSearchPage>;
  geocode: (address: string) => Promise<{ latitude: string; longitude: string } | null>;
};

export function resolveTypedAddressOnce(
  gate: AddressResolutionGate,
  input: ResolveTypedAddressInput,
): Promise<TypedAddressResolution> {
  if (gate.current) return gate.current;
  let flight: Promise<TypedAddressResolution>;
  flight = resolveTypedAddress(input).finally(() => {
    if (gate.current === flight) gate.current = null;
  });
  gate.current = flight;
  return flight;
}

export async function resolveTypedAddress(input: ResolveTypedAddressInput): Promise<TypedAddressResolution> {
  await serviceAreaReady();
  const typed = input.stop.address;
  if (hasSelectedCoordinates(input.stop)) return { status: 'ready', stop: input.stop };
  if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  const sessionToken = createPlaceSessionToken();
  let textSearchStarted = false;
  let definiteMiss = false;
  let unavailable: 'authentication' | 'unavailable' | null = null;
  const note = (error: unknown) => {
    const kind = classifyAddressLookupError(error);
    if (kind === 'authentication') unavailable = 'authentication';
    else if (kind && unavailable == null) unavailable = kind;
  };
  const searchTextOnce = async (): Promise<TypedAddressResolution | null> => {
    if (textSearchStarted || !input.textSearch) return null;
    textSearchStarted = true;
    try {
      const searched = await namedTextSearch(input, typed);
      definiteMiss = true;
      return searched;
    } catch (error) {
      if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
      note(error);
      return null;
    }
  };
  try {
    const suggestions = await input.search(typed.trim(), sessionToken);
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
    definiteMiss = true;
    const choice = selectAutomaticPlace(suggestions, typed);
    if (choice.status === 'ambiguous') return { status: 'failed' };
    if (choice.status === 'resolve') {
      try {
        const place = await input.resolve(choice.suggestion.placeId, sessionToken);
        if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
        const namedLabel = suggestionAddress(choice.suggestion.label);
        const named = choice.suggestion.named === true
          && namedDestinationAgrees(typed, namedLabel, choice.suggestion.types ?? [])
          && coordinateInsideCoverage(Number(place.latitude), Number(place.longitude));
        if (named || resolvedAutomaticPlace(typed, place)) {
          const formatted = selectedAddressLabel(choice.suggestion.label, place, choice.suggestion.named === true);
          return {
            status: 'ready',
            stop: applyResolvedStop(input.stop, {
              label: named ? namedLabel : typedAddressAgrees(typed, formatted) ? formatted : place.label,
              latitude: place.latitude,
              longitude: place.longitude,
              provider: 'google_places',
              placeId: choice.suggestion.placeId,
              precision: 'exact',
            }),
          };
        }
      } catch (error) {
        if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
        note(error);
        const searched = await searchTextOnce();
        if (searched) return searched;
      }
    } else {
      const searched = await searchTextOnce();
      if (searched) return searched;
    }
  } catch (error) {
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
    note(error);
    const searched = await searchTextOnce();
    if (searched) return searched;
  }
  try {
    const point = await input.geocode(typed);
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
    definiteMiss = true;
    if (point) return { status: 'ready', stop: applyManualPoint(input.stop, point) };
  } catch (error) {
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
    note(error);
  }
  if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  if (unavailable === 'authentication') return { status: 'unavailable', reason: 'authentication' };
  if (definiteMiss) return { status: 'failed' };
  if (unavailable) return { status: 'unavailable', reason: unavailable };
  return { status: 'failed' };
}

async function namedTextSearch(
  input: ResolveTypedAddressInput,
  typed: string,
): Promise<TypedAddressResolution | null> {
  if (!input.textSearch) return null;
  const page = await input.textSearch(typed.trim());
  if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  const choice = chooseNamedDestinations(page.places, typed, { complete: page.complete });
  if (choice.status === 'ambiguous') return { status: 'failed' };
  if (choice.status !== 'resolve') return null;
  const latitude = Number(choice.place.latitude);
  const longitude = Number(choice.place.longitude);
  if (!coordinateInsideCoverage(latitude, longitude)) return null;
  return {
    status: 'ready',
    stop: applyResolvedStop(input.stop, {
      label: suggestionAddress(choice.place.label),
      latitude: choice.place.latitude,
      longitude: choice.place.longitude,
      provider: 'google_places',
      placeId: choice.place.placeId ?? '',
      precision: 'exact',
    }),
  };
}

function stillCurrent(typed: string, addressNow: () => string): boolean {
  return placeSelectionStillCurrent(1, 1, typed, addressNow());
}
