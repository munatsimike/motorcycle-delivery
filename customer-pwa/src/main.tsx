import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './app/App';
import { SessionProvider } from './auth/SessionProvider';
import { loadServiceAreaMode } from './config/serviceArea';
import { AppearanceProvider } from './theme/AppearanceProvider';
import './pwa';
import './styles/app.css';

function CustomerAccess() {
  return (
    <div className="customer-app">
      <BrowserRouter>
        <AppearanceProvider>
          <SessionProvider>
            <App />
          </SessionProvider>
        </AppearanceProvider>
      </BrowserRouter>
    </div>
  );
}

void loadServiceAreaMode().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CustomerAccess />
    </StrictMode>,
  );
});
