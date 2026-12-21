import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useLocation } from 'react-router-dom';
import brandR from '../assets/riders-brand-r.webp';
import { currentSuccessToast, subscribeSuccessToast } from '../components/successToast';
import { readMobileAccessSignals, subscribeCustomerMobileAccess } from '../app/mobileAccess';
import {
  INSTALL_TOAST_MOTION_MS,
  INSTALL_TOAST_MS,
  installMenuAvailable,
  installPromptSnapshot,
  installSurface,
  installToastVisible,
  isIosInstallDevice,
  readInstallDismissedUntil,
  requestAppInstall,
  subscribeInstallPrompt,
  writeInstallDismissal,
} from './installPrompt';

const OVERLAY = [
  '.confirm-dialog-backdrop',
  '.deliveries-sheet-backdrop',
  '.profile-sheet-backdrop',
  '.book-address-selection',
  '.success-toast-host',
  '.banner-update-host',
  '.notification-reminder-host',
  '.rider-confirmed-backdrop',
].join(', ');

export function InstallPromptHost() {
  const { pathname, search } = useLocation();
  const prompt = useSyncExternalStore(subscribeInstallPrompt, installPromptSnapshot, () => ({ available: false, installed: false }));
  const successToast = useSyncExternalStore(subscribeSuccessToast, currentSuccessToast, () => null);
  const standalone = useSyncExternalStore(subscribeCustomerMobileAccess, () => readMobileAccessSignals().standalone, () => false);
  const iosDevice = useIosInstallDevice();
  const overlay = useOverlayOpen();
  const [dismissedUntil, setDismissedUntil] = useState(() => readInstallDismissedUntil(browserStorage()));
  const [rendered, setRendered] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const visible = installToastVisible({
    available: prompt.available,
    standalone,
    iosDevice,
    surface: installSurface(pathname, search),
    now: Date.now(),
    dismissedUntil,
    blockedByOverlay: overlay || successToast !== null,
  });

  useEffect(() => {
    if (visible) {
      setRendered(true);
      setLeaving(false);
      return;
    }
    if (rendered) setLeaving(true);
  }, [rendered, visible]);

  useEffect(() => {
    if (!visible) return undefined;
    const timer = window.setTimeout(() => dismiss(false), INSTALL_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [visible, pathname, search]);

  useEffect(() => {
    if (!leaving) return undefined;
    const timer = window.setTimeout(() => {
      setRendered(false);
      setLeaving(false);
    }, INSTALL_TOAST_MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  function dismiss(thenInstall: boolean) {
    if (thenInstall) void requestAppInstall();
    const until = writeInstallDismissal(browserStorage(), Date.now());
    setDismissedUntil(until);
  }

  if (!rendered) return null;

  return (
    <div
      className={leaving ? 'install-toast-host is-leaving' : 'install-toast-host is-visible'}
      style={{ '--install-toast-banner-offset': `${overlayOffset()}px` } as CSSProperties}
    >
      <div className="install-toast" role="status" aria-live="polite">
        <img className="install-toast-logo" src={brandR} alt="" width={36} height={28} />
        <p>
          <strong>Install Riders</strong>
          <span>Quick access from your home screen.</span>
        </p>
        <button type="button" className="install-toast-action" onClick={() => dismiss(true)}>Install</button>
        <button type="button" className="install-toast-close" aria-label="Dismiss install prompt" onClick={() => dismiss(false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
    </div>
  );
}

export function useIosInstallDevice() {
  return useSyncExternalStore(
    subscribeCustomerMobileAccess,
    () => isIosInstallDevice(readMobileAccessSignals().userAgent),
    () => false,
  );
}

export function useInstallPromptAvailable() {
  const prompt = useSyncExternalStore(subscribeInstallPrompt, installPromptSnapshot, () => ({ available: false, installed: false }));
  const standalone = useSyncExternalStore(subscribeCustomerMobileAccess, () => readMobileAccessSignals().standalone, () => false);
  const iosDevice = useIosInstallDevice();
  return installMenuAvailable(prompt.available, standalone, iosDevice);
}

function useOverlayOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(document.querySelector(OVERLAY) instanceof Element);
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return open;
}

function overlayOffset() {
  return [...document.querySelectorAll('.banner')].reduce((sum, node) => {
    return sum + (node instanceof HTMLElement ? node.offsetHeight : 0);
  }, 0);
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
