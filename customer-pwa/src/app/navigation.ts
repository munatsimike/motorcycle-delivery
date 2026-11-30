export const TAB_PATHS = ['/home', '/deliveries', '/more'] as const;

const AUTH_PATHS = new Set(['/', '/sign-in', '/create-account']);

export function showsTabBar(pathname: string): boolean {
  return TAB_PATHS.some((path) => path === pathname);
}

export function isProtectedPath(pathname: string): boolean {
  const path = pathname.split('?')[0]?.split('#')[0] ?? '';
  return path === '/home'
    || path === '/book'
    || path === '/profile'
    || path === '/more'
    || path === '/help-support'
    || path === '/addresses'
    || path.startsWith('/addresses/')
    || path === '/deliveries'
    || path.startsWith('/deliveries/');
}

export function signedOutDestination(pathname: string): '/sign-in' | null {
  return isProtectedPath(pathname) ? '/sign-in' : null;
}

export function signedInDestination(pathname: string): '/home' | null {
  const path = pathname.split('?')[0]?.split('#')[0] ?? '';
  return AUTH_PATHS.has(path) ? '/home' : null;
}

/** Home is the screen a stored session opens, so its chunk can load during session restore. */
export function shouldPrefetchHome(pathname: string, hasStoredSession: boolean): boolean {
  if (!hasStoredSession) return false;
  const path = pathname.split('?')[0]?.split('#')[0] ?? '';
  return path === '/home' || signedInDestination(path) === '/home';
}

export function visibleTree(status: 'loading' | 'signed-in' | 'signed-out'): 'session-check' | 'signed-in' | 'signed-out' {
  if (status === 'loading') {
    return 'session-check';
  }
  return status;
}
