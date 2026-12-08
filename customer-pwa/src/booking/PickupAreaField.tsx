import { useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client';
import { ErrorMessage } from '../components/ErrorMessage';
import { deliveryErrorMessage } from '../deliveries/api';
import { createPlaceSessionToken } from './places';
import {
  acceptPickupArea,
  areaSuggestionsAfterBlur,
  canConfirmPickupArea,
  PICKUP_AREA_DIALOG_MESSAGE,
  PICKUP_AREA_DIALOG_TITLE,
  type ConfirmedPickupArea,
  type PickupAreaSuggestion,
} from './pickupArea';

const SEARCH_DELAY_MS = 500;

export function PickupAreaField({
  confirmed,
  onConfirm,
  searchAreas,
  readArea,
  autoFocus = false,
  label = 'Pickup area',
}: {
  confirmed: ConfirmedPickupArea | null;
  onConfirm: (area: ConfirmedPickupArea | null) => void;
  searchAreas: (text: string, sessionToken: string, signal?: AbortSignal) => Promise<PickupAreaSuggestion[]>;
  readArea: (placeId: string, signal?: AbortSignal) => Promise<ConfirmedPickupArea | null>;
  autoFocus?: boolean;
  label?: string;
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
        {label}
        <span className="field-control">
          <input
            value={text}
            maxLength={120}
            autoComplete="off"
            autoFocus={autoFocus}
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
        </span>
      </label>
      {areas.length > 0 ? (
        <div className="book-suggestions">
          <ul role="listbox" aria-label={`${label} suggestions`}>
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

export function PickupAreaDialog({
  className,
  side,
  onSkip,
  searchAreas,
  readArea,
  onCancel,
  onConfirm,
}: {
  className: string;
  side: 'pickup' | 'dropoff';
  onSkip?: () => void;
  searchAreas: (text: string, sessionToken: string, signal?: AbortSignal) => Promise<PickupAreaSuggestion[]>;
  readArea: (placeId: string, signal?: AbortSignal) => Promise<ConfirmedPickupArea | null>;
  onCancel: () => void;
  onConfirm: (area: ConfirmedPickupArea) => void;
}) {
  const [area, setArea] = useState<ConfirmedPickupArea | null>(null);
  const pickup = side === 'pickup';
  return (
    <div className={className} onClick={onCancel}>
      <div
        className="confirm-dialog book-pickup-area-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pickup-area-title"
        aria-describedby="pickup-area-copy"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="pickup-area-title">{pickup ? PICKUP_AREA_DIALOG_TITLE : 'Confirm drop-off area'}</h2>
        <p id="pickup-area-copy">{pickup ? PICKUP_AREA_DIALOG_MESSAGE : "We couldn't locate the exact drop-off address. Select its area to estimate the trip."}</p>
        <div className="book-fields book-pickup-area-fields">
          <PickupAreaField confirmed={area} onConfirm={setArea} searchAreas={searchAreas} readArea={readArea} label={pickup ? 'Pickup area' : 'Drop-off area'} autoFocus />
        </div>
        <div className="confirm-dialog-actions">
          <button type="button" className="confirm-keep confirm-dismiss" onClick={onCancel}>Cancel</button>
          {onSkip ? <button type="button" className="confirm-keep" onClick={onSkip}>Continue without an area</button> : null}
          <button
            type="button"
            className="confirm-accept"
            disabled={!canConfirmPickupArea(area)}
            onClick={() => { if (canConfirmPickupArea(area)) onConfirm(area); }}
          >
            Confirm and continue
          </button>
        </div>
      </div>
    </div>
  );
}
