import { canRefreshAfterUnauthorized } from '../auth/contracts.ts';
import { apiBaseUrl } from '../config/env.ts';

export function readCsrfCookie(source = typeof document === 'undefined' ? '' : document.cookie): string | null {
  for (const part of source.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('riders_csrf=')) continue;
    const value = decodeURIComponent(trimmed.slice('riders_csrf='.length));
    return value.length > 0 ? value : null;
  }
  return null;
}

const REQUEST_TIMEOUT_MS = 15_000;
const ROUTE_MISS = /^Cannot (GET|POST|PUT|PATCH|DELETE) \//;
const SERVICE_UNAVAILABLE = 'This service is not available right now.';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export class InvalidResponseError extends Error {
  constructor(status: number) {
    super(`Invalid response from server (${status}).`);
    this.name = 'InvalidResponseError';
  }
}

export class DiscardedRequestError extends Error {
  readonly discarded = true;

  constructor() {
    super('The signed-in session changed.');
    this.name = 'DiscardedRequestError';
  }
}

export function isDiscardedRequest(error: unknown): boolean {
  return error instanceof DiscardedRequestError;
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: HeadersInit;
  accessToken?: string;
  timeoutMs?: number;
  sessionControl?: boolean;
  signal?: AbortSignal;
};

type UnauthorizedRecovery = () => Promise<string | null>;

let recoverUnauthorized: UnauthorizedRecovery | null = null;
const network: { fetch: typeof fetch } = {
  fetch: (input, init) => fetch(input, init),
};

export function replaceFetch(next: typeof fetch | null): void {
  network.fetch = next ?? ((input, init) => fetch(input, init));
}
let authenticatedGeneration = 0;
const authenticatedRequests = new Set<AbortController>();

export function setUnauthorizedRecovery(recovery: UnauthorizedRecovery | null): void {
  recoverUnauthorized = recovery;
}

export function invalidateAuthenticatedRequests(): void {
  authenticatedGeneration += 1;
  for (const controller of authenticatedRequests) controller.abort();
  authenticatedRequests.clear();
}

export function customerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return network.fetch(input, init);
}

export type AuthenticatedAttempt = {
  generation: number;
  signal: AbortSignal;
  stale: () => boolean;
  release: () => void;
};

export function bindAuthenticatedAttempt(signal?: AbortSignal): AuthenticatedAttempt {
  const controller = new AbortController();
  const generation = authenticatedGeneration;
  const stopCaller = () => controller.abort();
  if (signal?.aborted || generation !== authenticatedGeneration) controller.abort();
  else {
    authenticatedRequests.add(controller);
    signal?.addEventListener('abort', stopCaller, { once: true });
  }
  return {
    generation,
    signal: controller.signal,
    stale: () => generation !== authenticatedGeneration,
    release: () => {
      authenticatedRequests.delete(controller);
      signal?.removeEventListener('abort', stopCaller);
    },
  };
}

export async function refreshedAccessToken(path: string, status: number, retried: boolean, generation: number): Promise<string | null> {
  if (!recoverUnauthorized || !canRefreshAfterUnauthorized(path, status, retried) || generation !== authenticatedGeneration) {
    return null;
  }
  const replacement = await recoverUnauthorized();
  if (!replacement || generation !== authenticatedGeneration) return null;
  return replacement;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return requestOnce(path, options, false);
}

async function requestOnce<T>(path: string, options: RequestOptions, retried: boolean): Promise<T> {
  const controller = new AbortController();
  const startedGeneration = authenticatedGeneration;
  const tracked = Boolean(options.accessToken) && !options.sessionControl;
  let timedOut = false;
  if (tracked && startedGeneration !== authenticatedGeneration) throw new DiscardedRequestError();
  if (tracked) authenticatedRequests.add(controller);
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener('abort', () => controller.abort(), { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const headers = new Headers(options.headers);
  headers.set('Accept', headers.get('Accept') ?? 'application/json');
  headers.set('X-Riders-Client', 'web');
  const csrf = readCsrfCookie();
  if (csrf) headers.set('X-CSRF-Token', csrf);
  if (options.accessToken) {
    headers.set('Authorization', `Bearer ${options.accessToken}`);
  }
  const hasBody = options.body !== undefined;
  if (hasBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const response = await network.fetch(`${apiBaseUrl()}${path}`, {
      method: options.method ?? (hasBody ? 'POST' : 'GET'),
      headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (tracked && startedGeneration !== authenticatedGeneration) throw new DiscardedRequestError();
    if (response.status === 204) {
      return undefined as T;
    }
    const payload = await readBody(response);
    if (tracked && startedGeneration !== authenticatedGeneration) throw new DiscardedRequestError();
    if (!response.ok) {
      if (
        options.accessToken
        && !options.sessionControl
        && recoverUnauthorized
        && canRefreshAfterUnauthorized(path, response.status, retried)
        && startedGeneration === authenticatedGeneration
      ) {
        const replacement = await recoverUnauthorized();
        if (replacement && startedGeneration === authenticatedGeneration) {
          return requestOnce(path, { ...options, accessToken: replacement }, true);
        }
      }
      throw new ApiError(messageFrom(payload, response.status), response.status);
    }
    return payload as T;
  } catch (error) {
    if (tracked && (startedGeneration !== authenticatedGeneration || isDiscardedRequest(error))) {
      throw new DiscardedRequestError();
    }
    if (error instanceof ApiError || error instanceof InvalidResponseError || error instanceof DiscardedRequestError) {
      throw error;
    }
    if (error instanceof Error && error.name === 'AbortError') {
      if (timedOut) throw new Error('The request timed out. Check your connection and try again.');
      if (tracked) throw new DiscardedRequestError();
      throw new Error('The request timed out. Check your connection and try again.');
    }
    throw new Error('Network request failed. Check your connection and try again.');
  } finally {
    authenticatedRequests.delete(controller);
    clearTimeout(timer);
  }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new InvalidResponseError(response.status);
  }
}

function messageFrom(data: unknown, status: number): string {
  const message = rawMessage(data);
  if (message && !ROUTE_MISS.test(message)) {
    return message;
  }
  if (message) {
    return SERVICE_UNAVAILABLE;
  }
  return `Request failed (${status}).`;
}

function rawMessage(data: unknown): string | null {
  if (data && typeof data === 'object' && 'message' in data) {
    const value = data.message;
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
    if (Array.isArray(value)) {
      const messages = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      if (messages.length > 0) {
        return messages.join(', ');
      }
    }
  }
  return null;
}
