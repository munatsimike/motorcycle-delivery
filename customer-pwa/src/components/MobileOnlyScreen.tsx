import { BrandLogo } from './BrandLogo';
import { CUSTOMER_APP_URL } from '../app/mobileAccess';
import { qrMatrix } from '../app/qrCode';

const QUIET_ZONE = 4;

export function MobileOnlyScreen({ overlay = false }: { overlay?: boolean }) {
  const matrix = qrMatrix(CUSTOMER_APP_URL);
  const size = matrix.length + QUIET_ZONE * 2;
  const Tag = overlay ? 'div' : 'main';
  return (
    <Tag
      id={overlay ? undefined : 'main'}
      className="mobile-only"
      role={overlay ? 'dialog' : undefined}
      aria-modal={overlay ? true : undefined}
      aria-labelledby="mobile-only-title"
    >
      <div className="mobile-only-card">
        <BrandLogo />
        <svg className="mobile-only-phone" viewBox="0 0 48 48" aria-hidden="true">
          <rect x="14" y="6" width="20" height="36" rx="4" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="24" cy="36" r="1.5" fill="currentColor" />
        </svg>
        <h1 id="mobile-only-title">Riders is designed for mobile</h1>
        <p>Open Riders on your smartphone to book and track your deliveries.</p>
        <svg className="mobile-only-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`QR code for ${CUSTOMER_APP_URL}`}>
          <rect width={size} height={size} fill="var(--background)" />
          {matrix.flatMap((row, y) => row.flatMap((dark, x) => (
            dark ? <rect key={`${x}-${y}`} x={x + QUIET_ZONE} y={y + QUIET_ZONE} width="1" height="1" fill="var(--text)" /> : []
          )))}
        </svg>
        <a className="mobile-only-address" href={CUSTOMER_APP_URL}>{CUSTOMER_APP_URL}</a>
      </div>
    </Tag>
  );
}
