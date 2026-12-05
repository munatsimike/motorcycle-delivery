import { applyManualPoint, applyResolvedStop, hasSelectedCoordinates, type StopDraft } from './draft.ts';
import {
  createPlaceSessionToken,
  placeSelectionStillCurrent,
  coordinateInZimbabwe,
  namedDestinationAgrees,
  resolvedAutomaticPlace,
  selectAutomaticPlace,
  selectedAddressLabel,
  suggestionAddress,
  typedAddressAgrees,
  type PlaceSuggestion,
  type ResolvedPlace,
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
        && namedDestinationAgrees(typed, namedLabel)
        && coordinateInZimbabwe(Number(place.latitude), Number(place.longitude));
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
    }
  } catch {
    if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  }
  const point = await input.geocode(typed);
  if (!stillCurrent(typed, input.addressNow)) return { status: 'stale' };
  if (!point) return { status: 'failed' };
  return { status: 'ready', stop: applyManualPoint(input.stop, point) };
}

function stillCurrent(typed: string, addressNow: () => string): boolean {
  return placeSelectionStillCurrent(1, 1, typed, addressNow());
}
