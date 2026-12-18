import { describe, expect, it } from 'vitest';
import {
  BrowserRefreshCookieConfigurationError,
  CSRF_COOKIE,
  CSRF_HEADER,
  REFRESH_COOKIE,
  assertBrowserRefreshCookie,
  browserRefreshCookieMisconfiguration,
  clearBrowserSessionCookies,
  csrfMatches,
  readCookie,
  requestIsSecure,
  presentedBrowserRefresh,
  sealBrowserSession,
} from './browser-refresh-cookie.js';
import type { AuthTokens } from './session.service.js';

const development = {
  BROWSER_REFRESH_COOKIE_ENABLED: 'true',
  RIDERS_DEPLOY_ENV: 'development',
  RAILWAY_ENVIRONMENT_NAME: 'development',
};

const tokens: AuthTokens = {
  accessToken: 'access',
  refreshToken: 'refresh-token-value-0123456789abcd',
  accessTokenExpiresAt: '2026-12-18T15:00:00.000Z',
  refreshTokenExpiresAt: '2026-12-19T15:00:00.000Z',
};

describe('browser refresh cookies', () => {
  it('stays disabled until the development flag is explicit', () => {
    expect(browserRefreshCookieMisconfiguration({})).toBeNull();
    expect(() => assertBrowserRefreshCookie(development)).not.toThrow();
  });

  it('refuses the flag in production and when development is incomplete', () => {
    const production = {
      ...development,
      RIDERS_DEPLOY_ENV: 'production',
      RAILWAY_ENVIRONMENT_NAME: 'production',
      RAILWAY_ENVIRONMENT: 'production',
    };
    expect(() => assertBrowserRefreshCookie(production)).toThrow(BrowserRefreshCookieConfigurationError);
    expect(() => assertBrowserRefreshCookie({ BROWSER_REFRESH_COOKIE_ENABLED: 'true' }))
      .toThrow('require the development environment');
    expect(() => assertBrowserRefreshCookie({
      ...development,
      RAILWAY_ENVIRONMENT: 'production',
    })).toThrow('refused in production');
  });

  it('puts the refresh token only in an HttpOnly cookie and returns a CSRF cookie', () => {
    const sealed = sealBrowserSession(tokens, true);
    expect(sealed.body).not.toHaveProperty('refreshToken');
    expect(sealed.body.refreshTransport).toBe('cookie');
    expect(sealed.cookies[0]).toContain(`${REFRESH_COOKIE}=`);
    expect(sealed.cookies[0]).toContain('HttpOnly');
    expect(sealed.cookies[0]).toContain('Secure');
    expect(sealed.cookies[0]).toContain('SameSite=Lax');
    expect(sealed.cookies[0]).toContain('Path=/auth');
    expect(sealed.cookies[0]).not.toContain('Domain=');
    expect(sealed.cookies[1]).toContain(`${CSRF_COOKIE}=`);
    expect(sealed.cookies[1]).toContain('Secure');
    expect(sealed.cookies[1]).toContain('SameSite=Lax');
    expect(sealed.cookies[1]).toContain('Path=/');
    expect(sealed.cookies[1]).not.toContain('HttpOnly');
    expect(sealed.cookies[1]).not.toContain('Domain=');
    const csrf = readCookie(sealed.cookies[1]?.split(';')[0], CSRF_COOKIE);
    expect(csrfMatches(`${CSRF_COOKIE}=${csrf}`, csrf)).toBe(true);
    expect(csrfMatches(`${CSRF_COOKIE}=${csrf}`, 'other-csrf-token')).toBe(false);
    expect(CSRF_HEADER).toBe('x-csrf-token');
  });

  it('clears both cookies and treats forwarded https as secure', () => {
    const cleared = clearBrowserSessionCookies(true);
    expect(cleared.every((cookie) => cookie.includes('Max-Age=0') && cookie.includes('Secure') && cookie.includes('SameSite=Lax'))).toBe(true);
    expect(cleared[0]).toContain('HttpOnly');
    expect(cleared[0]).toContain('Path=/auth');
    expect(cleared[1]).not.toContain('HttpOnly');
    expect(cleared[1]).toContain('Path=/');
    expect(requestIsSecure({
      header: (name) => name === 'x-forwarded-proto' ? 'https' : undefined,
    })).toBe(true);
    expect(requestIsSecure({ header: () => undefined })).toBe(false);
  });

  it('keeps the Android body token and requires CSRF only for a browser cookie', () => {
    const body = presentedBrowserRefresh({
      enabled: true,
      clientHeader: undefined,
      secure: true,
      cookieHeader: undefined,
      csrfHeader: undefined,
      bodyToken: 'native-refresh-token-0123456789',
    });
    expect(body).toEqual({ token: 'native-refresh-token-0123456789' });
    const migration = presentedBrowserRefresh({
      enabled: true,
      clientHeader: 'web',
      secure: true,
      cookieHeader: undefined,
      csrfHeader: undefined,
      bodyToken: 'stored-refresh-token-0123456789',
    });
    expect(migration).toEqual({ token: 'stored-refresh-token-0123456789' });
    expect(presentedBrowserRefresh({
      enabled: true,
      clientHeader: 'web',
      secure: true,
      cookieHeader: 'riders_refresh=cookie-refresh-token-0123456789; riders_csrf=csrf-value',
      csrfHeader: 'wrong-value',
      bodyToken: null,
    })).toEqual({ error: 'csrf' });
    expect(presentedBrowserRefresh({
      enabled: true,
      clientHeader: 'web',
      secure: true,
      cookieHeader: 'riders_refresh=cookie-refresh-token-0123456789; riders_csrf=csrf-value',
      csrfHeader: 'csrf-value',
      bodyToken: null,
    })).toEqual({ token: 'cookie-refresh-token-0123456789' });
    expect(presentedBrowserRefresh({
      enabled: true,
      clientHeader: 'web',
      secure: true,
      cookieHeader: 'riders_refresh=cookie-refresh-token-0123456789; riders_csrf=csrf-value',
      csrfHeader: undefined,
      bodyToken: 'stored-refresh-token-0123456789',
    })).toEqual({ error: 'csrf' });
    expect(presentedBrowserRefresh({
      enabled: true,
      clientHeader: 'web',
      secure: true,
      cookieHeader: 'riders_refresh=cookie-refresh-token-0123456789; riders_csrf=csrf-value',
      csrfHeader: 'wrong-value',
      bodyToken: 'stored-refresh-token-0123456789',
    })).toEqual({ error: 'csrf' });
    expect(presentedBrowserRefresh({
      enabled: true,
      clientHeader: undefined,
      secure: true,
      cookieHeader: 'riders_refresh=cookie-refresh-token-0123456789; riders_csrf=csrf-value',
      csrfHeader: undefined,
      bodyToken: 'native-refresh-token-0123456789',
    })).toEqual({ token: 'native-refresh-token-0123456789' });
    expect(readCookie('riders_refresh=%; riders_refresh=cookie-refresh-token-0123456789', REFRESH_COOKIE))
      .toBe('cookie-refresh-token-0123456789');
    expect(readCookie('riders_refresh=%', REFRESH_COOKIE)).toBeNull();
  });
});
