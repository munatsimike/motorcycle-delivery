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
  | { status: 'failed' };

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
  const typed = input.stop.address;
  if (hasSelectedCoordinates(input.stop)) return { status: 'ready', stop: input.stop };
  if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  const sessionToken = createPlaceSessionToken();
  let textSearchStarted = false;
  const searchTextOnce = async (): Promise<TypedAddressResolution | null> => {
    if (textSearchStarted) return null;
    textSearchStarted = true;
    try {
      return await namedTextSearch(input, typed);
    } catch {
      return stillCurrent(typed, input.addressNow) ? null : { status: 'stale' };
    }
  };
  try {
    const suggestions = await input.search(typed.trim(), sessionToken);
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
    const choice = selectAutomaticPlace(suggestions, typed);
    if (choice.status === 'ambiguous') return { status: 'failed' };
    if (choice.status === 'resolve') {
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
    } else {
      const searched = await searchTextOnce();
      if (searched) return searched;
    }
  } catch {
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
    const searched = await searchTextOnce();
    if (searched) return searched;
  }
  const point = await input.geocode(typed);
  if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  if (!point) return { status: 'failed' };
  return { status: 'ready', stop: applyManualPoint(input.stop, point) };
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
