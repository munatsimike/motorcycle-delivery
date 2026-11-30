import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Signed-in address lookup budget. The Customer PWA waits 500ms between
 * autocomplete calls and ignores queries shorter than three characters.
 * One booking uses two stops, a few searches, one detail each, and at most
 * one reverse geocode. Ninety calls in ten minutes covers several rewrites
 * without leaving a script free to call Google on every keystroke.
 */
export const ACCOUNT_PLACE_LOOKUP_LIMIT = 90;
export const ACCOUNT_PLACE_WINDOW_MS = 10 * 60_000;

/**
 * Map previews are separate from address lookup. The current customer
 * tracking map does not call these image endpoints, and a successful
 * response is cached for a day. Thirty previews in ten minutes covers
 * opening many deliveries.
 */
export const ACCOUNT_MAP_PREVIEW_LIMIT = 30;
export const ACCOUNT_MAP_WINDOW_MS = 10 * 60_000;

export const PLACE_LOOKUP_LIMIT_MESSAGE = 'Too many address lookups. Try again later.';
export const MAP_PREVIEW_LIMIT_MESSAGE = 'Too many map previews. Try again later.';

export class PlacesRateLimitException extends HttpException {
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}

type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Counts are kept in this process only. A restart clears them. Two API
 * instances each allow a full budget, so the effective limit is the budget
 * times the number of instances. This does not coordinate across Railway
 * replicas and does not survive a deploy.
 */
class SlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  take(key: string, now: number): RateDecision {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true };
  }
}

export class AccountPlacesLimiter {
  private readonly lookups = new SlidingWindow(ACCOUNT_PLACE_LOOKUP_LIMIT, ACCOUNT_PLACE_WINDOW_MS);
  private readonly maps = new SlidingWindow(ACCOUNT_MAP_PREVIEW_LIMIT, ACCOUNT_MAP_WINDOW_MS);

  consumeLookup(accountKey: string, now = Date.now()): void {
    this.consume(this.lookups, accountKey, now, PLACE_LOOKUP_LIMIT_MESSAGE);
  }

  consumeMap(accountKey: string, now = Date.now()): void {
    this.consume(this.maps, accountKey, now, MAP_PREVIEW_LIMIT_MESSAGE);
  }

  private consume(window: SlidingWindow, accountKey: string, now: number, message: string): void {
    const key = accountKey.trim();
    if (!key) {
      throw new PlacesRateLimitException(message, Math.ceil(ACCOUNT_PLACE_WINDOW_MS / 1000));
    }
    const decision = window.take(key, now);
    if (!decision.allowed) {
      throw new PlacesRateLimitException(message, decision.retryAfterSeconds);
    }
  }
}
