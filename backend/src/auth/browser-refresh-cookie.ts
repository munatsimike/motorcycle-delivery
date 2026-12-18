import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AuthTokens } from './session.service.js';

export const BROWSER_CLIENT_HEADER = 'x-riders-client';
export const CSRF_HEADER = 'x-csrf-token';
export const REFRESH_COOKIE = 'riders_refresh';
export const CSRF_COOKIE = 'riders_csrf';
export const BROWSER_CLIENT_VALUE = 'web';

export class BrowserRefreshCookieConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserRefreshCookieConfigurationError';
  }
}

type HeaderSource = {
  secure?: boolean;
  header(name: string): string | string[] | undefined;
};

export function browserRefreshCookieEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BROWSER_REFRESH_COOKIE_ENABLED === 'true';
}

// The cookie transport is a development trial. Production and any incomplete
// development marker refuse to start, so a hosted production process cannot
// accept the flag.
export function browserRefreshCookieMisconfiguration(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!browserRefreshCookieEnabled(env)) return null;
  if (
    env.RIDERS_DEPLOY_ENV === 'production'
    || env.RAILWAY_ENVIRONMENT_NAME === 'production'
    || env.RAILWAY_ENVIRONMENT === 'production'
  ) {
    return 'Browser refresh cookies are refused in production';
  }
  if (env.RIDERS_DEPLOY_ENV !== 'development' || env.RAILWAY_ENVIRONMENT_NAME !== 'development') {
    return 'Browser refresh cookies require the development environment';
  }
  return null;
}

export function assertBrowserRefreshCookie(env: NodeJS.ProcessEnv = process.env): void {
  const problem = browserRefreshCookieMisconfiguration(env);
  if (problem) throw new BrowserRefreshCookieConfigurationError(problem);
}

export function browserClientRequested(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header[0] : header;
  return value === BROWSER_CLIENT_VALUE;
}

export function presentedBrowserRefresh(input: {
  enabled: boolean;
  clientHeader: string | string[] | undefined;
  secure: boolean;
  cookieHeader: string | string[] | undefined;
  csrfHeader: string | string[] | undefined;
  bodyToken: string | null;
}): { token: string } | { error: 'csrf' | 'missing' } {
  const browser = input.enabled && browserClientRequested(input.clientHeader) && input.secure;
  if (!browser) {
    return input.bodyToken ? { token: input.bodyToken } : { error: 'missing' };
  }
  const cookie = readCookie(input.cookieHeader, REFRESH_COOKIE);
  if (cookie && !csrfMatches(input.cookieHeader, input.csrfHeader)) return { error: 'csrf' };
  const token = cookie ?? input.bodyToken;
  return token ? { token } : { error: 'missing' };
}

export function requestIsSecure(source: HeaderSource): boolean {
  if (source.secure === true) return true;
  const forwarded = source.header('x-forwarded-proto');
  const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return proto === 'https';
}

export function readCookie(header: string | string[] | undefined, name: string): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    let value: string;
    try {
      value = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      continue;
    }
    if (value.length > 0) return value;
  }
  return null;
}

export function csrfMatches(cookieHeader: string | string[] | undefined, csrfHeader: string | string[] | undefined): boolean {
  const cookie = readCookie(cookieHeader, CSRF_COOKIE);
  const header = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader;
  if (!cookie || !header) return false;
  const left = Buffer.from(cookie);
  const right = Buffer.from(header);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function sealBrowserSession(tokens: AuthTokens, secure: boolean): { body: Record<string, string>; cookies: string[] } {
  const csrf = randomBytes(32).toString('base64url');
  return {
    body: {
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      refreshTransport: 'cookie',
    },
    cookies: [
      refreshCookie(tokens.refreshToken, tokens.refreshTokenExpiresAt, secure),
      csrfCookie(csrf, tokens.refreshTokenExpiresAt, secure),
    ],
  };
}

export function clearBrowserSessionCookies(secure: boolean): string[] {
  return [
    `${REFRESH_COOKIE}=; HttpOnly; ${secureFlag(secure)}SameSite=Lax; Path=/auth; Max-Age=0`,
    `${CSRF_COOKIE}=; ${secureFlag(secure)}SameSite=Lax; Path=/; Max-Age=0`,
  ];
}

function refreshCookie(token: string, expiresAt: string, secure: boolean): string {
  return `${REFRESH_COOKIE}=${encodeURIComponent(token)}; HttpOnly; ${secureFlag(secure)}SameSite=Lax; Path=/auth; Max-Age=${maxAge(expiresAt)}`;
}

function csrfCookie(token: string, expiresAt: string, secure: boolean): string {
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; ${secureFlag(secure)}SameSite=Lax; Path=/; Max-Age=${maxAge(expiresAt)}`;
}

function secureFlag(secure: boolean): string {
  return secure ? 'Secure; ' : '';
}

function maxAge(expiresAt: string): number {
  const remaining = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
  if (!Number.isFinite(remaining) || remaining <= 0) return 60;
  return remaining;
}
