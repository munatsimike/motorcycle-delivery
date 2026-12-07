import { useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client';
import { ErrorMessage } from '../components/ErrorMessage';
import { deliveryErrorMessage } from '../deliveries/api';
import { createPlaceSessionToken } from './places';
import {
  acceptPickupArea,
  areaSuggestionsAfterBlur,
  PICKUP_AREA_PROMPT,
  type ConfirmedPickupArea,
  type PickupAreaSuggestion,
} from './pickupArea';

const SEARCH_DELAY_MS = 500;

export function PickupAreaField({
  confirmed,
  onConfirm,
  searchAreas,
  readArea,
}: {
  confirmed: ConfirmedPickupArea | null;
  onConfirm: (area: ConfirmedPickupArea | null) => void;
  searchAreas: (text: string, sessionToken: string, signal?: AbortSignal) => Promise<PickupAreaSuggestion[]>;
  readArea: (placeId: string, signal?: AbortSignal) => Promise<ConfirmedPickupArea | null>;
}) {
  const [text, setText] = useState(confirmed?.label ?? '');
  const [areas, setAreas] = useState<PickupAreaSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionToken = useRef(createPlaceSessionToken());
  const requestId = useRef(0);
  const lifetime = useRef(new AbortController());

  useEffect(() => () => lifetime.current.abort(), []);

  useEffect(() => {
    const query = text.trim();
    if (confirmed?.label === text || query.length < 3) {
      setAreas([]);
      setSearching(false);
      return undefined;
    }
    const request = requestId.current + 1;
    requestId.current = request;
    const timer = window.setTimeout(() => {
      setSearching(true);
      setError(null);
      void searchAreas(query, sessionToken.current, lifetime.current.signal).then((found) => {
        if (request !== requestId.current) return;
        setAreas(areaSuggestionsAfterBlur(true, found));
      }).catch((caught: unknown) => {
        if (request !== requestId.current || isDiscardedRequest(caught)) return;
        setAreas([]);
        setError(deliveryErrorMessage(caught, 'Address search is unavailable. Try again.'));
      }).finally(() => {
        if (request === requestId.current) setSearching(false);
      });
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [confirmed, searchAreas, text]);

  async function choose(choice: PickupAreaSuggestion) {
    const request = requestId.current + 1;
    requestId.current = request;
    setSearching(true);
    setError(null);
    try {
      const detail = await readArea(choice.placeId, lifetime.current.signal);
      if (request !== requestId.current) return;
      const accepted = acceptPickupArea(choice, detail);
      if (!accepted) {
        setError('Choose a suburb, neighbourhood, or locality.');
        return;
      }
      setAreas([]);
      setText(accepted.label);
      sessionToken.current = createPlaceSessionToken();
      onConfirm(accepted);
    } catch (caught) {
      if (isDiscardedRequest(caught)) return;
      setError(deliveryErrorMessage(caught, 'Address search is unavailable. Try again.'));
    } finally {
      if (request === requestId.current) setSearching(false);
    }
  }

  return (
    <div
      className="book-address"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setAreas((current) => areaSuggestionsAfterBlur(false, current));
      }}
    >
      <label className="field">
        Pickup area
        <span className="field-control">
          <input
            value={text}
            maxLength={120}
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={areas.length > 0}
            placeholder="Search for a suburb or neighbourhood"
            onChange={(event) => {
              const next = event.target.value;
              setText(next);
              if (confirmed) onConfirm(null);
            }}
          />
          {searching ? <p className="book-search-status" role="status">Searching</p> : null}
          {error ? <ErrorMessage>{error}</ErrorMessage> : null}
          {!confirmed && !error ? <p className="message message-info">{PICKUP_AREA_PROMPT}</p> : null}
          {confirmed ? <p className="book-search-status" role="status">Confirmed: {confirmed.label}</p> : null}
        </span>
      </label>
      {areas.length > 0 ? (
        <div className="book-suggestions">
          <ul role="listbox" aria-label="Pickup areas">
            {areas.map((area) => (
              <li key={area.placeId}>
                <button type="button" role="option" onPointerDown={(event) => event.preventDefault()} onClick={() => { void choose(area); }}>{area.label}</button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
