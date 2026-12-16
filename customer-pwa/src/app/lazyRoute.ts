type PageModule = { default: import('react').ComponentType };

export function loadHomePage(): Promise<PageModule> {
  return import('../pages/HomePage').then((mod) => ({ default: mod.HomePage }));
}

export function loadBookPage(): Promise<PageModule> {
  return import('../pages/BookPage').then((mod) => ({ default: mod.BookPage }));
}

export function loadDeliveriesPage(): Promise<PageModule> {
  return import('../pages/DeliveriesPage').then((mod) => ({ default: mod.DeliveriesPage }));
}

export function loadDeliveryDetailsPage(): Promise<PageModule> {
  return import('../pages/DeliveryDetailsPage').then((mod) => ({ default: mod.DeliveryDetailsPage }));
}

export function loadAddressesPage(): Promise<PageModule> {
  return import('../pages/AddressesPage').then((mod) => ({ default: mod.AddressesPage }));
}

export function loadAddressEditorPage(): Promise<PageModule> {
  return import('../pages/AddressEditorPage').then((mod) => ({ default: mod.AddressEditorPage }));
}

export function loadHelpSupportPage(): Promise<PageModule> {
  return import('../pages/HelpSupportPage').then((mod) => ({ default: mod.HelpSupportPage }));
}

export function loadProfilePage(): Promise<PageModule> {
  return import('../pages/ProfilePage').then((mod) => ({ default: mod.ProfilePage }));
}

/** A failed dynamic import, as reported by Chromium, Firefox, and Safari. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message}`;
  return error.name === 'ChunkLoadError'
    || text.includes('Failed to fetch dynamically imported module')
    || text.includes('Importing a module script failed')
    || text.includes('error loading dynamically imported module');
}

/** One automatic retry, then the customer chooses. The page does not reload by itself. */
export function chunkFailureAction(automaticRetriesUsed: number): 'retry' | 'show-recovery' {
  return automaticRetriesUsed < 1 ? 'retry' : 'show-recovery';
}

export function prefetchHomePage(): void {
  void import('../pages/HomePage');
}

type PageComponent = import('react').ComponentType;
export type PageLoader = () => Promise<{ default: PageComponent }>;

// React Router can preserve the same route element while switching to another loader.
// A stable key per loader prevents its retry state and lazy component leaking across screens.
const lazyScreenKeys = new WeakMap<PageLoader, number>();
let nextLazyScreenKey = 0;

export function lazyScreenKey(load: PageLoader): number {
  const existing = lazyScreenKeys.get(load);
  if (existing !== undefined) return existing;
  const key = nextLazyScreenKey++;
  lazyScreenKeys.set(load, key);
  return key;
}

const resolvedPages = new Map<PageLoader, PageComponent>();

export function resolvedLazyPage(load: PageLoader): PageComponent | undefined {
  return resolvedPages.get(load);
}

/** Resolves the chunk before a view transition so the next screen can render synchronously. */
export async function prepareLazyPage(load: PageLoader): Promise<void> {
  if (resolvedPages.has(load)) return;
  const loaded = await load();
  resolvedPages.set(load, loaded.default);
}

/** The signed-in screen a same-origin link is opening, when that screen is lazy. */
export function loaderForPath(pathname: string): PageLoader | null {
  const path = pathname.split('?')[0]?.split('#')[0] ?? '';
  if (path === '/home') return loadHomePage;
  if (path === '/book') return loadBookPage;
  if (path === '/help-support') return loadHelpSupportPage;
  if (path === '/deliveries') return loadDeliveriesPage;
  if (path.startsWith('/deliveries/')) return loadDeliveryDetailsPage;
  if (path === '/addresses') return loadAddressesPage;
  if (path.startsWith('/addresses/')) return loadAddressEditorPage;
  if (path === '/more' || path === '/profile') return loadProfilePage;
  return null;
}
