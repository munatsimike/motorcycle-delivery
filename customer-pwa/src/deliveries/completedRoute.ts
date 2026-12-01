import type { CustomerDeliveryDetail, RoutePoint } from './tracking.ts';
import { showsCompletedRoute } from './tracking.ts';

export type CompletedRouteIdentity = {
  deliveryId: string;
  pickupLatitude: number;
  pickupLongitude: number;
  dropoffLatitude: number;
  dropoffLongitude: number;
};

export type CompletedRouteDecision =
  | { action: 'idle' }
  | { action: 'clear' }
  | { action: 'reuse' }
  | { action: 'wait' }
  | { action: 'hold' }
  | { action: 'fetch'; generation: number; signal: AbortSignal; clearLine: boolean };

type StoredRoute = { identity: CompletedRouteIdentity; line: RoutePoint[] };

/**
 * The customer route endpoint draws the stored pickup to the stored drop-off.
 * Those four coordinates, with the delivery id, are the whole route identity.
 */
export function completedRouteIdentity(
  delivery: Pick<CustomerDeliveryDetail, 'id' | 'status' | 'pickupLatitude' | 'pickupLongitude' | 'dropoffLatitude' | 'dropoffLongitude'>,
): CompletedRouteIdentity | null {
  if (!showsCompletedRoute(delivery as CustomerDeliveryDetail)) return null;
  if (
    delivery.pickupLatitude === null
    || delivery.pickupLongitude === null
    || delivery.dropoffLatitude === null
    || delivery.dropoffLongitude === null
  ) return null;
  return {
    deliveryId: delivery.id,
    pickupLatitude: delivery.pickupLatitude,
    pickupLongitude: delivery.pickupLongitude,
    dropoffLatitude: delivery.dropoffLatitude,
    dropoffLongitude: delivery.dropoffLongitude,
  };
}

export function sameCompletedRoute(left: CompletedRouteIdentity, right: CompletedRouteIdentity): boolean {
  return left.deliveryId === right.deliveryId
    && left.pickupLatitude === right.pickupLatitude
    && left.pickupLongitude === right.pickupLongitude
    && left.dropoffLatitude === right.dropoffLatitude
    && left.dropoffLongitude === right.dropoffLongitude;
}

export function reusableRouteLine(line: readonly RoutePoint[]): boolean {
  return line.length > 1 && line.every((point) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude));
}

/** A route read never replaces the delivery error screen. */
export function completedRouteShowsError(): false {
  return false;
}

function copyLine(line: readonly RoutePoint[]): RoutePoint[] {
  return line.map((point) => ({ latitude: point.latitude, longitude: point.longitude }));
}

/** One request plus two delayed retries. Further attempts wait for a foreground event. */
export const LEGACY_ROUTE_ATTEMPT_LIMIT = 3;
export const LEGACY_ROUTE_RETRY_DELAYS_MS = [2_000, 8_000] as const;

/** Remembers one successful pickup-to-drop-off line for the open tracking screen. */
export class CompletedRouteRead {
  private stored: StoredRoute | null = null;
  private controller: AbortController | null = null;
  private flightIdentity: CompletedRouteIdentity | null = null;
  private flightGeneration = 0;
  private generation = 0;
  private failures = 0;
  private failedIdentity: CompletedRouteIdentity | null = null;
  private recoveryAllowed = false;
  private nextAttemptAt = 0;
  private cooldownUntil = 0;

  decide(delivery: Pick<CustomerDeliveryDetail, 'id' | 'status' | 'pickupLatitude' | 'pickupLongitude' | 'dropoffLatitude' | 'dropoffLongitude'>): CompletedRouteDecision {
    const identity = completedRouteIdentity(delivery);
    if (!identity) {
      const hadRoute = this.stored !== null || this.controller !== null;
      this.abandon();
      return hadRoute ? { action: 'clear' } : { action: 'idle' };
    }
    if (this.stored && sameCompletedRoute(this.stored.identity, identity)) {
      return { action: 'reuse' };
    }
    if (this.controller && this.flightIdentity && sameCompletedRoute(this.flightIdentity, identity)) {
      return { action: 'wait' };
    }
    if (
      this.failedIdentity
      && sameCompletedRoute(this.failedIdentity, identity)
      && this.failures >= LEGACY_ROUTE_ATTEMPT_LIMIT
      && !this.recoveryAllowed
    ) {
      return { action: 'hold' };
    }
    this.recoveryAllowed = false;
    const clearLine = this.stored !== null;
    this.controller?.abort();
    this.generation += 1;
    this.flightGeneration = this.generation;
    this.controller = new AbortController();
    this.flightIdentity = identity;
    if (clearLine) this.stored = null;
    return { action: 'fetch', generation: this.flightGeneration, signal: this.controller.signal, clearLine };
  }

