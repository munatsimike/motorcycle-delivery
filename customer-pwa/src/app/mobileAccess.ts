export const CUSTOMER_APP_URL = 'https://app.riders.co.zw/';

/** Phones, including landscape, stay under this shorter-side length. iPad mini starts at 744. */
export const PHONE_SHORT_SIDE_MAX_PX = 500;

export const MOBILE_ACCESS_EVENT = 'riders-mobile-access';

export type MobileAccessSignals = {
  viewportWidth: number;
  viewportHeight: number;
  /** Device screen in CSS pixels. Pinch zoom does not change this. */
  screenWidth: number;
  screenHeight: number;
  /** Primary pointing device is a finger, not a mouse or trackpad. */
  coarsePointer: boolean;
  /** The primary device cannot hover. A Bluetooth mouse on a phone can fail this. */
  hoverNone: boolean;
  userAgent: string;
  /** Installed PWA. This never grants access by itself and never blocks a phone. */
  standalone: boolean;
};

export function isPhoneUserAgent(userAgent: string): boolean {
  if (/iPad|Tablet|PlayBook|Silk\/|Kindle/i.test(userAgent)) return false;
  if (/Android/i.test(userAgent) && !/Mobile/i.test(userAgent)) return false;
  if (/iPhone|iPod/i.test(userAgent)) return true;
  return /Android/i.test(userAgent) && /Mobile/i.test(userAgent);
}

function phoneSized(signals: MobileAccessSignals): boolean {
  const viewportShort = Math.min(signals.viewportWidth, signals.viewportHeight);
  const screenShort = Math.min(signals.screenWidth, signals.screenHeight);
  const fits = (side: number) => side > 0 && side <= PHONE_SHORT_SIDE_MAX_PX;
  // Browser zoom changes the viewport. The screen size still identifies the phone.
  return fits(viewportShort) || fits(screenShort);
}

function isTabletOrDesktopUserAgent(userAgent: string): boolean {
  if (/iPad|Tablet|PlayBook|Silk\/|Kindle/i.test(userAgent)) return true;
  if (/Android/i.test(userAgent) && !/Mobile/i.test(userAgent)) return true;
  return /Windows NT|Macintosh|X11;|CrOS/i.test(userAgent);
}

/**
 * A phone browser or an installed phone PWA.
 * A narrow desktop window is not enough: its user agent and screen are not a phone.
 * Landscape is allowed because only the shorter side is limited.
 * A Bluetooth mouse or browser zoom does not reject an iPhone or Android phone.
 */
export function isCustomerMobileAllowed(signals: MobileAccessSignals): boolean {
  if (!phoneSized(signals)) return false;
  if (isPhoneUserAgent(signals.userAgent)) return true;
  return signals.standalone && signals.coarsePointer && signals.hoverNone && !isTabletOrDesktopUserAgent(signals.userAgent);
}

let backgroundPaused = false;
const backgroundListeners = new Set<() => void>();

/** False while the desktop restriction is showing, so mounted screens keep their state without polling. */
export function customerBackgroundAllowed(): boolean {
  return !backgroundPaused;
}

export function setCustomerBackgroundPaused(paused: boolean): void {
  if (backgroundPaused === paused) return;
  backgroundPaused = paused;
  for (const listener of backgroundListeners) listener();
}

export function subscribeBackgroundAccess(listener: () => void): () => void {
  backgroundListeners.add(listener);
  return () => backgroundListeners.delete(listener);
}

/** Keep an already opened customer app mounted so a resize does not drop its booking draft. */
export function customerAppVisibility(allowed: boolean, alreadyMounted: boolean): { showApp: boolean; showRestriction: boolean } {
  return {
    showApp: allowed || alreadyMounted,
    showRestriction: !allowed,
  };
}

export function readMobileAccessSignals(): MobileAccessSignals {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    coarsePointer: window.matchMedia('(pointer: coarse)').matches,
    hoverNone: window.matchMedia('(hover: none)').matches,
    userAgent: navigator.userAgent,
    standalone: window.matchMedia('(display-mode: standalone)').matches
      || window.matchMedia('(display-mode: fullscreen)').matches
      || nav.standalone === true,
  };
}

export function readCustomerMobileAccess(): boolean {
  return isCustomerMobileAllowed(readMobileAccessSignals());
}

export function subscribeCustomerMobileAccess(onChange: () => void): () => void {
  const queries = [
    '(pointer: coarse)',
    '(hover: none)',
    '(display-mode: standalone)',
    '(display-mode: fullscreen)',
  ].map((query) => window.matchMedia(query));
  const notify = () => onChange();
  for (const query of queries) query.addEventListener('change', notify);
  window.addEventListener('resize', notify);
  window.addEventListener('orientationchange', notify);
  return () => {
    for (const query of queries) query.removeEventListener('change', notify);
    window.removeEventListener('resize', notify);
    window.removeEventListener('orientationchange', notify);
  };
}
