import { deliveryCardAddress } from './rules';
import { visibleStopHint } from './stopHint';

export function DeliveryStopContent({ address, name, dropoff, hint }: { address: string; name?: string | null; dropoff: boolean; hint?: string | null }) {
  const contact = name?.trim();
  const shownHint = visibleStopHint(hint);
  const addressLine = (
    <span className="stop-address">
      <StopAddressPin dropoff={dropoff} />
      {deliveryCardAddress(address)}
    </span>
  );

  if (!contact && !shownHint) return addressLine;
  return (
    <span className="delivery-stop-copy">
      {contact ? <strong>{contact}</strong> : null}
      {addressLine}
      {shownHint ? <span className="delivery-stop-hint">{shownHint}</span> : null}
    </span>
  );
}

export function StopAddressPin({ dropoff, label }: { dropoff: boolean; label?: string }) {
  const color = dropoff ? '#1A73E8' : '#169B62';
  return (
    <svg className="stop-address-pin" viewBox="4 1 16 22" aria-label={label} aria-hidden={label ? undefined : true}>
      <path fill={color} d="M12 2.2a6.2 6.2 0 0 0-6.2 6.2c0 4.2 6.2 10.2 6.2 10.2s6.2-6 6.2-10.2A6.2 6.2 0 0 0 12 2.2z" />
      <text x="12" y="11.7" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#ffffff">{dropoff ? '2' : '1'}</text>
    </svg>
  );
}