  accept(generation: number, line: readonly RoutePoint[], now = Date.now()): 'stored' | 'unavailable' | 'stale' {
    if (generation !== this.flightGeneration || !this.flightIdentity) return 'stale';
    const identity = this.flightIdentity;
    this.finishFlight();
    if (!reusableRouteLine(line)) {
      this.noteFailure(identity, now);
      this.stored = null;
      return 'unavailable';
    }
    this.failures = 0;
    this.failedIdentity = null;
    this.nextAttemptAt = 0;
    this.cooldownUntil = 0;
    this.stored = { identity, line: copyLine(line) };
    return 'stored';
  }

  reject(generation: number, discarded: boolean, now = Date.now()): 'ignored' | 'retry' | 'exhausted' {
    if (generation !== this.flightGeneration || !this.flightIdentity) return 'ignored';
    const identity = this.flightIdentity;
    this.finishFlight();
    if (discarded) return 'ignored';
    this.noteFailure(identity, now);
    this.stored = null;
    return this.failures < LEGACY_ROUTE_ATTEMPT_LIMIT ? 'retry' : 'exhausted';
  }

  /** Remaining delay before the next bounded retry. Null means wait for a throttled recovery. */
  retryDelayMs(now = Date.now()): number | null {
    if (this.failures <= 0 || this.failures >= LEGACY_ROUTE_ATTEMPT_LIMIT) return null;
    if (this.nextAttemptAt <= 0) return LEGACY_ROUTE_RETRY_DELAYS_MS[this.failures - 1] ?? null;
    return Math.max(0, this.nextAttemptAt - now);
  }

  /**
   * Allows one recovery after the current throttle has elapsed. A second visibility
   * or online event during that window, and any event during a request, does not
   * start another read. A stored route is left alone.
   */
  allowForegroundRecovery(now = Date.now()): boolean {
    if (this.controller || this.stored || this.recoveryAllowed || !this.failedIdentity || this.failures === 0) {
      return false;
    }
    if (now < this.nextAttemptAt || now < this.cooldownUntil) return false;
    this.recoveryAllowed = true;
    if (this.failures >= LEGACY_ROUTE_ATTEMPT_LIMIT) {
      this.cooldownUntil = now + LEGACY_ROUTE_RETRY_DELAYS_MS[LEGACY_ROUTE_RETRY_DELAYS_MS.length - 1];
    }
    return true;
  }

  line(): RoutePoint[] {
    return this.stored ? copyLine(this.stored.line) : [];
  }

  stop(): void {
    this.abandon();
  }

  private finishFlight(): void {
    this.controller = null;
    this.flightIdentity = null;
    this.flightGeneration = 0;
  }

  private noteFailure(identity: CompletedRouteIdentity, now: number): void {
    if (!this.failedIdentity || !sameCompletedRoute(this.failedIdentity, identity)) {
      this.failures = 0;
    }
    this.failedIdentity = identity;
    this.failures += 1;
    if (this.failures < LEGACY_ROUTE_ATTEMPT_LIMIT) {
      this.nextAttemptAt = now + (LEGACY_ROUTE_RETRY_DELAYS_MS[this.failures - 1] ?? 0);
      return;
    }
    this.nextAttemptAt = now;
  }

  private abandon(): void {
    this.generation += 1;
    this.flightGeneration = 0;
    this.controller?.abort();
    this.controller = null;
    this.flightIdentity = null;
    this.stored = null;
    this.failures = 0;
    this.failedIdentity = null;
    this.recoveryAllowed = false;
    this.nextAttemptAt = 0;
    this.cooldownUntil = 0;
  }
}
