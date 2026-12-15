import { pendingGpsTrace, startGpsTrace, type PickupTrace } from '../booking/gpsDiagnostics';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { keyboardViewportInset } from '../booking/keyboardInset';
import { beginPageTransition } from '../motion/pageTransition';
import { DIALOG_CLOSE_MS, motionClass, usePresence } from '../motion/usePresence';
import { routeCooldownErrorDeadline, offerResponseLabel } from '../deliveries/offerResponse';
import { isDiscardedRequest } from '../api/client';
import { beginCriticalMutation } from '../app/criticalMutation';
import { RecoverableRead, deferredRecovery, type ReadFollowUp, type ReadReason } from '../api/screenRecovery';
import { loadSessionAccount, loadSessionAddresses } from '../account/sessionDataCache';
import { offerFieldText } from '../deliveries/tracking';
import { currencyMark, deliveryCardAddress, deliveryContentKind, type DeliveryContentKind } from '../deliveries/rules';
import { StopAddressPin } from '../deliveries/DeliveryStopContent';
import { deliveryErrorMessage, listDeliveries, loadDelivery, searchForRider } from '../deliveries/api';
import type { CustomerAccount } from '../auth/contracts';
import { readStoredSession } from '../auth/contracts';
import { useSession } from '../auth/sessionContext';
import { Button } from '../components/Button';
import { BackIcon } from '../components/icons';
import { ButtonSpinner } from '../components/ButtonSpinner';
import { pageActionFeedback } from '../components/buttonState';
import { ErrorMessage } from '../components/ErrorMessage';
import { ZimbabwePhoneField } from '../components/ZimbabwePhoneField';
import { Loading } from '../components/Loading';
import { AddressField } from '../booking/AddressField';
import { geocodeManualAddress } from '../booking/forwardGeocode';
import { serviceAreaReady } from '../config/serviceArea.ts';
import { ADDRESS_NOT_LOCATED, manualPriceBookingsEnabled } from '../booking/places';
import { PickupAreaDialog } from '../booking/PickupAreaField';
import { MANUAL_PRICE_PROMPT, UNRESOLVED_ADDRESS_SAVE, canConfirmPickupArea, pickupAreaPromptNeeded, unresolvedPickupForContinue, type ConfirmedPickupArea } from '../booking/pickupArea';
import { resolveTypedAddressOnce, type AddressResolutionGate } from '../booking/resolveTypedAddress';
import { abandonBookingAttempt, bookingAttemptStatus, createDelivery, estimateDelivery, quoteDelivery, readPickupArea, resolvePlace, reverseGeocodePlace, searchPickupAreas, searchPlaces, searchTextPlaces } from '../booking/api';
import {
  requestBookingCurrency,
  bookingPhoneDisplay,
  bookingPhoneStored,
  deliveryContactPhone,
  zimbabweMobileE164,
  ZIMBABWE_PHONE_ERROR,
  describeParcel,
  displayPhone,
  bookingDraftFromLocation,
  applyCustomerEntered,
  applyGpsLocation,
  hasSelectedCoordinates,
  parcelError,
  paymentMethodLabel,
  prepareBooking,
  quoteIdentity,
  replaceBookingStop,
  selectParcelContent,
  stopEntryError,
  v2CreateBody,
  type BookingDraft,
  type PaymentMethod,
  type ServiceClass,
  type StopDraft,
} from '../booking/draft';
import {
  bookingBackAction,
  bookingMode,
  bookingPopResult,
  browserBookingLock,
  bookingStepIndex,
  bookingStepTitle,
  BOOKING_STEPS,
  canStartBookingSubmit,
  consumeAddressSuggestionHistory,
  nextBookingStep,
  previousBookingStep,
  bookingAttemptMemory,
  recoverStoredBooking,
  runCustomerBooking,
  bookingOutcomeUncertain,
  type BookingBusy,
  type BookingStep,
} from '../booking/flow';
import {
  bookingAttemptStorageKey,
  bookingFingerprint,
  customerAccountId,
  forgetLegacyPrivateEntries,
} from '../privacy/privateCache';
import {
  canRetryLocation,
  decideAddressAutofill,
  EXACT_CUSTOMER_ACCURACY_METRES,
  chooseCustomerAccuracy,
  geolocationFailure,
  MAX_CUSTOMER_ACCURACY_METRES,
  pickupAutofillRejection,
  pickupLocateDiagnostic,
  reverseGeocodeOutcome,
  type PlaceSuggestion,
} from '../booking/places';
import {
  automaticGpsMayApply,
  bookingSaveLabel,
  delayedPickupMayApply,
  invalidateAutomaticPickup,
  saveRequest,
  scheduleAutomaticPickup,
  stopFromSavedAddress,
  type BookingSaveChoice,
  type SavedAddress,
  type SaveState,
} from '../booking/savedAddress';
import { createSavedAddress } from '../booking/addressApi';
import {
  bookingSuccessPath,
  confirmQuoteDecision,
  formatDistance,
  moneyLabel,
  nextCustomerOffer,
  quoteResultForRequest,
  type DeliveryQuote,
} from '../booking/quote';

