import { useEffect, useId, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client';
import { AddressAvatar } from './AddressAvatar';
import { AddressSearchField, AddressSearchToggle } from './AddressSearchField';
import { AddressTypeFilter, type AddressTypeChoice } from './AddressTypeFilter';
import { filterSavedAddresses, placesAutocompleteSignature, savedAddressLabel, skipsPlacesLookup, type SavedAddress } from './savedAddress';
import { ErrorMessage } from '../components/ErrorMessage';
import { BackIcon } from '../components/icons';
import { DIALOG_CLOSE_MS, usePresence } from '../motion/usePresence';
import { deliveryErrorMessage } from '../deliveries/api';
import { clearStopLocation, gpsLabelCorrection, type StopDraft } from './draft';
import { dismissAddressSuggestionHistory } from './flow';
import {
  acceptSearchResult,
  cachedAddressSuggestions,
  confirmMapPin,
  createPlaceSessionToken,
  placeSelectionStillCurrent,
  selectedAddressLabel,
  type PlaceSuggestion,
} from './places';
import { formatManualAddress } from '../text/format';

const SEARCH_DELAY_MS = 500;

export function AddressField({
  stop,
  onChange,
  onManualInput,
  placeholder = '',
  locating = false,
  locateError = null,
  addressError = null,
  searchPlaces,
  resolvePlace,
  savedAddresses = [],
  onSelectSaved,
}: {
  stop: StopDraft;
  savedAddresses?: SavedAddress[];
  onSelectSaved?: (entry: SavedAddress) => void;
  onChange: (patch: Partial<StopDraft>) => void;
  onManualInput: () => void;
  placeholder?: string;
  locating?: boolean;
  locateError?: string | null;
  addressError?: string | null;
  searchPlaces: (text: string, sessionToken: string, signal?: AbortSignal) => Promise<PlaceSuggestion[]>;
  resolvePlace: (placeId: string, sessionToken: string, signal?: AbortSignal) => Promise<{ label: string; latitude: string; longitude: string; suburb?: string; locality?: string }>;
}) {
  const [savedOpen, setSavedOpen] = useState(false);
  const selection = usePresence(savedOpen, DIALOG_CLOSE_MS);
  const [savedSearch, setSavedSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [addressType, setAddressType] = useState<AddressTypeChoice>('ALL');
  const locateMessageId = useId();
  const searchMessageId = useId();
  const addressMessageId = useId();
  const matchingSavedAddresses = filterSavedAddresses(savedAddresses, savedSearch).filter((entry) => addressType === 'ALL' || entry.label === addressType);

  useEffect(() => {
    if (!savedOpen) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSavedOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [savedOpen]);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const availableSuggestions = useRef<PlaceSuggestion[]>([]);
  const availableQuery = useRef('');
  const typed = useRef(false);
  const historyPushed = useRef(false);
  const sessionToken = useRef(createPlaceSessionToken());
  const requestId = useRef(0);
  const selectionId = useRef(0);
  const addressNow = useRef(stop.address);
  addressNow.current = stop.address;
  const lifetime = useRef(new AbortController());
  const searchRef = useRef(searchPlaces);
  const resolveRef = useRef(resolvePlace);
  searchRef.current = searchPlaces;
  resolveRef.current = resolvePlace;
  const [searchAddress, searchLatitude, searchLongitude] = placesAutocompleteSignature(stop);

  useEffect(() => () => lifetime.current.abort(), []);

  useEffect(() => {
    const text = searchAddress.trim();
    if (!typed.current || skipsPlacesLookup({ latitude: searchLatitude, longitude: searchLongitude })) {
      setSuggestions([]);
      setSearching(false);
      setSearched(false);
      setSearchError(null);
      return undefined;
    }
    if (text.length < 3) {
      sessionToken.current = createPlaceSessionToken();
      availableSuggestions.current = [];
      availableQuery.current = '';
      setSuggestions([]);
      setSearching(false);
      setSearched(false);
      setSearchError(null);
      return undefined;
    }
    const started = requestId.current + 1;
    requestId.current = started;
    setSearching(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchRef.current(text, sessionToken.current, controller.signal)
        .then((next) => {
          if (!acceptSearchResult(started, requestId.current, next)) return;
          const visible = next.slice(0, 10);
          availableSuggestions.current = visible;
          availableQuery.current = text;
          setSuggestions(visible);
          setSearched(true);
          setSearchError(null);
        })
        .catch((caught: unknown) => {
          if (isDiscardedRequest(caught) || !acceptSearchResult(started, requestId.current, true)) return;
          setSuggestions([]);
          setSearched(false);
          setSearchError(deliveryErrorMessage(caught, 'Address search is unavailable. Type the address.'));
        })
        .finally(() => {
          if (acceptSearchResult(started, requestId.current, true)) setSearching(false);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchAddress, searchLatitude, searchLongitude]);

  const suggestionsOpen = suggestions.length > 0;

  useEffect(() => {
    if (!suggestionsOpen) return undefined;
    window.history.pushState({ addressSuggestions: true }, '');
    historyPushed.current = true;
    const onPop = (event: PopStateEvent) => {
      historyPushed.current = false;
      event.stopImmediatePropagation();
      requestId.current += 1;
      setSuggestions([]);
      setSearching(false);
      setSearched(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      requestId.current += 1;
      setSuggestions([]);
      setSearching(false);
      setSearched(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (fieldRef.current?.contains(event.target as Node)) return;
      requestId.current += 1;
      setSuggestions([]);
      setSearching(false);
      setSearched(false);
    };
    window.addEventListener('popstate', onPop, true);
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('popstate', onPop, true);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
      if (historyPushed.current) {
        historyPushed.current = false;
        dismissAddressSuggestionHistory();
        window.history.back();
      }
    };
  }, [suggestionsOpen]);

  function dismissSuggestions() {
    requestId.current += 1;
    setSuggestions([]);
    setSearching(false);
    setSearched(false);
  }

  function reopenSuggestions() {
    const visible = cachedAddressSuggestions(
      addressNow.current,
      availableQuery.current,
      availableSuggestions.current,
      skipsPlacesLookup(stop),
    );
    if (visible.length === 0) return;
    typed.current = true;
    setSuggestions([...visible]);
    setSearched(true);
    setSearchError(null);
  }

  async function selectSuggestion(suggestion: PlaceSuggestion) {
    const started = selectionId.current + 1;
    selectionId.current = started;
    const addressAtSelection = addressNow.current;
    setSearching(true);
    setSearchError(null);
    try {
      let chosen = suggestion;
      if (suggestion.placeId && !suggestion.latitude.trim()) {
        const resolved = await resolveRef.current(suggestion.placeId, suggestion.sessionToken || sessionToken.current, lifetime.current.signal);
        chosen = {
          ...suggestion,
          label: selectedAddressLabel(suggestion.label, resolved, suggestion.named === true),
          latitude: resolved.latitude,
          longitude: resolved.longitude,
        };
      }
      if (!placeSelectionStillCurrent(started, selectionId.current, addressAtSelection, addressNow.current)) return;
      if (!chosen.latitude.trim() || !chosen.longitude.trim()) {
        throw new Error('Address search is unavailable. Type the address.');
      }
      const location = confirmMapPin(chosen);
      sessionToken.current = createPlaceSessionToken();
      setSuggestions([]);
      setSearched(false);
      onChange({
        address: location.label,
        landmark: stop.landmark,
        latitude: location.latitude,
        longitude: location.longitude,
        approximate: location.precision !== 'exact',
        precision: location.precision,
        placeId: location.placeId,
        coordinateSource: 'GOOGLE_PLACES',
        resolvedAddress: '',
      });
    } catch (caught) {
      if (isDiscardedRequest(caught)) return;
      setSearchError(deliveryErrorMessage(caught, 'Address search is unavailable. Type the address.'));
    } finally {
      if (started === selectionId.current) setSearching(false);
    }
  }

  return (
    <div
      className="book-address"
      ref={fieldRef}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        dismissSuggestions();
      }}
    >
      <label className="field">
        Address
        <span className="field-control">
        <span className={locating && !searching && !stop.address.trim() ? 'book-address-control is-loading is-searching' : 'book-address-control'}>
          {locating && !searching && !stop.address.trim() ? (
            <span className="book-address-status" role="status">
              <span className="book-address-spinner" aria-hidden="true" />
              Searching address
            </span>
          ) : null}
          <input
            value={stop.address}
            placeholder={placeholder}
            maxLength={500}
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={suggestions.length > 0}
            aria-invalid={locateError || searchError || addressError ? true : undefined}
            aria-describedby={[locateError ? locateMessageId : null, searchError ? searchMessageId : null, addressError ? addressMessageId : null].filter(Boolean).join(' ') || undefined}
            onChange={(event) => {
              if (event.target.value === stop.address) return;
              typed.current = true;
              selectionId.current += 1;
              if (event.target.value.trim()) onManualInput();
              onChange(gpsLabelCorrection(stop, event.target.value) ?? clearStopLocation(event.target.value));
            }}
            onFocus={reopenSuggestions}
            onPointerDown={reopenSuggestions}
            onBlur={() => {
              if (stop.coordinateSource === 'GOOGLE_PLACES' || stop.coordinateSource === 'DEVICE_GEOCODER') return;
              const formatted = formatManualAddress(stop.address);
              if (!formatted || formatted === stop.address) return;
              typed.current = false;
              availableSuggestions.current = [];
              availableQuery.current = '';
              onChange({ address: formatted });
            }}
          />
          {onSelectSaved ? <button type="button" className="book-address-book-button" aria-label="Choose from Address Book" aria-expanded={savedOpen} onClick={() => setSavedOpen(true)}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h16v16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M4 17h16"/><circle cx="12" cy="9" r="2"/><path d="M8.5 14c.3-1.7 1.5-2.5 3.5-2.5s3.2.8 3.5 2.5"/></svg></button> : null}
        </span>
        {locateError ? <ErrorMessage id={locateMessageId}>{locateError}</ErrorMessage> : null}
        {searchError ? <ErrorMessage id={searchMessageId}>{searchError}</ErrorMessage> : null}
        {addressError ? <ErrorMessage id={addressMessageId}>{addressError}</ErrorMessage> : null}
        {searched && !searching && suggestions.length === 0 && !searchError ? (
          <p className="book-search-status" role="status">No matching addresses.</p>
        ) : null}
        </span>
      </label>
      {selection.mounted ? (
        <div className={selection.visible ? 'book-address-selection is-open' : 'book-address-selection'} role="dialog" aria-modal="true" aria-labelledby="book-address-selection-title">
          <header className="book-address-selection-header">
            <button type="button" className="book-address-selection-back" aria-label="Back to booking" onClick={() => setSavedOpen(false)}>
              <BackIcon />
            </button>
            <h2 id="book-address-selection-title">Address Book</h2>
          </header>
          {savedAddresses.length > 0 ? (
            <div className="address-book-toolbar book-address-selection-toolbar">
              {searchOpen ? <AddressSearchField value={savedSearch} onChange={setSavedSearch} onDismiss={() => { setSearchOpen(false); setSavedSearch(''); }} /> : <AddressSearchToggle expanded={searchOpen} onToggle={() => setSearchOpen(true)} />}
              {!searchOpen ? <AddressTypeFilter value={addressType} onChange={setAddressType} /> : null}
            </div>
          ) : null}
          <div className="book-address-selection-list">
            {savedAddresses.length > 0 && matchingSavedAddresses.length === 0 ? <p className="address-search-empty">No matching addresses.</p> : null}
            {matchingSavedAddresses.length ? matchingSavedAddresses.map((entry) => (
              <button key={entry.id} className="book-address-selection-card" type="button" onClick={() => { onSelectSaved?.(entry); setSavedOpen(false); }}>
                <AddressAvatar name={entry.contactName} addressId={entry.id} />
                <span className="address-card-heading">
                  <strong>{entry.contactName}</strong>
                  <span className={`address-type-badge ${entry.label === 'WORK' ? 'is-work' : 'is-home'}`}>{savedAddressLabel(entry)}</span>
                </span>
                <span className="address-card-location">{entry.address}</span>
                <span className="address-card-phone">{entry.contactPhone}</span>
              </button>
            )) : savedAddresses.length === 0 ? <div className="book-address-selection-empty"><strong>No saved addresses yet</strong><p>Add an address from More → Address Book, then select it here.</p></div> : null}
          </div>
        </div>
      ) : null}
      {suggestions.length > 0 ? (
        <div className="book-suggestions">
          <ul role="listbox" aria-label="Address suggestions">
          {suggestions.map((suggestion) => (
            <li key={`${suggestion.placeId ?? suggestion.label}:${suggestion.latitude}`}>
              <button type="button" role="option" onPointerDown={(event) => event.preventDefault()} onClick={() => { void selectSuggestion(suggestion); }}>{suggestion.label}</button>
            </li>
          ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
