import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { beginPreparedPageTransition, samePageLink } from '../motion/pageTransition';
import { DIALOG_CLOSE_MS, motionClass, usePresence } from '../motion/usePresence';
import { OfflineNotice } from '../components/OfflineNotice';
import { SuccessToastHost } from '../components/SuccessToastHost';
import { InstallPromptHost } from '../pwa/InstallPromptHost';
import { CustomerPush } from '../pwa/CustomerPush';
import { UpdateNotice } from '../components/UpdateNotice';
import { Loading } from '../components/Loading';
import { CreateAccountPage } from '../pages/CreateAccountPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { SignInPage } from '../pages/SignInPage';
import { WelcomePage } from '../pages/WelcomePage';
import { LazyScreen } from './lazyPages';
import {
  loadAddressEditorPage,
  loadAddressesPage,
  loadBookPage,
  loadDeliveriesPage,
  loadDeliveryDetailsPage,
  loadHomePage,
  loadHelpSupportPage,
  loadProfilePage,
  prefetchHomePage,
} from './lazyRoute';
import { readPersistedSession } from '../auth/contracts';
import { useSession } from '../auth/sessionContext';
import { clearReturnPath, readReturnPath, rememberReturnPath } from '../auth/returnPath';
import { customerLogoutHeld, holdCustomerLogout, subscribeCustomerLogoutHold } from '../auth/logoutHold';
import { shouldPrefetchHome, signedOutDestination, visibleTreeDuringLogout } from './navigation';
import { ScreenErrorBoundary } from './screenError';
import { Shell } from './Shell';
import { clearReplacementSignOut, replacementSignOutPending, subscribeReplacementSignOut } from '../auth/replacementSignOut';
import { applyStatusBarColor, showsWelcomeStatusBar, statusBarColor } from '../theme/appearance';
import { useAppearance } from '../theme/appearanceContext';

export function App() {
  const { status } = useSession();
  const logoutHold = useSyncExternalStore(subscribeCustomerLogoutHold, customerLogoutHeld, () => false);
  const tree = visibleTreeDuringLogout(status, logoutHold);
  useEffect(() => {
    prefetchStoredHome();
  }, []);

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <StatusBarColor />
      <PageTransitionLinks />
      <OfflineNotice />
      <UpdateNotice />
      <CustomerPush />
      <SuccessToastHost />
      <InstallPromptHost />
      {tree === 'session-check' ? <SessionCheck /> : tree === 'signed-in' ? <SignedInRoutes /> : <SignedOutRoutes />}
      {status === 'signed-out' ? <ReplacementSignOutDialog /> : null}
    </>
  );
}

function StatusBarColor() {
  const { pathname } = useLocation();
  const { scheme } = useAppearance();
  const { status } = useSession();
  const logoutHold = useSyncExternalStore(subscribeCustomerLogoutHold, customerLogoutHeld, () => false);
  useLayoutEffect(() => {
    if (logoutHold && pathname === '/' && status === 'signed-out') holdCustomerLogout(false);
  }, [logoutHold, pathname, status]);
  useLayoutEffect(() => {
    let restoring = false;
    if (status === 'loading') {
      try {
        restoring = readPersistedSession(localStorage, sessionStorage) !== null;
      } catch {
        restoring = false;
      }
    }
    applyStatusBarColor(statusBarColor(scheme, showsWelcomeStatusBar(pathname, status, restoring)));
  }, [pathname, scheme, status]);
  return null;
}

function PageTransitionLinks() {
  const navigate = useNavigate();
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#')) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin || samePageLink(url)) return;
      event.preventDefault();
      event.stopPropagation();
      const destination = `${url.pathname}${url.search}${url.hash}`;
      void openPreparedRoute(url.pathname, () => navigate(destination), `${url.pathname}${url.search}`);
    }
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [navigate]);
  return null;
}

function ReplacementSignOutDialog() {
  const open = useSyncExternalStore(subscribeReplacementSignOut, replacementSignOutPending, () => false);
  const motion = usePresence(open, DIALOG_CLOSE_MS);
  if (!motion.mounted) return null;
  return (
    <div className={motionClass('confirm-dialog-backdrop', 'dialog', motion.visible)}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="signed-out-title" aria-describedby="signed-out-copy">
        <h2 id="signed-out-title">Signed out</h2>
        <p id="signed-out-copy">Your account was signed in on another device. Please sign in again to continue.</p>
        <div className="confirm-dialog-actions">
          <button type="button" className="confirm-accept" onClick={clearReplacementSignOut}>OK</button>
        </div>
      </div>
    </div>
  );
}

