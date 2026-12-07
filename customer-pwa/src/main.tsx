import { StrictMode, useEffect, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './app/App';
import {
  customerAppVisibility,
  readCustomerMobileAccess,
  setCustomerBackgroundPaused,
  subscribeCustomerMobileAccess,
} from './app/mobileAccess';
import { MobileOnlyScreen } from './components/MobileOnlyScreen';
import { SessionProvider } from './auth/SessionProvider';
import { loadServiceAreaMode } from './config/serviceArea';
import { AppearanceProvider } from './theme/AppearanceProvider';
import './pwa';
import './styles/app.css';

function CustomerAccess() {
  const allowed = useSyncExternalStore(subscribeCustomerMobileAccess, readCustomerMobileAccess, () => false);
  const mounted = useRef(false);
  if (allowed) mounted.current = true;
  const view = customerAppVisibility(allowed, mounted.current);
  useEffect(() => {
    document.documentElement.classList.toggle('is-desktop-blocked', view.showRestriction);
    setCustomerBackgroundPaused(view.showRestriction);
    return () => {
      document.documentElement.classList.remove('is-desktop-blocked');
      setCustomerBackgroundPaused(false);
    };
  }, [view.showRestriction]);
  return (
    <>
      {view.showApp ? (
        <div className="customer-app" inert={view.showRestriction ? true : undefined} aria-hidden={view.showRestriction || undefined}>
          <BrowserRouter>
            <AppearanceProvider>
              <SessionProvider>
                <App />
              </SessionProvider>
            </AppearanceProvider>
          </BrowserRouter>
        </div>
      ) : null}
      {view.showRestriction ? <MobileOnlyScreen overlay={view.showApp} /> : null}
    </>
  );
}

void loadServiceAreaMode().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CustomerAccess />
    </StrictMode>,
  );
});
