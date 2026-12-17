import { useCallback, useRef, useState } from 'react';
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
  locationIsDisabled,
  locationNoticeWasDismissed,
  showHomeRecenter,
} from '../home/locationNotice';
import { nearbyHomeCountLabel } from '../home/nearby';
import { useCustomerHome } from '../home/useCustomerHome';
import { useLocationRecovery } from '../home/useLocationRecovery';
import { LocationRecoverySheet } from '../home/LocationRecoverySheet';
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
  const [noticeDismissed, setNoticeDismissed] = useState(locationNoticeWasDismissed);
  const recovery = useLocationRecovery(home.applyRecoveredLocation);
  const locationPending = home.locationRequestPending || recovery.busy;
  const locationDisabled = locationIsDisabled(home.availability.status);
  const showLocationNotice = !noticeDismissed && homeLocationNoticeVisible(home.availability.status, locationPending);

  function dismissNotice() {
    dismissLocationNotice();
    setNoticeDismissed(true);
  }
  function enableLocation() {
    if (locationPending || !locationDisabled) return;
    // The automatic notice is consumed; every explicit entry point goes straight
    // to the browser. The shared recovery flow handles a refused request.
    dismissNotice();
    recovery.enable();
  }
  function recenterMap() {
    if (locationDisabled) {
      enableLocation();
      return;
    }
    home.recenter();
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
  const loading = home.availability.status === 'loading' || (locationPending && home.availability.status !== 'ready');
  const actionable = !loading && home.availability.status !== 'ready';
  const label = nearbyHomeCountLabel(home.availability);
  const ridersAvailable = home.availability.status === 'ready' && home.availability.count > 0;
  const dot = ridersAvailable ? '#23A35D' : '#C9A76A';

  return (
    <main id="main" className="home">
      <div className={home.mapProblem ? 'home-map is-unavailable' : 'home-map'}>
        <div ref={setMapNode} className="home-map-canvas" />
        {home.mapProblem ? <p className="home-map-note">{home.mapProblem}</p> : null}
        {showLocationNotice ? <LocationNotice onEnable={enableLocation} onDismiss={dismissNotice} /> : null}
      </div>
      {showHomeRecenter(!home.mapProblem) ? (
        <button
          type="button"
          className="home-recenter"
          style={{ bottom: cardHeight + 18 }}
          aria-label={home.customer ? 'Recenter map' : 'Find my location'}
          onClick={recenterMap}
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
                role={actionable ? undefined : 'status'}
                disabled={!actionable}
                aria-label={label}
                onClick={actionable ? (locationDisabled ? enableLocation : home.retry) : undefined}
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
      <LocationRecoverySheet guide={recovery.guide} onDismiss={recovery.dismissGuide} />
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
