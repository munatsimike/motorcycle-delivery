import { addressAvatarColor } from './addressAvatarColor';

export function AddressAvatar({ name, addressId }: { name: string; addressId: string }) {
  const label = addressInitials(name);
  return (
    <span className="address-avatar" style={{ background: addressAvatarColor(addressId) }} aria-hidden="true">{label}</span>
  );
}

function addressInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? '' : '';
  return `${first}${last}`.toUpperCase();
}

