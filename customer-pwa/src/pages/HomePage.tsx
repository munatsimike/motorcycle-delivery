import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../components/Button';
import { CrosshairIcon } from '../components/CrosshairIcon';
import riderCutout from '../assets/rider-cutout.webp';
import { readPersistedSession } from '../auth/contracts';
import { firebasePushConfigured } from '../config/firebaseWeb';
import { LocationNotice } from '../home/HomeLocationNotice';
import {
  dismissLocationNotice,
  homeLocationNoticeVisible,
  locationEnableAction,
  locationIsDisabled,
  locationNoticeWasDismissed,
  readGeolocationPermission,
  showHomeRecenter,
} from '../home/locationNotice';
import { nearbyHomeCountLabel } from '../home/nearby';
import { useCustomerHome } from '../home/useCustomerHome';
import {
  bookingPushAlreadyAsked,
  notificationAccountIdFromAccessToken,
  pushNotificationsDisabled,
  rememberBookingPushAsked,
  requestBookingPushPermission,
} from '../pwa/pushPolicy';
import { readCustomerPushPermission, requestCustomerPushPermission } from '../pwa/pushPermission';

export function HomePage() {
  const [mapNode, setMapNode] = useState<HTMLDivElement | null>(null);
  const [cardHeight, setCardHeight] = useState(0);
  const cardRef = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const measure = () => setCardHeight(node.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const home = useCustomerHome(mapNode, cardHeight);
  const navigate = useNavigate();
  const openingBooking = useRef(false);
  const settingsReturn = useRef<(() => void) | null>(null);
  const [noticeDismissed, setNoticeDismissed] = useState(locationNoticeWasDismissed);
  useEffect(() => () => settingsReturn.current?.(), []);
  const showLocationNotice = !noticeDismissed && homeLocationNoticeVisible(home.availability.status, home.locationRequestPending);
  async function enableLocation() {
    const status = home.availability.status;
    if (home.locationRequestPending || !locationIsDisabled(status)) return;
    const permission = await readGeolocationPermission(navigator.permissions);
    const action = locationEnableAction(permission, status, navigator.userAgent);
    if (action.type === 'settings') {
      settingsReturn.current?.();
      const retryOnReturn = () => {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', retryOnReturn);
        settingsReturn.current = null;
        home.retry();
      };
      settingsReturn.current = () => document.removeEventListener('visibilitychange', retryOnReturn);
      document.addEventListener('visibilitychange', retryOnReturn);
      window.location.assign(action.url);
      return;
    }
    home.retry();
  }
  function dismissNotice() {
    dismissLocationNotice();
    setNoticeDismissed(true);
  }
  function sendParcel() {
    if (openingBooking.current) return;
    const accountId = notificationAccountIdFromAccessToken(
      readPersistedSession(localStorage)?.accessToken ?? null,
    );
    const pending = requestBookingPushPermission({
      configured: firebasePushConfigured(),
      permission: readCustomerPushPermission(),
      alreadyAsked: bookingPushAlreadyAsked(localStorage),
      explicitlyDisabled: pushNotificationsDisabled(localStorage, accountId),
      remember: () => rememberBookingPushAsked(localStorage),
      request: requestCustomerPushPermission,
    });
    if (!pending) {
      navigate('/book');
      return;
    }
    openingBooking.current = true;
    void pending.finally(() => navigate('/book'));
  }
  const loading = home.availability.status === 'loading' || (home.locationRequestPending && home.availability.status !== 'ready');
  const actionable = !loading && home.availability.status !== 'ready';
  const label = nearbyHomeCountLabel(home.availability);
  const ridersAvailable = home.availability.status === 'ready' && home.availability.count > 0;
  const dot = ridersAvailable ? '#23A35D' : '#C9A76A';

  return (
    <main id="main" className="home">
      <div className={home.mapProblem ? 'home-map is-unavailable' : 'home-map'}>
        <div ref={setMapNode} className="home-map-canvas" />
        {home.mapProblem ? <p className="home-map-note">{home.mapProblem}</p> : null}
        {showLocationNotice ? <LocationNotice onEnable={() => { void enableLocation(); }} onDismiss={dismissNotice} /> : null}
      </div>
      {showHomeRecenter(!home.mapProblem) ? (
        <button
          type="button"
          className="home-recenter"
          style={{ bottom: cardHeight + 18 }}
          aria-label={home.customer ? 'Recenter map' : 'Find my location'}
          onClick={home.recenter}
        >
          <CrosshairIcon />
        </button>
      ) : null}
      <section ref={cardRef} className="home-card" aria-label="Nearby riders">
        <div className="home-card-outline" aria-hidden="true">
          <span className="home-card-corner home-card-corner-left" />
          <span className="home-card-line" />
          <span className="home-card-corner home-card-corner-right" />
        </div>
        <div className="home-intro">
          <div className="home-copy">
            <h1 className="home-title">Nearby riders</h1>
            {loading ? (
              <p className="home-status" role="status">
                <span className="home-spinner" aria-hidden="true" />
                Checking nearby riders
              </p>
            ) : (
              <button
                type="button"
                className={ridersAvailable || home.availability.status !== 'ready' ? 'home-status' : 'home-status is-empty'}
                role="status"
                disabled={!actionable}
                aria-label={label}
                onClick={actionable ? home.retry : undefined}
              >
                <span className="home-dot" style={{ backgroundColor: dot }} />
                <span>{label}</span>
              </button>
            )}
            <p className="home-helper">Find a rider for your parcel.</p>
          </div>
          <img className="home-rider" src={riderCutout} alt="" />
        </div>
        <Button onClick={sendParcel}>
          <SendIcon />
          Send a Parcel
        </Button>
      </section>
    </main>
  );
}

function SendIcon() {
  return (
    <svg className="home-send-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 3v7l15 2L2 14v7l21-9L2 3zm2 3.03 7.5 3.22L4 8.25V6.03zM11.5 14.75 4 17.97v-2.22l7.5-1z" />
    </svg>
  );
}
