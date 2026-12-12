export const SUCCESS_TOAST_DISMISS_MS = 3_000;
export const PUSH_TOAST_DISMISS_MS = 8_000;
export const SUCCESS_TOAST_MOTION_MS = 280;

export type SuccessToastAction = {
  label: string;
  href: string;
};

export type SuccessToastEvent = {
  id: string;
  message: string;
  title?: string;
  kind?: 'push';
  action?: SuccessToastAction;
};

export function deliveryCancelledToast(deliveryId: string): SuccessToastEvent {
  return { id: `delivery-cancelled:${deliveryId}`, message: 'Delivery cancelled' };
}

export function riderConfirmedToast(deliveryId: string): SuccessToastEvent {
  return { id: `rider-confirmed:${deliveryId}`, message: 'Rider confirmed' };
}

/** A foreground push uses the same toast. Title and the delivery link are optional. */
export function pushNoticeToast(input: {
  id: string;
  title: string;
  message: string;
  href: string | null;
}): SuccessToastEvent | null {
  const id = input.id.trim();
  const title = input.title.trim();
  const message = input.message.trim();
  const text = message || title;
  if (!id || !text) return null;
  const href = input.href?.trim() ?? '';
  const action = href.startsWith('/') && !href.startsWith('//')
    ? { label: 'Open delivery', href }
    : undefined;
  return {
    id,
    kind: 'push',
    message: text,
    ...(title && message ? { title } : {}),
    ...(action ? { action } : {}),
  };
}

export function acceptToast(eventId: string, consumedIds: ReadonlySet<string>): string | null {
  const id = eventId.trim();
  if (!id || consumedIds.has(id)) return null;
  return id;
}

export function toastDismissed(shownAtMs: number, nowMs: number, dismissMs = SUCCESS_TOAST_DISMISS_MS): boolean {
  return nowMs - shownAtMs >= dismissMs;
}

let current: SuccessToastEvent | null = null;
const consumed = new Set<string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function showSuccessToast(event: SuccessToastEvent): boolean {
  const message = event.message.trim();
  const title = event.title?.trim() ?? '';
  if (!message && !title) return false;
  const accepted = acceptToast(event.id, consumed);
  if (!accepted) return false;
  consumed.add(accepted);
  const href = event.action?.href.trim() ?? '';
  const label = event.action?.label.trim() ?? '';
  const action = href.startsWith('/') && !href.startsWith('//') && label
    ? { label, href }
    : undefined;
  current = {
    id: accepted,
    ...(event.kind === 'push' ? { kind: 'push' as const } : {}),
    message: message || title,
    ...(title && message ? { title } : {}),
    ...(action ? { action } : {}),
  };
  emit();
  return true;
}

export function dismissSuccessToast(id: string) {
  if (current?.id !== id) return;
  current = null;
  emit();
}

export function currentSuccessToast(): SuccessToastEvent | null {
  return current;
}

export function subscribeSuccessToast(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetSuccessToastForTests() {
  current = null;
  consumed.clear();
  emit();
}

export function toastDuration(toast: SuccessToastEvent): number {
  return toast.kind === 'push' ? PUSH_TOAST_DISMISS_MS : SUCCESS_TOAST_DISMISS_MS;
}

export function toastActionForPath(toast: SuccessToastEvent, pathname: string): SuccessToastAction | undefined {
  const action = toast.action;
  if (toast.kind === 'push' && action && pathname.replace(/\/$/, '') === action.href.replace(/\/$/, '')) return undefined;
  return action;
}