const LOCATION_DENIED = 'Allow location, or search for the pickup address.';
const LOCATION_UNAVAILABLE = 'Could not find your location. Search for the address.';
function metres(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLng = (bLng - aLng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}


type QuotedPrice = DeliveryQuote & { pinKey: string };

function bookingStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function currentBookingAccount(): string | null {
  try {
    return customerAccountId(readStoredSession(localStorage)?.accessToken);
  } catch {
    return null;
  }
}

export function BookPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { accessToken } = useSession();
  const [account, setAccount] = useState<CustomerAccount | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [draft, setDraft] = useState<BookingDraft>(() => bookingDraftFromLocation(location.state));
  const [step, setStep] = useState<BookingStep>('pickup');
  const [quote, setQuote] = useState<QuotedPrice | null>(null);
  const [offer, setOffer] = useState({ text: '', edited: false, pinKey: null as string | null });
  const [error, setError] = useState<string | null>(null);
  const [routeDeadline, setRouteDeadline] = useState<number | null>(null);
  const [existingRequest, setExistingRequest] = useState<{ id: string; deadline: number | null } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retryingRef = useRef(false);
  const savingStopRef = useRef(false);
  const addressResolution = useRef<AddressResolutionGate>({ current: null });
  useEffect(() => { setRouteDeadline(null); setExistingRequest(null); }, [draft.pickup.latitude, draft.pickup.longitude, draft.dropoff.latitude, draft.dropoff.longitude]);
  const [routeNow, setRouteNow] = useState(Date.now);
  const routeSeconds = routeDeadline === null ? 0 : Math.max(0, Math.ceil((routeDeadline-routeNow)/1000));
  useEffect(() => {
    if (routeDeadline === null && existingRequest?.deadline == null) return;
    const timer = window.setInterval(() => setRouteNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [routeDeadline, existingRequest?.deadline]);
  const [busy, setBusy] = useState<BookingBusy>(null);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [addressesSettled, setAddressesSettled] = useState(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [inlineSaveChoice, setInlineSaveChoice] = useState({ pickup: emptySaveChoice(), dropoff: emptySaveChoice() });
  const [inlineSaveError, setInlineSaveError] = useState<string | null>(null);
  const [inlineSaveOpen, setInlineSaveOpen] = useState<'pickup' | 'dropoff' | null>(null);
  const saveDialog = usePresence(inlineSaveOpen !== null, DIALOG_CLOSE_MS);
  const [pickupAreaPrompt, setPickupAreaPrompt] = useState<{ side: 'pickup' | 'dropoff'; stop: StopDraft } | null>(null);
  const skippedDropoffArea = useRef<string | null>(null);
  const pickupAreaDialog = usePresence(pickupAreaPrompt !== null, DIALOG_CLOSE_MS);
  const existingDialog = usePresence(existingRequest !== null, DIALOG_CLOSE_MS);
  const existingSnapshot = useRef(existingRequest);
  if (existingRequest) existingSnapshot.current = existingRequest;
  const shownExisting = existingRequest ?? existingSnapshot.current;
  const pickupSnapshot = useRef(pickupAreaPrompt);
  if (pickupAreaPrompt) pickupSnapshot.current = pickupAreaPrompt;
  const shownPickup = pickupAreaPrompt ?? pickupSnapshot.current;
  const saveStopRef = useRef<'pickup' | 'dropoff' | null>(null);
  if (inlineSaveOpen) saveStopRef.current = inlineSaveOpen;
  const saveStop = inlineSaveOpen ?? saveStopRef.current;
  const creating = useRef(false);
  const quoteRequest = useRef(0);
  const stepRef = useRef(step);
  const busyRef = useRef(busy);
  stepRef.current = step;
  busyRef.current = busy;
  const prefilled = useRef(false);
  const addressEdited = useRef(draft.pickup.address.trim() !== '' || draft.pickup.latitude.trim() !== '');
  const draftRef = useRef(draft);
  const pickupAttempt = useRef(0);
  const pickupTrace = useRef<PickupTrace>(undefined);
  const detectPickupRef = useRef<(manual: boolean, attemptId?: number) => Promise<void>>(async () => undefined);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  draftRef.current = draft;
  const leaving = useRef(false);
  const locateRead = useRef<AbortController | null>(null);
  const savedRefresh = useRef<AbortController | null>(null);
  const mode = bookingMode(account ? account.marketplaceEnabled : accountLoading ? null : false);

  useEffect(() => {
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
          setAccountError('Could not load your account.');
          settle('error');
          return;
        }
        const next = await loadSessionAccount(token, started.signal, reason);
        if (!active || started.signal.aborted) {
          settle('discarded');
          return;
        }
        setAccount(next);
        setAccountError(null);
        settle('ok');
      } catch (caught) {
        if (!active || isDiscardedRequest(caught)) {
          settle('discarded');
          return;
        }
        setAccountError(caught instanceof Error ? caught.message : 'Could not load your account.');
        settle('error');
      } finally {
        if (active) setAccountLoading(false);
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
  }, [accessToken]);

  useEffect(() => {
    if (!account || prefilled.current) return;
    prefilled.current = true;
    const name = account.kind === 'BUSINESS' ? account.contactName ?? account.name : account.name;
    setDraft((current) => ({
      ...current,
      pickup: {
        ...current.pickup,
        contactName: current.pickup.contactName || name,
        contactPhone: current.pickup.contactPhone || deliveryContactPhone(account.phone) || '',
      },
    }));
  }, [account]);

  useEffect(() => {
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
          settle('error');
          return;
        }
        const rows = await loadSessionAddresses(token, started.signal, reason);
        if (!active || started.signal.aborted) {
          settle('discarded');
          return;
        }
        setSavedAddresses(rows);
        setSavedError(null);
        // New bookings use the device location by default. Saved addresses remain
        // available through the picker; an explicit selection is never overwritten.
        settle('ok');
      } catch (caught) {
        if (!active || isDiscardedRequest(caught)) {
          settle('discarded');
          return;
        }
        setSavedError(deliveryErrorMessage(caught, 'Could not load saved addresses.'));
        settle('error');
      } finally {
        if (active) setAddressesSettled(true);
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
  }, [accessToken]);

  useEffect(() => () => savedRefresh.current?.abort(), []);

  useEffect(() => {
    const scheduled = scheduleAutomaticPickup(mode, addressesSettled, pickupAttempt.current);
    pickupAttempt.current = scheduled.attempt;
    if (!scheduled.locate) return undefined;
    void detectPickupRef.current(false, scheduled.attempt);
    return () => {
      pickupAttempt.current = invalidateAutomaticPickup(pickupAttempt.current);
      locateRead.current?.abort();
    };
  }, [addressesSettled, mode]);

  useEffect(() => {
    function holdBack() {
      if (leaving.current) return;
      const result = bookingPopResult(stepRef.current, busyRef.current, consumeAddressSuggestionHistory());
      if (result.restoreHistory) window.history.pushState({ bookingHold: true }, '');
      if (result.step === stepRef.current) return;
      setError(null);
      setStep(result.step);
    }
    window.addEventListener('popstate', holdBack);
    return () => {
      window.removeEventListener('popstate', holdBack);
    };
  }, []);

  useEffect(() => {
    if (leaving.current) return;
    if (busy !== null || step !== 'pickup') {
      if (window.history.state?.bookingHold !== true) window.history.pushState({ bookingHold: true }, '');
      return;
    }
    if (window.history.state?.bookingHold === true) window.history.back();
  }, [busy, step]);

  async function detectPickup(manual: boolean, attemptId = 0) {
    await serviceAreaReady();
    let trace: PickupTrace;
    const note = (reason: string) => {
      trace?.emit('outcome', { outcome: reason });
      const diagnostic = pickupLocateDiagnostic(reason);
      if (import.meta.env.DEV) console.info(`pickup-locate:${diagnostic}`);
    };
    const stillApplies = () => delayedPickupMayApply({
      manual,
      attemptId,
      currentAttempt: pickupAttempt.current,
      addressEdited: addressEdited.current,
      pickup: draftRef.current.pickup,
    });
    if (!stillApplies()) {
      note('kept-manual');
      return;
    }
    if (!manual) {
      const permission = await geolocationPermission();
      if (!stillApplies()) return;
      if (permission === 'denied') {
        note('denied');
        setLocateError(LOCATION_DENIED);
        return;
      }
    }
    if (!stillApplies()) return;
    setLocating(true);
    setLocateError(null);
    try {
      trace = account ? startGpsTrace(accessToken, account.gpsTraceUntil) : await pendingGpsTrace(accessToken);
      const position = await readCurrentPosition(trace);
      trace?.fix('selected', position);
      if (!stillApplies()) {
        note('kept-manual');
        return;
      }
      const located = {
        permission: 'granted' as const,
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyMetres: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
        capturedAt: position.timestamp || Date.now(),
        now: Date.now(),
      };
      const rejection = pickupAutofillRejection(located);
      if (rejection) {
        note(rejection);
        setLocateError(LOCATION_UNAVAILABLE);
        return;
      }
      locateRead.current?.abort();
      const locateController = new AbortController();
      locateRead.current = locateController;
      const found = await lookupAddress(accessToken, located.latitude, located.longitude, locateController.signal, trace);
      if (!stillApplies()) {
        note('kept-manual');
        return;
      }
      const decision = decideAddressAutofill(manual ? false : addressEdited.current, found.ok ? found.address : null);
      pickupTrace.current = trace;
      const resolvedAddress = decision.status === 'apply' ? decision : null;
      note(resolvedAddress ? 'applied' : found.ok ? 'geocode-empty' : `${found.reason}:${found.status}`);
      setDraft((current) => {
        if (!manual && !automaticGpsMayApply({ addressEdited: addressEdited.current, pickup: current.pickup })) return current;
        if (manual) addressEdited.current = true;
        return {
          ...current,
          pickup: applyGpsLocation(
            current.pickup,
            { latitude: String(located.latitude), longitude: String(located.longitude) },
            resolvedAddress,
            located.accuracyMetres,
          ),
        };
      });
    } catch (caught) {
      if (isDiscardedRequest(caught) || !stillApplies()) return;
      const code = typeof caught === 'object' && caught && 'code' in caught ? Number(caught.code) : 0;
      const failure = geolocationFailure(code);
      note(failure);
      setLocateError(failure === 'denied' ? LOCATION_DENIED : LOCATION_UNAVAILABLE);
    } finally {
      if (manual || attemptId === pickupAttempt.current) setLocating(false);
    }
  }
  detectPickupRef.current = detectPickup;

  function updateStop(which: 'pickup' | 'dropoff', patch: Partial<StopDraft>) {
    setError(null);
    if (patch.latitude !== undefined || patch.longitude !== undefined || patch.address !== undefined) {
      quoteRequest.current += 1;
      setQuote(null);
      setBusy((current) => current === 'quote' ? null : current);
      setOffer({ text: '', edited: false, pinKey: null });
    }
    if (which === 'pickup' && patch.address !== undefined) {
      pickupTrace.current?.correction(draftRef.current.pickup, patch);
    }
    if (which === 'dropoff' && patch.address !== undefined && patch.address !== draftRef.current.dropoff.address) {
      skippedDropoffArea.current = null;
    }
    setDraft((current) => replaceBookingStop(current, which, patch));
  }

  function updateDraft(patch: Partial<BookingDraft>) {
    setError(null);
    if (patch.serviceClass !== undefined) {
      quoteRequest.current += 1;
      setQuote(null);
      setOffer({ text: '', edited: false, pinKey: null });
    }
    setDraft((current) => ({ ...current, ...patch }));
  }

  function rememberQuote(next: DeliveryQuote, identity: string) {
    setQuote({ ...next, pinKey: identity });
    setOffer((current) => nextCustomerOffer({
      current: current.text,
      edited: current.edited,
      previousPinKey: current.pinKey,
      pinKey: identity,
      suggestedPrice: next.suggestedPrice,
    }));
  }

  async function loadQuote(booking: Extract<ReturnType<typeof prepareBooking>, { ok: true }>) {
    await serviceAreaReady();
    const request = quoteRequest.current + 1;
    quoteRequest.current = request;
    setBusy('quote');
    setError(null);
    try {
      const token = await accessToken();
      if (!token) throw new Error('Sign in to search for an address.');
      const next = booking.booking.manual
        ? await estimateDelivery(token, booking.booking)
        : await quoteDelivery(token, booking.booking);
      const current = quoteResultForRequest(request, quoteRequest.current, next);
      if (!current) return false;
      rememberQuote(current, quoteIdentity(booking.booking.pinKey, booking.booking.serviceClass, booking.booking.currency));
      return true;
    } catch (caught) {
      if (quoteRequest.current === request) {
        setQuote(null);
        setError(deliveryErrorMessage(caught, 'Could not get a price. Try again.'));
      }
      return false;
    } finally {
      if (quoteRequest.current === request) setBusy(null);
    }
  }

  async function goNext() {
    await serviceAreaReady();
    if (retryingRef.current || savingStopRef.current) return;
    if (busy) return;
    if (step === 'pickup' || step === 'destination') {
      const which = step === 'pickup' ? 'pickup' : 'dropoff';
      const label = step === 'pickup' ? 'pickup' : 'drop-off';
      let located = draft[which];
      if (!located.address.trim()) {
        setError(`Enter the ${label} address`);
        return;
      }
      if (!hasSelectedCoordinates(located) && located.coordinateSource !== 'CUSTOMER_ENTERED') {
        const resolved = await resolveTypedStop(which, located, 'continue');
        if (!resolved) return;
        located = resolved;
      }
      if (pickupAreaPromptNeeded({
        side: which,
        manualPriceEnabled: manualPriceBookingsEnabled(),
        coordinateSource: located.coordinateSource,
        hasDispatchArea: which === 'pickup'
          ? Boolean(draftRef.current.dispatchArea)
          : Boolean(draftRef.current.dropoffArea) || skippedDropoffArea.current === located.address,
      })) {
        setError(null);
        setPickupAreaPrompt({ side: which, stop: located });
        return;
      }
      if (which === 'pickup' && located.coordinateSource === 'CUSTOMER_ENTERED' && !draftRef.current.dispatchArea) {
        setError('Confirm the pickup area');
        return;
      }
      const details = stopEntryError(located, label);
      if (details) {
        setError(details);
        return;
      }
      setError(null);
      setStep(step === 'pickup' ? 'destination' : 'parcel');
      return;
    }
    if (step === 'parcel') {
      const validation = parcelError(draft);
      if (validation) {
        setError(validation);
        return;
      }
    }
    const prepared = prepareBooking(draft);
    if (!prepared.ok) {
      setError(prepared.error);
      return;
    }
    const identity = quoteIdentity(prepared.booking.pinKey, prepared.booking.serviceClass, prepared.booking.currency);
    if (step === 'parcel' && (!quote || quote.pinKey !== identity)) {
      const loaded = await loadQuote(prepared);
      if (!loaded) return;
    }
    setError(null);
    setStep(nextBookingStep(step));
  }

  async function findExisting(token: string, pickup: { latitude: number; longitude: number }, dropoff: { latitude: number; longitude: number }) {
    const first = await listDeliveries(token, 1, ['NO_RIDER_FOUND']);
    const pages = [first];
    for (let page = 2; page <= first.totalPages; page++) pages.push(await listDeliveries(token, page, ['NO_RIDER_FOUND']));
    const candidates = pages.flatMap((page) => page.deliveries).filter((item) => item.status === 'NO_RIDER_FOUND')
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    for (const candidate of candidates) {
      const detail = await loadDelivery(token, candidate.id);
      if (detail.pickupLatitude === null || detail.pickupLongitude === null || detail.dropoffLatitude === null || detail.dropoffLongitude === null) continue;
      if (metres(detail.pickupLatitude, detail.pickupLongitude, pickup.latitude, pickup.longitude) > 100 ||
          metres(detail.dropoffLatitude, detail.dropoffLongitude, dropoff.latitude, dropoff.longitude) > 100) continue;
      const expiry = detail.offerResponseExpiresAt ? Date.parse(detail.offerResponseExpiresAt) : NaN;
      return { id: detail.id, deadline: Number.isFinite(expiry) ? expiry + 300000 : null };
    }
    return null;
  }

  async function retryExisting() {
    if (!existingRequest || retryingRef.current || (existingRequest.deadline !== null && Date.now() < existingRequest.deadline)) return;
    const request = existingRequest;
    retryingRef.current = true;
    setRetrying(true);
    setExistingRequest(null);
    setError(null);
    const endMutation = beginCriticalMutation();
    try {
      const token = await accessToken();
      if (!token) throw new Error('Sign in again.');
      await searchForRider(token, request.id);
      finish(request.id);
    } catch (caught) {
      const message = deliveryErrorMessage(caught, 'Could not search again. Try again.');
      const deadline = routeCooldownErrorDeadline(message);
      if (deadline !== null) { setRouteDeadline(deadline); setRouteNow(Date.now()); }
      else if (message && bookingOutcomeUncertain(caught)) setError('Could not confirm whether the search started. Check Deliveries.');
      else { setExistingRequest(null); setError(message); }
    } finally { endMutation(); retryingRef.current = false; setRetrying(false); }
  }

  async function confirm() {
    await serviceAreaReady();
    if (retryingRef.current || savingStopRef.current || !canStartBookingSubmit(creating.current, busy) || leaving.current || (routeDeadline !== null && Date.now() < routeDeadline)) return;
    const prepared = prepareBooking(draft);
    if (!prepared.ok) {
      setError(prepared.error);
      return;
    }
    const identity = quoteIdentity(prepared.booking.pinKey, prepared.booking.serviceClass, prepared.booking.currency);
    if (!quote || quote.pinKey !== identity) {
      setError('Get a price before confirming.');
      return;
    }
    creating.current = true;
    setBusy('create');
    setError(null);
    const endMutation = beginCriticalMutation();
    try {
      const token = await accessToken();
      if (!token) throw new Error('Could not book this delivery. Try again.');
      const fresh = prepared.booking.manual
        ? await estimateDelivery(token, prepared.booking)
        : await quoteDelivery(token, prepared.booking);
      const decision = confirmQuoteDecision({
        shown: quote,
        fresh,
        shownIdentity: quote.pinKey,
        identity,
        offerText: offer.text,
      });
      if (decision.action !== 'create') {
        if (decision.action === 'review') rememberQuote(fresh, identity);
        setError(decision.message);
        return;
      }
      const pickupPoint = locatedPoint(prepared.booking.pickup);
      const dropoffPoint = locatedPoint(prepared.booking.dropoff);
      const previous = pickupPoint && dropoffPoint ? await findExisting(token, pickupPoint, dropoffPoint) : null;
      if (previous) { setExistingRequest(previous); setRouteNow(Date.now()); return; }
      const accountId = customerAccountId(token);
      if (!accountId) throw new Error('Could not book this delivery. Try again.');
      forgetLegacyPrivateEntries(localStorage);
      const recovery = await recoverStoredBooking({
        accountId,
        storage: bookingStorage(),
        lock: browserBookingLock(),
        memory: bookingAttemptMemory,
        storageKey: bookingAttemptStorageKey(accountId),
        activeAccount: currentBookingAccount,
        lookup: (key) => bookingAttemptStatus(token, key),
        abandon: (key) => abandonBookingAttempt(token, key),
      });
      if (recovery.action === 'open') {
        finish(recovery.deliveryId);
        return;
      }
      if (recovery.action !== 'none') {
        setError(recovery.message);
        return;
      }
      const fingerprint = await bookingFingerprint(accountId, JSON.stringify(v2CreateBody(prepared.booking, decision.offeredPrice)));
      const outcome = await runCustomerBooking({
        accountId,
        fingerprint,
        now: Date.now(),
        createKey: () => crypto.randomUUID(),
        storage: bookingStorage(),
        lock: browserBookingLock(),
        memory: bookingAttemptMemory,
        storageKey: bookingAttemptStorageKey(accountId),
        activeAccount: currentBookingAccount,
        send: async (key) => (await createDelivery(token, prepared.booking, decision.offeredPrice, key, pickupTrace.current?.id)).id,
      });
      if (outcome.action === 'cancelled') return;
      if (outcome.action === 'blocked') {
        setError(outcome.message);
        return;
      }
      if (outcome.action === 'failed') throw outcome.error;
      finish(outcome.deliveryId);
    } catch (caught) {
      const message = deliveryErrorMessage(caught, 'Could not book this delivery. Try again.');
      const deadline = routeCooldownErrorDeadline(message);
      if (deadline !== null) { setRouteDeadline(deadline); setRouteNow(Date.now()); }
      else if (message && bookingOutcomeUncertain(caught)) setError('Could not confirm whether this booking was sent. Check Deliveries.');
      else setError(message);
    } finally {
      endMutation();
      creating.current = false;
      setBusy(null);
    }
  }

  function finish(deliveryId: string) {
    if (leaving.current) return;
    leaving.current = true;
    const path = bookingSuccessPath(deliveryId);
    // A confirmed request must open immediately, without a browser Back/popstate race.
    // Replace the current wizard entry so the completed confirmation cannot be revisited.
    navigate(path, { replace: true });
  }

  async function resolveTypedStop(side: 'pickup' | 'dropoff', stop: StopDraft, purpose: 'continue' | 'save'): Promise<StopDraft | null> {
    setBusy('locate');
    setError(null);
    setInlineSaveError(null);
    try {
      const outcome = await resolveTypedAddressOnce(addressResolution.current, {
        stop,
        addressNow: () => draftRef.current[side].address,
        search: (text, sessionToken) => searchWithToken(
          accessToken,
          text,
          side === 'dropoff' ? placeBias(draftRef.current.pickup.latitude, draftRef.current.pickup.longitude) : null,
          sessionToken,
        ),
        resolve: (placeId, sessionToken) => resolveWithToken(accessToken, placeId, sessionToken),
        textSearch: (text) => textSearchWithToken(
          accessToken,
          text,
          side === 'dropoff' ? placeBias(draftRef.current.pickup.latitude, draftRef.current.pickup.longitude) : null,
        ),
        geocode: geocodeManualAddress,
      });
      if (outcome.status === 'stale') return null;
      if (outcome.status === 'unavailable') {
        const message = outcome.reason === 'authentication'
          ? 'Sign in to search for an address.'
          : 'Address search is unavailable. Try again.';
        if (purpose === 'save') setInlineSaveError(message);
        else setError(message);
        return null;
      }
      if (outcome.status === 'failed') {
        if (purpose === 'save') {
          setInlineSaveError(manualPriceBookingsEnabled() ? UNRESOLVED_ADDRESS_SAVE : ADDRESS_NOT_LOCATED);
          return null;
        }
        const decision = unresolvedPickupForContinue({
          side,
          manualPriceEnabled: manualPriceBookingsEnabled(),
          outcome: 'failed',
          hasDispatchArea: side === 'pickup' ? Boolean(draftRef.current.dispatchArea) : Boolean(draftRef.current.dropoffArea),
        });
        if (decision === 'reject') {
          setError(ADDRESS_NOT_LOCATED);
          return null;
        }
        const entered = applyCustomerEntered(stop);
        if (decision === 'dialog') return entered;
        updateStop(side, entered);
        return entered;
      }
      updateStop(side, outcome.stop);
      return outcome.stop;
    } finally {
      setBusy(null);
    }
  }

  async function saveDraftStop(side: 'pickup' | 'dropoff', provided?: StopDraft) {
    await serviceAreaReady();
    const stop = provided ?? draftRef.current[side];
    const choice = { ...inlineSaveChoice[side], label: inlineSaveChoice[side].label ?? 'HOME' };
    if (choice.status !== 'idle' || savingStopRef.current) return;
    savingStopRef.current = true;
    try {
      let currentStop = stop;
      if (!hasSelectedCoordinates(currentStop)) {
        const resolved = await resolveTypedStop(side, currentStop, 'save');
        if (!resolved) return;
        currentStop = resolved;
      }
      const resolvedLatitude = Number(currentStop.latitude);
      const resolvedLongitude = Number(currentStop.longitude);
      if (currentStop.coordinateSource === 'CUSTOMER_ENTERED' || !currentStop.address.trim() || !Number.isFinite(resolvedLatitude) || !Number.isFinite(resolvedLongitude) || Math.abs(resolvedLatitude) > 90 || Math.abs(resolvedLongitude) > 180) {
        setInlineSaveError(currentStop.coordinateSource === 'CUSTOMER_ENTERED' ? UNRESOLVED_ADDRESS_SAVE : ADDRESS_NOT_LOCATED);
        return;
      }
      if (!stop.contactName.trim() || !stop.contactPhone.trim()) {
        setInlineSaveError('Enter the contact name and phone.');
        return;
      }
      const contactPhone = zimbabweMobileE164(stop.contactPhone);
      if (!contactPhone) {
        setInlineSaveError(ZIMBABWE_PHONE_ERROR);
        return;
      }
      const body = saveRequest({
        address: currentStop.address.trim(), latitude: resolvedLatitude, longitude: resolvedLongitude,
        contactName: currentStop.contactName.trim(), contactPhone,
        placeId: currentStop.placeId, coordinateSource: currentStop.coordinateSource ?? 'DEVICE_GEOCODER',
      }, choice);
      if (!body) return;
      setInlineSaveError(null);
      setInlineSaveChoice((current) => ({ ...current, [side]: { ...current[side], status: 'saving' } }));
      setInlineSaveOpen(null);
      try {
        const token = await accessToken();
        if (!token) throw new Error('Your session is unavailable. Please sign in again.');
        await createSavedAddress(token, body);
        savedRefresh.current?.abort();
        const refresh = new AbortController();
        savedRefresh.current = refresh;
        const latest = await loadSessionAddresses(token, refresh.signal, 'explicit');
        setSavedAddresses(latest);
        setInlineSaveChoice((current) => ({ ...current, [side]: { ...current[side], status: 'saved' } }));
        setInlineSaveOpen(null);
      } catch (caught) {
        setInlineSaveChoice((current) => ({ ...current, [side]: { ...current[side], status: 'idle' } }));
        if (!isDiscardedRequest(caught)) setInlineSaveError(deliveryErrorMessage(caught, 'Unable to save address. Try again.'));
      }
    } finally { savingStopRef.current = false; }
  }

  function confirmArea(area: ConfirmedPickupArea | null) {
    const pending = pickupAreaPrompt;
    if (!pending || (pending.side === 'pickup' && !area) || (area && !canConfirmPickupArea(area))) return;
    const { side, stop } = pending;
    if (draftRef.current[side].address !== stop.address) {
      setPickupAreaPrompt(null);
      return;
    }
    setPickupAreaPrompt(null);
    quoteRequest.current += 1;
    setQuote(null);
    setOffer({ text: '', edited: false, pinKey: null });
    if (side === 'dropoff') skippedDropoffArea.current = area ? null : stop.address;
    setDraft((current) => ({
      ...replaceBookingStop(current, side, stop),
      [side === 'pickup' ? 'dispatchArea' : 'dropoffArea']: area,
    }));
    const details = stopEntryError(stop, side === 'pickup' ? 'pickup' : 'drop-off');
    if (details) {
      setError(details);
      return;
    }
    setError(null);
    setStep(side === 'pickup' ? 'destination' : 'parcel');
  }

  function chooseSaved(which: 'pickup' | 'dropoff', entry: SavedAddress) {
    if (which === 'pickup') {
      addressEdited.current = true;
      setLocateError(null);
    }
    updateStop(which, stopFromSavedAddress(draftRef.current[which], entry));
  }

  function goBack() {
    if (leaving.current || retryingRef.current || savingStopRef.current) return;
    const action = bookingBackAction(step, busy);
    if (action === 'blocked') return;
    if (action === 'exit') {
      beginPageTransition(() => navigate('/home'), '/home');
      return;
    }
    setError(null);
    setStep(previousBookingStep(step));
  }

  if (mode === 'unavailable' || (mode === 'unknown' && !accountLoading)) {
    return (
      <section className="book page-stage">
        <div className="book-scroll">
          <div className="book-column">
            <ErrorMessage>{accountError ?? 'Booking is unavailable right now.'}</ErrorMessage>
          </div>
        </div>
      </section>
    );
  }

  // Confirmation is an action on Review, not a separate visible booking stage.
  const progressSteps = BOOKING_STEPS.filter((item) => item !== 'confirm');
  const index = Math.min(bookingStepIndex(step), progressSteps.length - 1);
  const stopLabel = step === 'pickup' ? 'pickup' : step === 'destination' ? 'drop-off' : null;
  const fieldHandled = (stopLabel !== null && stopFieldError(error, stopLabel) !== null) || (step === 'parcel' && parcelFieldError(error) !== null);
  const actionError = fieldHandled ? null : error;
  return (
    <section className="book page-stage">
      <header className="book-header">
        <button type="button" className="book-back" aria-label="Back" disabled={busy !== null || retrying || inlineSaveChoice.pickup.status === 'saving' || inlineSaveChoice.dropoff.status === 'saving'} onClick={goBack}>
          <BackIcon />
        </button>
        <h1>{bookingStepTitle(step)}</h1>
        {stopLabel !== null ? <span className="book-header-step">Step {index + 1} of {progressSteps.length}</span> : null}
      </header>
      <BookScroll>
        <div className="book-column">
          <div className="book-progress" aria-label={`Step ${index + 1} of ${progressSteps.length}`}>
            <div className="book-progress-track">
              {progressSteps.map((item, itemIndex) => (
                <span key={item} className={itemIndex <= index ? 'book-progress-segment is-active' : 'book-progress-segment'} />
              ))}
            </div>
            {stopLabel === null ? <p>Step {index + 1} of {progressSteps.length} · {bookingStepTitle(step)}</p> : null}
          </div>
          {step === 'pickup' || step === 'destination' ? (
            <>
            {savedError ? <ErrorMessage>{savedError}</ErrorMessage> : null}
            <StopForm
              savedAddresses={savedAddresses}
              onSelectSaved={(entry) => chooseSaved(step === 'pickup' ? 'pickup' : 'dropoff', entry)}
              phoneId={step === 'pickup' ? 'pickup-phone' : 'dropoff-phone'}
              label={step === 'pickup' ? 'pickup' : 'drop-off'}
              fieldMessage={stopLabel && stopFieldError(error, stopLabel) ? error : null}
              stop={step === 'pickup' ? draft.pickup : draft.dropoff}
              onChange={(patch) => updateStop(step === 'pickup' ? 'pickup' : 'dropoff', patch)}
              onManualInput={() => { if (step === 'pickup') { addressEdited.current = true; setLocateError(null); } }}
              locating={step === 'pickup' && locating}
              locateError={step === 'pickup' ? locateError : null}
              search={(text, sessionToken, signal) => searchWithToken(accessToken, text, step === 'destination' ? placeBias(draft.pickup.latitude, draft.pickup.longitude) : null, sessionToken, signal)}
              resolve={(placeId, sessionToken, signal) => resolveWithToken(accessToken, placeId, sessionToken, signal)}
            />
            <div className="book-inline-save">
              {!inlineSaveOpen && inlineSaveError ? <ErrorMessage>{inlineSaveError}</ErrorMessage> : null}
              <Button type="button" variant="tertiary" size="compact" className="book-inline-save-toggle" disabled={Boolean(busy) || retrying || inlineSaveChoice.pickup.status === 'saving' || inlineSaveChoice.dropoff.status === 'saving'} onClick={() => { setInlineSaveError(null); setInlineSaveOpen(step === 'pickup' ? 'pickup' : 'dropoff'); }}>
                {inlineSaveChoice[step === 'pickup' ? 'pickup' : 'dropoff'].status === 'saving' ? <><ButtonSpinner />Saving...</> : inlineSaveChoice[step === 'pickup' ? 'pickup' : 'dropoff'].status === 'saved' ? 'Address saved' : 'Save address'}
              </Button>
            </div>
            </>
          ) : null}
          {step === 'parcel' ? <ParcelForm draft={draft} onChange={updateDraft} fieldError={parcelFieldError(error)} /> : null}
          {step === 'review' || step === 'confirm' ? (
            <ReviewForm
              draft={draft}
              quote={quote}
              quoting={busy === 'quote'}
              offerText={offer.text}
              editable={busy === null}
              onOfferChange={(value) => {
                setError(null);
                setOffer((current) => ({ text: offerFieldText(value), edited: true, pinKey: current.pinKey }));
              }}
            />
          ) : null}
          <div className="message-with-action">
          {routeSeconds > 0 ? <div className="offer-response-timer"><span>Request expired. Try again in</span><strong role="timer">{offerResponseLabel(routeSeconds)}</strong></div> : null}
          {actionError ? <ErrorMessage>{actionError}</ErrorMessage> : null}
          <div className="book-actions">
            {step === 'review' || step === 'confirm' ? (
              <Button type="button" disabled={Boolean(busy) || retrying || !quote || routeSeconds > 0} onClick={() => { void confirm(); }}>
                {retrying ? <><ButtonSpinner />{pageActionFeedback('search', true)?.label}</> : busy === 'create' ? <><ButtonSpinner />{pageActionFeedback('book', true)?.label}</> : 'Confirm booking'}
              </Button>
            ) : (
              <Button type="button" disabled={Boolean(busy) || retrying || inlineSaveChoice.pickup.status === 'saving' || inlineSaveChoice.dropoff.status === 'saving'} onClick={() => { void goNext(); }}>
                {busy === 'quote' || busy === 'locate' ? <><ButtonSpinner />{pageActionFeedback('continue', true)?.label}</> : 'Continue'}
              </Button>
            )}
          </div>
          </div>
        </div>
      </BookScroll>
      {existingDialog.mounted && shownExisting ? (
        <div className={motionClass('confirm-dialog-backdrop', 'dialog', existingDialog.visible)} onClick={() => { if (!retrying) setExistingRequest(null); }}>
          <div className="confirm-dialog book-existing-dialog" role="dialog" aria-modal="true" aria-labelledby="book-existing-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="book-existing-title">Request already exists</h2>
            <p>You already requested these addresses.</p>
            {shownExisting.deadline !== null && shownExisting.deadline > routeNow ? (
              <div className="offer-response-timer"><span>Search again in</span><strong role="timer">{offerResponseLabel(Math.ceil((shownExisting.deadline - routeNow) / 1000))}</strong></div>
            ) : null}
            <div className="confirm-dialog-actions">
              <button type="button" className="confirm-keep confirm-dismiss" disabled={retrying} onClick={() => setExistingRequest(null)}>Cancel</button>
              <button type="button" className="confirm-accept" disabled={retrying || (shownExisting.deadline !== null && routeNow < shownExisting.deadline)} onClick={() => { void retryExisting(); }}>Search again</button>
            </div>
          </div>
        </div>
      ) : null}
      {saveDialog.mounted && saveStop && inlineSaveChoice[saveStop].status !== 'saving' ? (
        <div className={motionClass('confirm-dialog-backdrop book-save-dialog-backdrop', 'dialog', saveDialog.visible)} onClick={() => { if (savingStopRef.current) return; setInlineSaveOpen(null); setInlineSaveError(null); }}>
          <div className="confirm-dialog book-save-dialog" role="dialog" aria-modal="true" aria-labelledby="book-save-dialog-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="book-save-dialog-title">Save address</h2>
            <p>Choose a label for this address.</p>
            <div className="book-save-radio-row" role="radiogroup" aria-label="Address label">
              {(['HOME', 'WORK'] as const).map((label) => (
                <label key={label} className="book-save-radio-option">
                  <input type="radio" name="booking-save-label" value={label} checked={(inlineSaveChoice[saveStop].label ?? 'HOME') === label} disabled={inlineSaveChoice[saveStop].status !== 'idle'} onChange={() => setInlineSaveChoice((current) => ({ ...current, [saveStop]: { ...current[saveStop], label } }))} />
                  <span>{label === 'HOME' ? 'Home' : 'Work'}</span>
                </label>
              ))}
            </div>
            {inlineSaveError ? <ErrorMessage>{inlineSaveError}</ErrorMessage> : null}
            <div className="confirm-dialog-actions">
              <button type="button" className="confirm-keep confirm-dismiss" disabled={Boolean(busy)} onClick={() => { setInlineSaveOpen(null); setInlineSaveError(null); }}>Cancel</button>
              <button type="button" className="confirm-accept" disabled={Boolean(busy) || inlineSaveChoice[saveStop].status !== 'idle' || !bookingSaveLabel({ ...inlineSaveChoice[saveStop], label: inlineSaveChoice[saveStop].label ?? 'HOME' })} onClick={() => { void saveDraftStop(saveStop); }}>
                Save address
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {pickupAreaDialog.mounted && shownPickup ? (
        <PickupAreaDialog
          key={shownPickup.side}
          side={shownPickup.side}
          onSkip={shownPickup.side === 'dropoff' ? () => confirmArea(null) : undefined}
          className={motionClass('confirm-dialog-backdrop', 'dialog', pickupAreaDialog.visible)}
          searchAreas={(text, sessionToken, signal) => searchWithAreas(accessToken, text, sessionToken, signal)}
          readArea={(placeId, signal) => areaWithToken(accessToken, placeId, signal)}
          onCancel={() => setPickupAreaPrompt(null)}
          onConfirm={confirmArea}
        />
      ) : null}
    </section>
  );
}

function BookScroll({ children }: { children: ReactNode }) {
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = scroll.current;
    if (!viewport || !element) return undefined;
    const sync = () => {
      const inset = keyboardViewportInset(window.innerHeight, viewport.height, viewport.offsetTop);
      element.style.paddingBottom = `calc(2rem + env(safe-area-inset-bottom) + ${inset}px)`;
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
    };
  }, []);
  return (
    <div ref={scroll} className="book-scroll" style={{ paddingBottom: 'calc(2rem + env(safe-area-inset-bottom) + 0px)' }}>
      {children}
    </div>
  );
}

function emptySaveChoice(): BookingSaveChoice & { status: SaveState } {
  return { label: null, status: 'idle' };
}

function stopFieldError(error: string | null, label: 'pickup' | 'drop-off'): 'address' | 'name' | 'phone' | 'landmark' | null {
  if (!error) return null;
  if (error === `Enter the ${label} address` || error === ADDRESS_NOT_LOCATED) return 'address';
  if (error === 'Hint is too long.' || error === 'Instructions are too long.') return 'landmark';
  if (error === 'Name and surname required.' || error === 'Enter the contact name.') return 'name';
  if (error === 'Enter a phone number.' || error === ZIMBABWE_PHONE_ERROR) return 'phone';
  return null;
}

function parcelFieldError(error: string | null): 'contents' | 'class' | null {
  if (error === 'Choose parcel, document, or food') return 'contents';
  if (error === 'Choose Urgent or Flexible') return 'class';
  return null;
}

function StopForm({
  phoneId,
  savedAddresses,
  onSelectSaved,
  stop,
  onChange,
  onManualInput,
  locating = false,
  locateError = null,
  label,
  fieldMessage = null,
  search,
  resolve,
}: {
  phoneId: string;
  savedAddresses: SavedAddress[];
  onSelectSaved: (entry: SavedAddress) => void;
  stop: StopDraft;
  onChange: (patch: Partial<StopDraft>) => void;
  onManualInput: () => void;
  locating?: boolean;
  locateError?: string | null;
  label: 'pickup' | 'drop-off';
  fieldMessage?: string | null;
  search: (text: string, sessionToken: string, signal?: AbortSignal) => Promise<PlaceSuggestion[]>;
  resolve: (placeId: string, sessionToken: string, signal?: AbortSignal) => Promise<{ label: string; latitude: string; longitude: string; suburb?: string; locality?: string }>;
}) {
  const slot = stopFieldError(fieldMessage, label);
  return (
    <div className="book-fields">
      <div className="book-stop-heading">
        <h2>{label === 'pickup' ? 'Sender details' : 'Recipient details'}</h2>
        <p>{label === 'pickup' ? 'Who is sending the parcel?' : 'Who is receiving the parcel?'}</p>
      </div>
      <AddressField savedAddresses={savedAddresses} onSelectSaved={onSelectSaved} stop={stop} onChange={onChange} onManualInput={onManualInput} locating={locating} locateError={locateError} addressError={slot === 'address' ? fieldMessage : null} searchPlaces={search} resolvePlace={resolve} />
      <label className="field" htmlFor={`${label}-landmark`}>
        Hint (optional)
        <span className="field-control">
        <input id={`${label}-landmark`} value={stop.landmark} maxLength={200} autoComplete="off" placeholder="e.g. Opposite OK Supermarket" aria-invalid={slot === 'landmark' ? true : undefined} aria-describedby={slot === 'landmark' ? `${label}-landmark-error` : undefined} onChange={(event) => onChange({ landmark: event.target.value })} />
        {slot === 'landmark' && fieldMessage ? <ErrorMessage id={`${label}-landmark-error`}>{fieldMessage}</ErrorMessage> : null}
        </span>
      </label>
      <label className="field" htmlFor={`${label}-contact-name`}>
        {label === 'pickup' ? "Sender’s name" : "Recipient’s name"}
        <span className="field-control">
        <input id={`${label}-contact-name`} value={stop.contactName} maxLength={200} autoComplete="off" aria-invalid={slot === 'name' ? true : undefined} aria-describedby={slot === 'name' ? `${label}-contact-name-error` : undefined} onChange={(event) => onChange({ contactName: event.target.value })} />
        {slot === 'name' && fieldMessage ? <ErrorMessage id={`${label}-contact-name-error`}>{fieldMessage}</ErrorMessage> : null}
        </span>
      </label>
      <ZimbabwePhoneField
        id={phoneId}
        label={label === 'pickup' ? "Sender’s phone" : "Recipient’s phone"}
        value={bookingPhoneDisplay(stop.contactPhone)}
        autoComplete="off"
        error={slot === 'phone' ? fieldMessage : null}
        onChange={(local) => onChange({ contactPhone: bookingPhoneStored(local) })}
      />
    </div>
  );
}

function ParcelForm({ draft, onChange, fieldError }: { draft: BookingDraft; onChange: (patch: Partial<BookingDraft>) => void; fieldError: 'contents' | 'class' | null }) {
  const contents = [
    { label: 'Parcel', description: 'Parcel' as const, icon: PARCEL_ICON },
    { label: 'Document', description: 'Document' as const, icon: DOCUMENT_ICON },
    { label: 'Food', description: 'Food' as const, icon: FOOD_ICON },
  ];
  const classes: { value: ServiceClass; label: string }[] = [
    { value: 'FLEXIBLE', label: 'Flexible' },
    { value: 'EXPRESS', label: 'Urgent' },
  ];
  const payments: { value: PaymentMethod; label: string }[] = [
    { value: 'CASH', label: 'Cash' },
    { value: 'ECOCASH', label: 'EcoCash' },
  ];
  const currencies: { value: 'USD' | 'ZWG'; label: string }[] = [
    { value: 'USD', label: 'USD' },
    { value: 'ZWG', label: 'ZiG' },
  ];
  return (
    <div className="book-fields">
      <fieldset className="book-block" aria-describedby={fieldError === 'contents' ? 'parcel-contents-error' : undefined}>
        <legend>What are you sending?</legend>
        <div className="book-squares">
          {contents.map((content) => {
            const selected = draft.description === content.description;
            return (
              <button key={content.description} type="button" aria-pressed={selected} className={selected ? 'is-selected' : undefined} onClick={() => onChange(selectParcelContent(content.description))}>
                <svg className="book-square-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={content.icon} /></svg>
                {content.label}
              </button>
            );
          })}
        </div>
        {fieldError === 'contents' ? <ErrorMessage id="parcel-contents-error">Choose parcel, document, or food</ErrorMessage> : null}
      </fieldset>
      <fieldset className="book-block" aria-describedby={fieldError === 'class' ? 'parcel-class-error' : undefined}>
        <legend>Delivery type</legend>
        <div className="book-choices">
          {classes.map((option) => (
            <label key={option.value}>
              <input type="radio" name="service-class" checked={draft.serviceClass === option.value} onChange={() => onChange({ serviceClass: option.value })} />
              {option.label}
            </label>
          ))}
        </div>
        {fieldError === 'class' ? <ErrorMessage id="parcel-class-error">Choose Urgent or Flexible</ErrorMessage> : null}
      </fieldset>
      <fieldset className="book-block">
        <legend>Currency</legend>
        <div className="book-choices">
          {currencies.map((option) => (
            <label key={option.value}>
              <input type="radio" name="booking-currency" checked={requestBookingCurrency(draft.currency) === option.value} onChange={() => onChange({ currency: option.value })} />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="book-block">
        <legend>Payment method</legend>
        <div className="book-choices">
          {payments.map((option) => (
            <label key={option.value}>
              <input type="radio" name="payment-method" checked={(draft.paymentMethod ?? 'CASH') === option.value} onChange={() => onChange({ paymentMethod: option.value })} />
              {option.label}
            </label>
          ))}
        </div>
        <p className="message message-info">Payment is made directly to the rider.</p>
      </fieldset>
    </div>
  );
}

function ReviewForm({
  draft,
  quote,
  quoting,
  offerText,
  editable,
  onOfferChange,
}: {
  draft: BookingDraft;
  quote: QuotedPrice | null;
  quoting: boolean;
  offerText: string;
  editable: boolean;
  onOfferChange: (value: string) => void;
}) {
  const urgent = draft.serviceClass === 'EXPRESS';
  return (
    <div className="book-review">
      <div className="book-route">
        <StopSummary stop={draft.pickup} dropoff={false} />
        <StopSummary stop={draft.dropoff} dropoff />
      </div>
      <dl className="book-facts">
        <div>
          <ContentMark kind={deliveryContentKind(draft.description)} />
          <dt>Sending</dt>
          <dd>{describeParcel(draft)}</dd>
        </div>
        <div>
          <ReviewIcon path={urgent ? FLASH_ICON : MESSAGE_ICON} />
          <dt>Delivery type</dt>
          <dd>{urgent ? 'Urgent' : 'Flexible'}</dd>
        </div>
        {draft.paymentMethod ? (
          <div>
            <ReviewIcon path={draft.paymentMethod === 'ECOCASH' ? PHONE_ICON : CASH_ICON} />
            <dt>Payment</dt>
            <dd>{paymentMethodLabel(draft.paymentMethod)}</dd>
          </div>
        ) : null}
      </dl>
      <div className="book-price">
        {quoting ? <Loading label="Processing" /> : null}
        {quote && !quoting ? (
          <>
            {quote.suggestedPrice != null && quote.distanceMeters != null ? (
              <div className="book-price-row">
                <div className="book-suggested">
                  <p className="price-label">{quote.estimated ? 'Estimated price' : 'Suggested price'}</p>
                  <strong>{moneyLabel(quote.suggestedPrice, quote.currency)}</strong>
                </div>
                <div className="book-distance">
                  <p>{quote.estimated ? 'Estimated distance' : 'Distance'}</p>
                  <strong>{formatDistance(quote.distanceMeters)}</strong>
                </div>
              </div>
            ) : <p className="message message-info">{MANUAL_PRICE_PROMPT}</p>}
            <label className="book-offer">
              <span>Your offer</span>
              <span className="book-offer-field">
                <span aria-hidden="true">{currencyMark(quote.currency)}</span>
                <input aria-label={`Your offer (${quote.currency === 'ZWG' ? 'ZiG' : 'USD'})`} inputMode="decimal" maxLength={7} value={offerText} disabled={!editable} placeholder="0.00" onChange={(event) => onOfferChange(event.target.value)} />
                {editable ? (
                  <svg className="book-offer-edit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                    <path d="m14.5 5.5 4 4M4 20l4.8-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z" />
                  </svg>
                ) : null}
              </span>
            </label>
          </>
        ) : null}
      </div>
    </div>
  );
}

function StopSummary({ stop, dropoff }: { stop: StopDraft; dropoff: boolean }) {
  const phone = displayPhone(stop.contactPhone);
  return (
    <div className="book-stop">
      <div className="book-stop-copy">
        <p className="stop-address">
          <StopAddressPin dropoff={dropoff} label={dropoff ? 'Drop-off' : 'Pickup'} />
          {deliveryCardAddress(stop.address.trim())}
        </p>
        {stop.landmark.trim() ? <p className="book-stop-contact">{stop.landmark.trim()}</p> : null}
        {stop.instructions.trim() ? <p className="book-stop-contact">{stop.instructions.trim()}</p> : null}
        {stop.contactName.trim() ? <p className="book-stop-contact">{stop.contactName.trim()}</p> : null}
        {phone ? <p>{deliveryContactPhone(stop.contactPhone) ? phone : stop.contactPhone.trim()}</p> : null}
      </div>
    </div>
  );
}

const PARCEL_ICON = 'M21,16.5C21,16.88 20.79,17.21 20.47,17.38L12.57,21.82C12.41,21.94 12.21,22 12,22C11.79,22 11.59,21.94 11.43,21.82L3.53,17.38C3.21,17.21 3,16.88 3,16.5V7.5C3,7.12 3.21,6.79 3.53,6.62L11.43,2.18C11.59,2.06 11.79,2 12,2C12.21,2 12.41,2.06 12.57,2.18L20.47,6.62C20.79,6.79 21,7.12 21,7.5V16.5M12,4.15L10.11,5.22L16,8.61L17.96,7.5L12,4.15M6.04,7.5L12,10.85L13.96,9.75L8.08,6.35L6.04,7.5M5,15.91L11,19.29V12.58L5,9.21V15.91M19,15.91V9.21L13,12.58V19.29L19,15.91Z';
const DOCUMENT_ICON = 'M6,2A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2H6M6,4H13V9H18V20H6V4M8,12V14H16V12H8M8,16V18H13V16H8Z';
const FOOD_ICON = 'M11,9H9V2H7V9H5V2H3V9C3,11.12 4.66,12.84 6.75,12.97V22H9.25V12.97C11.34,12.84 13,11.12 13,9V2H11V9M16,6V14H18.5V22H21V2C18.24,2 16,4.24 16,6Z';
const MESSAGE_ICON = 'M20,2A2,2 0 0,1 22,4V16A2,2 0 0,1 20,18H6L2,22V4C2,2.89 2.9,2 4,2H20M4,4V17.17L5.17,16H20V4H4M6,7H18V9H6V7M6,11H15V13H6V11Z';
const FLASH_ICON = 'M7,2H17L13.5,9H17L10,22V14H7V2M9,4V12H12V14.66L14,11H10.24L13.76,4H9Z';
const CASH_ICON = 'M3,6H21V18H3V6M12,9A3,3 0 0,1 15,12A3,3 0 0,1 12,15A3,3 0 0,1 9,12A3,3 0 0,1 12,9M7,8A2,2 0 0,1 5,10V14A2,2 0 0,1 7,16H17A2,2 0 0,1 19,14V10A2,2 0 0,1 17,8H7Z';
const PHONE_ICON = 'M17,19H7V5H17M17,1H7C5.89,1 5,1.89 5,3V21A2,2 0 0,0 7,23H17A2,2 0 0,0 19,21V3C19,1.89 18.1,1 17,1Z';

function ContentMark({ kind }: { kind: DeliveryContentKind }) {
  const path = kind === 'document' ? DOCUMENT_ICON : kind === 'food' ? FOOD_ICON : PARCEL_ICON;
  return <ReviewIcon path={path} content />;
}

function ReviewIcon({ path, content = false }: { path: string; content?: boolean }) {
  return (
    <svg className={content ? 'book-fact-icon is-content' : 'book-fact-icon'} viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function placeBias(latitude: string, longitude: string): { latitude: number; longitude: number } | null {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) return null;
  return { latitude: lat, longitude: lng };
}

function locatedPoint(stop: { latitude: number | null; longitude: number | null }): { latitude: number; longitude: number } | null {
  if (stop.latitude == null || stop.longitude == null) return null;
  return { latitude: stop.latitude, longitude: stop.longitude };
}

async function searchWithAreas(
  accessToken: () => Promise<string | null>,
  text: string,
  sessionToken: string,
  signal?: AbortSignal,
) {
  const token = await accessToken();
  if (!token) throw new Error('Sign in to search for an address.');
  return searchPickupAreas(token, text, sessionToken, signal);
}

async function areaWithToken(
  accessToken: () => Promise<string | null>,
  placeId: string,
  signal?: AbortSignal,
) {
  const token = await accessToken();
  if (!token) throw new Error('Sign in to search for an address.');
  return readPickupArea(token, placeId, signal);
}

async function searchWithToken(
  accessToken: () => Promise<string | null>,
  text: string,
  bias: { latitude: number; longitude: number } | null,
  sessionToken: string,
  signal?: AbortSignal,
) {
  const token = await accessToken();
  if (!token) throw new Error('Sign in to search for an address.');
  return searchPlaces(token, text, bias, sessionToken, signal);
}

async function textSearchWithToken(
  accessToken: () => Promise<string | null>,
  text: string,
  bias: { latitude: number; longitude: number } | null,
) {
  const token = await accessToken();
  if (!token) throw new Error('Sign in to search for an address.');
  return searchTextPlaces(token, text, bias);
}

async function resolveWithToken(
  accessToken: () => Promise<string | null>,
  placeId: string,
  sessionToken: string,
  signal?: AbortSignal,
) {
  const token = await accessToken();
  if (!token) throw new Error('Sign in to search for an address.');
  return resolvePlace(token, placeId, sessionToken, signal);
}

function geolocationPermission(): Promise<'granted' | 'prompt' | 'denied'> {
  if (!navigator.permissions?.query) return Promise.resolve('prompt');
  return navigator.permissions.query({ name: 'geolocation' }).then((status) => (
    status.state === 'granted' || status.state === 'denied' ? status.state : 'prompt'
  )).catch(() => 'prompt');
}

function requestPosition(options: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject({ code: 2 });
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

function positionAccuracy(position: GeolocationPosition): number | null {
  return Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null;
}

function betterCustomerPosition(current: GeolocationPosition | null, next: GeolocationPosition): GeolocationPosition {
  if (!current) return next;
  const chosen = chooseCustomerAccuracy(positionAccuracy(current), positionAccuracy(next));
  return chosen === positionAccuracy(next) ? next : current;
}

async function readCurrentPosition(trace?: PickupTrace): Promise<GeolocationPosition> {
  let best: GeolocationPosition | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const position = await requestPosition({ enableHighAccuracy: true, timeout: 8000, maximumAge: 0 });
      trace?.fix('reading', position);
      best = betterCustomerPosition(best, position);
      const accuracy = positionAccuracy(best);
      if (accuracy != null && accuracy <= EXACT_CUSTOMER_ACCURACY_METRES) return best;
    } catch (caught) {
      trace?.emit('reading', { reason: 'position-error' });
      lastError = caught;
      const code = typeof caught === 'object' && caught && 'code' in caught ? Number(caught.code) : 2;
      if (!canRetryLocation(geolocationFailure(code))) throw caught;
    }
  }
  if (best && positionAccuracy(best) != null && positionAccuracy(best)! <= MAX_CUSTOMER_ACCURACY_METRES) return best;
  if (lastError) throw lastError;
  throw { code: 2 };
}

async function lookupAddress(
  accessToken: () => Promise<string | null>,
  latitude: number,
  longitude: number,
  signal?: AbortSignal,
  trace?: PickupTrace,
) {
  const token = await accessToken();
  if (!token) return reverseGeocodeOutcome('UNAVAILABLE', null);
  try {
    const found = await reverseGeocodePlace(token, latitude, longitude, signal, trace?.id);
    let choice = {};
    const outcome = reverseGeocodeOutcome(found.status, found.results, trace ? value => { choice = value; } : undefined);
    if (outcome.ok) trace?.emit('outcome', { ...choice, address: outcome.address.display, fullAddress: outcome.address.fullAddress });
    return outcome;
  } catch (caught) {
    if (isDiscardedRequest(caught)) throw caught;
    return reverseGeocodeOutcome('UNAVAILABLE', null);
  }
}


