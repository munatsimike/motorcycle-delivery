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

export function isAuthPagePath(path: string): boolean {
  const pathname = path.split('?')[0]?.split('#')[0] ?? '';
  return pathname === '/' || pathname === '/sign-in' || pathname === '/create-account';
}

function authFlowDepth(path: string): number | null {
  const bare = path.split('#')[0] ?? '';
  const [pathnameRaw, search = ''] = bare.split('?');
  const pathname = pathnameRaw || '/';
  const step = new URLSearchParams(search).get('step');
  if (pathname === '/') return 0;
  if (pathname === '/sign-in') return step === 'code' ? 2 : 1;
  if (pathname === '/create-account') {
    if (step === 'details') return 3;
    if (step === 'code') return 2;
    return 1;
  }
  return null;
}

function authFlowFamily(path: string): number {
  const pathname = (path.split('#')[0] ?? '').split('?')[0] || '/';
  if (pathname === '/sign-in') return 1;
  if (pathname === '/create-account') return 2;
  return 0;
}

/** Horizontal auth motion. Forward enters from the right and back enters from the left. */
export function authSlideDirection(from: string, to: string): 'forward' | 'back' | null {
  const fromDepth = authFlowDepth(from);
  const toDepth = authFlowDepth(to);
  if (fromDepth == null && toDepth == null) return null;
  if (fromDepth == null) return toDepth === 0 ? 'back' : 'forward';
  if (toDepth == null) return 'forward';
  if (fromDepth === toDepth) {
    const fromFamily = authFlowFamily(from);
    const toFamily = authFlowFamily(to);
    if (fromFamily !== 0 && toFamily !== 0 && fromFamily !== toFamily) {
      return toFamily > fromFamily ? 'forward' : 'back';
    }
    return null;
  }
  return toDepth > fromDepth ? 'forward' : 'back';
}

/** A usable session paints immediately. Only an access-token refresh holds the session screen. */
export function restoredSessionTree(plan: 'signed-out' | 'use' | 'refresh'): 'session-check' | 'signed-in' | 'signed-out' {
  if (plan === 'use') return 'signed-in';
  if (plan === 'refresh') return 'session-check';
  return 'signed-out';
}

export function visibleTree(status: 'loading' | 'signed-in' | 'signed-out'): 'session-check' | 'signed-in' | 'signed-out' {
  if (status === 'loading') {
    return 'session-check';
  }
  return status;
}

/** Keep the current authenticated screen painted until logout navigates to Welcome. */
export function visibleTreeDuringLogout(
  status: 'loading' | 'signed-in' | 'signed-out',
  holdAuthenticatedScreen: boolean,
): 'session-check' | 'signed-in' | 'signed-out' {
  if (holdAuthenticatedScreen) return 'signed-in';
  return visibleTree(status);
}
