export const INSTALL_TOAST_MS = 12_000;
export const INSTALL_TOAST_MOTION_MS = 320;
export const INSTALL_DISMISS_MS = 7 * 24 * 60 * 60 * 1000;
export const INSTALL_DISMISS_KEY = 'riders.customer.install.dismissedUntil';

export type InstallSurface = 'welcome' | 'home' | 'blocked' | 'other';

type InstallChoice = 'accepted' | 'dismissed';

export type DeferredInstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: InstallChoice }>;
};

type Snapshot = {
  available: boolean;
  installed: boolean;
};

let deferred: DeferredInstallPrompt | null = null;
let installed = false;
let snapshot: Snapshot = { available: false, installed: false };
const listeners = new Set<() => void>();

function emit() {
  const next = { available: deferred !== null && !installed, installed };
  if (next.available === snapshot.available && next.installed === snapshot.installed) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

export function installSurface(pathname: string, search: string): InstallSurface {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const step = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('step');
  if ((path === '/sign-in' || path === '/create-account') && step === 'code') return 'blocked';
  if (path === '/book' || path.startsWith('/book/')) return 'blocked';
  if (/^\/deliveries\/[^/]+$/.test(path)) return 'blocked';
  if (path === '/') return 'welcome';
  if (path === '/home') return 'home';
  return 'other';
}

export const IOS_INSTALL_TITLE = 'Install Riders';
export const IOS_INSTALL_STEPS = [
  'Tap Share.',
  'Select Add to Home Screen.',
  'Tap Add.',
] as const;
export const IOS_INSTALL_DISMISS = 'Got it';

/** iPhone and iPod browsers. iPad and desktop Safari stay on the existing prompt path. */
export function isIosInstallDevice(userAgent: string): boolean {
  return /iPhone|iPod/i.test(userAgent);
}

export function installToastVisible(input: {
  available: boolean;
  standalone: boolean;
  iosDevice: boolean;
  surface: InstallSurface;
  now: number;
  dismissedUntil: number;
  blockedByOverlay: boolean;
}): boolean {
  if (input.iosDevice) return false;
  if (!input.available || input.standalone || input.blockedByOverlay) return false;
  if (input.surface !== 'welcome' && input.surface !== 'home') return false;
  return input.dismissedUntil <= input.now;
}

export function installMenuAvailable(available: boolean, standalone: boolean, iosDevice = false): boolean {
  if (standalone) return false;
  return available || iosDevice;
}

/** iPhone shows the home-screen steps. Android keeps the browser install prompt. */
export function installSelection(iosDevice: boolean): 'guide' | 'prompt' {
  return iosDevice ? 'guide' : 'prompt';
}

/** Closing the iPhone steps leaves the app uninstalled until it is opened from the home screen. */
export function completeIosInstallGuide(): { installed: false } {
  return { installed: false };
}

export function nextInstallDismissal(now: number): number {
  return now + INSTALL_DISMISS_MS;
}

export function readInstallDismissedUntil(storage: Pick<Storage, 'getItem'> | null): number {
  if (!storage) return 0;
  try {
    const value = Number(storage.getItem(INSTALL_DISMISS_KEY));
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export function writeInstallDismissal(storage: Pick<Storage, 'setItem'> | null, now: number): number {
  const until = nextInstallDismissal(now);
  if (!storage) return until;
  try {
    storage.setItem(INSTALL_DISMISS_KEY, String(until));
  } catch {
    // A private browser can refuse storage. The toast still closes for this visit.
  }
  return until;
}

export function installPromptSnapshot(): Snapshot {
  return snapshot;
}

export function subscribeInstallPrompt(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function retainInstallPrompt(event: Event) {
  if (!isDeferredPrompt(event)) return;
  event.preventDefault();
  deferred = event;
  installed = false;
  emit();
}

export function markAppInstalled() {
  installed = true;
  deferred = null;
  emit();
}

export async function requestAppInstall(): Promise<InstallChoice | 'unavailable'> {
  const current = deferred;
  if (!current || installed) return 'unavailable';
  deferred = null;
  emit();
  try {
    await current.prompt();
    const choice = await current.userChoice;
    if (choice.outcome === 'accepted') markAppInstalled();
    return choice.outcome;
  } catch {
    return 'dismissed';
  }
}

export function listenForInstallPrompt(target: EventTarget) {
  const onPrompt = (event: Event) => retainInstallPrompt(event);
  const onInstalled = () => markAppInstalled();
  target.addEventListener('beforeinstallprompt', onPrompt);
  target.addEventListener('appinstalled', onInstalled);
  return () => {
    target.removeEventListener('beforeinstallprompt', onPrompt);
    target.removeEventListener('appinstalled', onInstalled);
  };
}

export function resetInstallPromptForTests() {
  deferred = null;
  installed = false;
  snapshot = { available: false, installed: false };
  for (const listener of listeners) listener();
}

function isDeferredPrompt(event: Event): event is DeferredInstallPrompt {
  return 'prompt' in event && typeof (event as { prompt?: unknown }).prompt === 'function'
    && 'userChoice' in event;
}
