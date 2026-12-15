import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AddressField } from '../booking/AddressField';
import { geocodeManualAddress } from '../booking/forwardGeocode';
import { ADDRESS_NOT_LOCATED } from '../booking/places';
import { resolveTypedAddressOnce, type AddressResolutionGate } from '../booking/resolveTypedAddress';
import { createSavedAddress, updateSavedAddress } from '../booking/addressApi';
import { loadSessionAddresses } from '../account/sessionDataCache';
import { resolvePlace, searchPlaces, searchTextPlaces } from '../booking/api';
import { bookingPhoneDisplay, bookingPhoneStored, contactPhoneError, emptyStop, hasSelectedCoordinates, zimbabweMobileE164, ZIMBABWE_PHONE_ERROR, type StopDraft } from '../booking/draft';
import { readSavedAddress, type SavedAddressLabel } from '../booking/savedAddress';
import { isDiscardedRequest } from '../api/client';
import { RecoverableRead, deferredRecovery, type ReadFollowUp, type ReadReason } from '../api/screenRecovery';
import { isSessionRejection } from '../auth/contracts';
import { rememberReturnPath } from '../auth/returnPath';
import { useSession } from '../auth/sessionContext';
import { Button } from '../components/Button';
import { BackIcon } from '../components/icons';
import { ButtonSpinner } from '../components/ButtonSpinner';
import { pageActionFeedback } from '../components/buttonState';
import { ErrorMessage } from '../components/ErrorMessage';
import { Loading } from '../components/Loading';
import { ZimbabwePhoneField } from '../components/ZimbabwePhoneField';
import { deliveryErrorMessage } from '../deliveries/api';
import { beginPageTransition } from '../motion/pageTransition';
import { REGISTRATION_NAME_AND_SURNAME } from '../auth/name';
import { addressTextForSave, formatPersonName, hasGivenNameAndSurname } from '../text/format';

const LABELS: SavedAddressLabel[] = ['HOME', 'WORK'];

