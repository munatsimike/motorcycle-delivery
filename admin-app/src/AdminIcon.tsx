import type { ReactNode } from 'react';

const shapes = {
  home: <><path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/></>,
  customers: <><circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M17 14a5 5 0 0 1 4 5"/></>,
  rider: <><path d="M4 13v-2a8 8 0 0 1 16 0v2h-7l-3 5H5v-5M4 13h6M10 18l3 2h5"/></>,
  motorcycle: <>
    <circle cx="5" cy="17.5" r="3"/>
    <circle cx="19" cy="17.5" r="3"/>
    <path d="M3 9.5h6l2-2h3.5l2 3-3 2.5H10l-2-2H4M5 17.5l3-6.5m1.5 1.5 1.5 5h3l2.5-6M15 4.5h2l2 13M18 8h2.5v3h-2"/>
  </>,
  parcel: <><path d="m12 3 9 5-9 5-9-5 9-5zM3 8v9l9 5 9-5V8M12 13v9M7.5 5.5l9 5"/></>,
  bell: <><path d="M5 10a7 7 0 0 1 14 0c0 4 1 5 2 7H3c1-2 2-3 2-7M9 20a3 3 0 0 0 6 0"/></>,
  developer: <><path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"/></>,
  settings: <><path d="m10 3-.8 2.5-2 .9-2.4-1.1-2 3.4 2 1.8v3l-2 1.8 2 3.4 2.4-1.1 2 .9L10 21h4l.8-2.5 2-.9 2.4 1.1 2-3.4-2-1.8v-3l2-1.8-2-3.4-2.4 1.1-2-.9L14 3z"/><circle cx="12" cy="12" r="3"/></>,
  wallet: <><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14h2"/></>,
  check: <><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/></>,
  pause: <><circle cx="12" cy="12" r="9"/><path d="M10 9v6m4-6v6"/></>,
  cross: <><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></>,
  alert: <><path d="M12 3 2.5 20h19zM12 9v5m0 3h.01"/></>,
  truck: <><path d="M3 6h11v10H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></>,
  refresh: <><path d="M20 11a8 8 0 1 1-3-5.3L20 9M20 4v5h-5"/></>,
  menu: <><path d="M4 6h16M4 12h16M4 18h16"/></>,
  logout: <><path d="M10 4H4v16h6M10 12h11m-4-4 4 4-4 4"/></>,
} satisfies Record<string, ReactNode>;

export type AdminIconName = keyof typeof shapes;

export function AdminIcon({ name }: { name: AdminIconName }) {
  return <svg className="admin-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{shapes[name]}</svg>;
}