function SessionCheck() {
  return (
    <div className="auth-screen page-stage">
      <Loading label="Checking your session" />
    </div>
  );
}

function SignedOutRoutes() {
  return (
    <Routes>
      <Route path="/" element={<ScreenErrorBoundary><WelcomePage /></ScreenErrorBoundary>} />
      <Route path="/sign-in" element={<ScreenErrorBoundary><SignInPage /></ScreenErrorBoundary>} />
      <Route path="/create-account" element={<ScreenErrorBoundary><CreateAccountPage /></ScreenErrorBoundary>} />
      <Route path="*" element={<ScreenErrorBoundary><SignedOutFallback /></ScreenErrorBoundary>} />
    </Routes>
  );
}

function SignedOutFallback() {
  const location = useLocation();
  const destination = signedOutDestination(location.pathname);
  if (destination) {
    rememberReturnPath(location.pathname);
    return <Navigate to={destination} replace state={{ from: location.pathname }} />;
  }
  return <NotFoundPage />;
}

function SignedInRoutes() {
  return (
    <ScreenErrorBoundary>
      <Routes>
        <Route path="/" element={<SignedInHomeRedirect />} />
        <Route path="/sign-in" element={<SignedInHomeRedirect />} />
        <Route path="/create-account" element={<SignedInHomeRedirect />} />
        <Route element={<Shell />}>
          <Route path="/home" element={<LazyScreen load={loadHomePage} />} />
          <Route path="/deliveries" element={<LazyScreen load={loadDeliveriesPage} />} />
          <Route path="/more" element={<LazyScreen load={loadProfilePage} />} />
          <Route path="/profile" element={<Navigate to="/more" replace />} />
        </Route>
        <Route path="/help-support" element={<><ConsumedReturnPath /><LazyScreen load={loadHelpSupportPage} /></>} />
        <Route path="/book" element={<><ConsumedReturnPath /><LazyScreen load={loadBookPage} /></>} />
        <Route path="/addresses" element={<><ConsumedReturnPath /><LazyScreen load={loadAddressesPage} /></>} />
        <Route path="/addresses/new" element={<><ConsumedReturnPath /><LazyScreen load={loadAddressEditorPage} /></>} />
        <Route path="/addresses/:id" element={<><ConsumedReturnPath /><LazyScreen load={loadAddressEditorPage} /></>} />
        <Route path="/deliveries/:id" element={<><ConsumedReturnPath /><LazyScreen load={loadDeliveryDetailsPage} /></>} />
        <Route path="*" element={<NotFoundPage home />} />
      </Routes>
    </ScreenErrorBoundary>
  );
}

function SignedInHomeRedirect() {
  const location = useLocation();
  const leaving = isLeavingAccount(location.state);
  const returnPath = readReturnPath() ?? '/home';
  useEffect(() => {
    if (!leaving) {
      clearReturnPath();
    }
  }, [leaving]);
  if (leaving) {
    return <WelcomePage />;
  }
  return <Navigate to={returnPath} replace />;
}

function ConsumedReturnPath() {
  const location = useLocation();
  useEffect(() => {
    const stored = readReturnPath();
    if (stored && location.pathname === stored) clearReturnPath();
  }, [location.pathname]);
  return null;
}

async function openPreparedRoute(pathname: string, update: () => void, destination = pathname): Promise<void> {
  await beginPreparedPageTransition(pathname, update, destination);
}

function prefetchStoredHome(): void {
  try {
    if (typeof localStorage === 'undefined' || typeof window === 'undefined') return;
    const legacy = typeof sessionStorage === 'undefined' ? null : sessionStorage;
    const hasStoredSession = readPersistedSession(localStorage, legacy) !== null;
    if (shouldPrefetchHome(window.location.pathname, hasStoredSession)) prefetchHomePage();
  } catch {
    // Blocked storage should not stop the welcome screen.
  }
}

function isLeavingAccount(state: unknown): boolean {
  return Boolean(state && typeof state === 'object' && 'leftAccount' in state && state.leftAccount === true);
}
