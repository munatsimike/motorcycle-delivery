let held = false;
const listeners = new Set<() => void>();

export function customerLogoutHeld(): boolean {
  return held;
}

export function subscribeCustomerLogoutHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function holdCustomerLogout(next: boolean): void {
  if (held === next) return;
  held = next;
  for (const listener of listeners) listener();
}
