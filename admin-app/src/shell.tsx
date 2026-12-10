import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from './auth';
import { useDeveloperToolsAccess } from './pages/DeveloperTools';
import { AdminIcon } from './AdminIcon';
import brandR from './assets/riders-brand-r.webp';
import riderCutout from './assets/rider-cutout.webp';

const LINKS = [
  ['/', 'Overview', 'home'],
  ['/customers', 'Customers', 'customers'],
  ['/riders', 'Riders', 'rider'],
  ['/motorcycles', 'Motorcycles', 'motorcycle'],
  ['/deliveries', 'Deliveries', 'parcel'],
  ['/wallet/ecocash-payments', 'Wallet', 'wallet'],
  ['/notifications', 'Notifications', 'bell'],
  ['/settings', 'Settings', 'settings'],
] as const;

export function Shell() {
  const auth = useAuth();
  const developerToolsAccess = useDeveloperToolsAccess();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  async function logout() {
    const result = await auth.logout();
    navigate('/sign-in', {
      replace: true,
      state: result.serverRevoked ? null : { notice: 'This browser was signed out. The server may still have this session.' },
    });
  }

  return (
    <div className="shell">
      <a className="skip" href="#content">Skip to content</a>
      {open ? <button className="scrim" type="button" aria-label="Close menu" onClick={() => setOpen(false)} /> : null}
      <aside className={open ? 'sidebar open' : 'sidebar'}>
        <div className="sidebar-brand" aria-label="Riders Delivery Admin">
          <svg className="sidebar-brand-wave" viewBox="0 0 240 152" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <path fill="#55C879" d="M0 0H240V55C225 92 174 124 105 127C60 129 15 114 0 152Z" />
            <path fill="#FFFFFF" d="M0 0H240V49C225 86 174 120 105 123C60 125 15 110 0 147Z" />
          </svg>
          <div className="sidebar-brand-wordmark" aria-hidden="true">
            <img src={brandR} alt="" width={50} height={40} />
            <div className="sidebar-brand-type"><strong>iders</strong><span>DELIVERY</span></div>
          </div>
          <span className="sidebar-brand-caption" aria-hidden="true">Admin</span>
        </div>
        <nav aria-label="Administration">
          {LINKS.map(([to, name, icon]) => (
            <NavLink key={to} to={to} end={to === '/'} onClick={() => setOpen(false)}><AdminIcon name={icon}/><span>{name}</span></NavLink>
          ))}
          {developerToolsAccess ? <NavLink to="/developer-tools" onClick={() => setOpen(false)}><AdminIcon name="developer"/><span>Developer Tools</span></NavLink> : null}
        </nav>
        <footer>
          <img className="sidebar-rider" src={riderCutout} alt="" width={180} height={161} />
          <button className="button-secondary" type="button" onClick={() => void logout()}><AdminIcon name="logout"/>Log out</button>
        </footer>
      </aside>
      <div className="workspace">
        <button className="menu-button" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}><AdminIcon name="menu"/>Menu</button>
        <main id="content">
          <Outlet context={developerToolsAccess} />
        </main>
      </div>
    </div>
  );
}