export function AddressEditorPage() {
  const navigate = useNavigate();
  const { id } = useParams();
  const editing = Boolean(id);
  const { accessToken, signOut } = useSession();
  const [label, setLabel] = useState<SavedAddressLabel | null>(editing ? null : 'HOME');
  const [stop, setStop] = useState<StopDraft>(emptyStop);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(editing);
  const [saving, setSaving] = useState(false);
  const edited = useRef(false);
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const addressResolution = useRef<AddressResolutionGate>({ current: null });

  useEffect(() => {
    if (!id) return undefined;
    const screen = new RecoverableRead();
    let active = true;
    async function load(reason: ReadReason) {
      const started = screen.start(reason);
      if (!started) return;
      let followUp: ReadFollowUp = 'idle';
      const settle = (result: 'ok' | 'error' | 'discarded') => {
        followUp = screen.finish(started.flight, result);
      };
      try {
        const token = await accessToken();
        if (!active || started.signal.aborted) {
          settle('discarded');
          return;
        }
        if (!token) {
          settle('discarded');
          rememberReturnPath(`/addresses/${id}`);
          navigate('/sign-in', { replace: true, state: { from: `/addresses/${id}` } });
          return;
        }
        const rows = await loadSessionAddresses(token, started.signal, reason);
        const entry = rows.find((row) => row.id === id);
        if (!entry) throw new Error('This address could not be found.');
        if (!active || started.signal.aborted) {
          settle('discarded');
          return;
        }
        const full = readSavedAddress(entry);
        if (!full) throw new Error('This address could not be found.');
        if (reason === 'recovery' && edited.current) {
          setError(null);
          settle('ok');
          return;
        }
        setLabel(full.label === 'HOME' || full.label === 'WORK' ? full.label : null);
        setStop({
          ...emptyStop(),
          address: full.address,
          resolvedAddress: full.address,
          latitude: full.latitude,
          longitude: full.longitude,
          contactName: full.contactName,
          contactPhone: full.contactPhone,
          placeId: full.placeId,
          coordinateSource: full.coordinateSource,
          precision: 'exact',
        });
        setError(null);
        settle('ok');
      } catch (caught) {
        if (!active || isDiscardedRequest(caught)) {
          settle('discarded');
          return;
        }
        if (isSessionRejection(caught)) {
          settle('discarded');
          const signedOut = await signOut();
          if (!signedOut) return;
          navigate('/sign-in', { replace: true });
          return;
        }
        setError(deliveryErrorMessage(caught, 'This address could not be found.'));
        settle('error');
      } finally {
        if (active) setLoading(false);
        if (deferredRecovery(followUp, active, navigator.onLine)) void load('recovery');
      }
    }
    void load('mount');
    const onOnline = () => { void load('recovery'); };
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      screen.cancel();
      window.removeEventListener('online', onOnline);
    };
  }, [accessToken, id, navigate, signOut]);

  async function save() {
    let next = stop;
    if (!label) {
      setError('Choose Home or Work');
      return;
    }
    if (!next.address.trim()) {
      setError('Enter the address');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const outcome = await resolveTypedAddressOnce(addressResolution.current, {
        stop: next,
        addressNow: () => stopRef.current.address,
        search: (text, sessionToken) => searchWithToken(accessToken, text, sessionToken),
        resolve: (placeId, sessionToken) => resolveWithToken(accessToken, placeId, sessionToken),
        textSearch: (text) => textSearchWithToken(accessToken, text),
        geocode: geocodeManualAddress,
      });
      if (outcome.status === 'stale') return;
      if (outcome.status !== 'ready') {
        setError(outcome.status === 'unavailable'
          ? outcome.reason === 'authentication'
            ? 'Sign in to search for an address.'
            : 'Address search is unavailable. Try again.'
          : ADDRESS_NOT_LOCATED);
        return;
      }
      next = outcome.stop;
      setStop(next);
    } finally {
      setSaving(false);
    }
    const issue = formIssue(label, next);
    if (issue) {
      setError(issue);
      return;
    }
    const source = next.coordinateSource === 'GOOGLE_PLACES' || next.coordinateSource === 'DEVICE_GEOCODER' ? next.coordinateSource : null;
    if (!source) {
      setError(ADDRESS_NOT_LOCATED);
      return;
    }
    setSaving(true);
    setError(null);
    const contactName = formatPersonName(next.contactName);
    const address = addressTextForSave(next.resolvedAddress.trim() || next.address.trim(), source);
    setStop({ ...next, contactName, address });
    const body = {
      label,
      customLabel: null,
      address,
      latitude: next.latitude,
      longitude: next.longitude,
      placeId: next.coordinateSource === 'GOOGLE_PLACES' ? next.placeId : null,
      coordinateSource: next.coordinateSource === 'GOOGLE_PLACES' ? 'GOOGLE_PLACES' : 'DEVICE_GEOCODER',
      contactName,
      contactPhone: zimbabweMobileE164(next.contactPhone),
    };
    try {
      const token = await accessToken();
      if (!token) throw new Error('Unable to save address. Try again.');
      if (id) await updateSavedAddress(token, id, body);
      else await createSavedAddress(token, body);
      beginPageTransition(() => navigate('/addresses', { replace: true }), '/addresses');
    } catch (caught) {
      setError(deliveryErrorMessage(caught, 'Unable to save address. Try again.'));
      setSaving(false);
    }
  }

  return (
    <section className="book address-editor-page page-stage">
      <header className="book-header">
        <button type="button" className="book-back" aria-label="Back" onClick={() => beginPageTransition(() => navigate('/addresses'), '/addresses')}>
          <BackIcon />
        </button>
        <h1>{editing ? 'Edit address' : 'Add address'}</h1>
      </header>
      <div className="book-scroll">
        <div className="book-column address-book">
          {loading ? <Loading label="Loading address" /> : (
            <>
              <fieldset className="book-block" aria-describedby={editorSlot(error) === 'label' ? 'saved-label-error' : undefined}>
                <legend>Label</legend>
                <div className="book-choice">
                  {LABELS.map((option) => (
                    <button key={option} type="button" aria-pressed={label === option} className={label === option ? 'is-selected' : undefined} onClick={() => { edited.current = true; setLabel(option); }}>
                      {option === 'HOME' ? 'Home' : 'Work'}
                    </button>
                  ))}
                </div>
                {editorSlot(error) === 'label' ? <ErrorMessage id="saved-label-error">{error}</ErrorMessage> : null}
              </fieldset>
              <AddressField
                stop={stop}
                placeholder="Search for an address"
                addressError={editorSlot(error) === 'address' ? error : null}
                onChange={(patch) => { edited.current = true; setStop((current) => ({ ...current, ...patch })); }}
                onManualInput={() => undefined}
                searchPlaces={(text, sessionToken, signal) => searchWithToken(accessToken, text, sessionToken, signal)}
                resolvePlace={(placeId, sessionToken, signal) => resolveWithToken(accessToken, placeId, sessionToken, signal)}
              />
              <label className="field" htmlFor="saved-contact-name">
                Contact name
                <span className="field-control">
                <input
                  id="saved-contact-name"
                  placeholder="e.g. Linda Moyo"
                  value={stop.contactName}
                  maxLength={200}
                  autoComplete="name"
                  aria-invalid={editorSlot(error) === 'name' ? true : undefined}
                  aria-describedby={editorSlot(error) === 'name' ? 'saved-contact-name-error' : undefined}
                  onChange={(event) => { edited.current = true; setStop((current) => ({ ...current, contactName: event.target.value })); }}
                  onBlur={() => setStop((current) => ({ ...current, contactName: formatPersonName(current.contactName) }))}
                />
                {editorSlot(error) === 'name' ? <ErrorMessage id="saved-contact-name-error">{error}</ErrorMessage> : null}
                </span>
              </label>
              <ZimbabwePhoneField
                id="saved-address-phone"
                label="Contact phone"
                value={bookingPhoneDisplay(stop.contactPhone)}
                autoComplete="tel"
                error={editorSlot(error) === 'phone' ? error : null}
                onChange={(local) => { edited.current = true; setStop((current) => ({ ...current, contactPhone: bookingPhoneStored(local) })); }}
              />
              <div className="message-with-action">
              {editorSlot(error) === 'action' && error ? <ErrorMessage>{error}</ErrorMessage> : null}
              <Button type="button" disabled={saving} onClick={() => { void save(); }}>{saving ? <><ButtonSpinner />{pageActionFeedback('save', true)?.label}</> : 'Save address'}</Button>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function editorSlot(error: string | null): 'label' | 'address' | 'name' | 'phone' | 'action' {
  if (error === 'Choose Home or Work') return 'label';
  if (error === 'Enter the address' || error === ADDRESS_NOT_LOCATED) return 'address';
  if (error === 'Enter the contact name' || error === REGISTRATION_NAME_AND_SURNAME) return 'name';
  if (error === 'Enter a phone number.' || error === ZIMBABWE_PHONE_ERROR) return 'phone';
  return 'action';
}

function formIssue(label: SavedAddressLabel | null, stop: StopDraft): string | null {
  if (label !== 'HOME' && label !== 'WORK') return 'Choose Home or Work';
  if (!stop.address.trim()) return 'Enter the address';
  if (!hasSelectedCoordinates(stop)) return ADDRESS_NOT_LOCATED;
  if (!stop.contactName.trim()) return 'Enter the contact name';
  if (!hasGivenNameAndSurname(stop.contactName)) return REGISTRATION_NAME_AND_SURNAME;
  const phoneError = contactPhoneError(stop.contactPhone, 'Enter a phone number.');
  if (phoneError) return phoneError;
  return null;
}

async function searchWithToken(
  accessToken: () => Promise<string | null>,
  text: string,
  sessionToken: string,
  signal?: AbortSignal,
) {
  const token = await accessToken();
  if (!token) throw new Error('Address search is unavailable. Type the address.');
  return searchPlaces(token, text, null, sessionToken, signal);
}

async function textSearchWithToken(
  accessToken: () => Promise<string | null>,
  text: string,
) {
  const token = await accessToken();
  if (!token) throw new Error('Address search is unavailable. Type the address.');
  return searchTextPlaces(token, text, null);
}

async function resolveWithToken(
  accessToken: () => Promise<string | null>,
  placeId: string,
  sessionToken: string,
  signal?: AbortSignal,
) {
  const token = await accessToken();
  if (!token) throw new Error('Address search is unavailable. Type the address.');
  return resolvePlace(token, placeId, sessionToken, signal);
}
