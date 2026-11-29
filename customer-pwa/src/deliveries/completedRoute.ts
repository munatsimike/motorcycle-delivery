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

/** Remembers one successful pickup-to-drop-off line for the open tracking screen. */
export class CompletedRouteRead {
  private stored: StoredRoute | null = null;
  private controller: AbortController | null = null;
  private flightIdentity: CompletedRouteIdentity | null = null;
  private flightGeneration = 0;
  private generation = 0;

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
    const clearLine = this.stored !== null;
    this.controller?.abort();
    this.generation += 1;
    this.flightGeneration = this.generation;
    this.controller = new AbortController();
    this.flightIdentity = identity;
    if (clearLine) this.stored = null;
    return { action: 'fetch', generation: this.flightGeneration, signal: this.controller.signal, clearLine };
  }

  accept(generation: number, line: readonly RoutePoint[]): 'stored' | 'unavailable' | 'stale' {
    if (generation !== this.flightGeneration || !this.flightIdentity) return 'stale';
    const identity = this.flightIdentity;
    this.finishFlight();
    if (!reusableRouteLine(line)) {
      this.stored = null;
      return 'unavailable';
    }
    this.stored = { identity, line: copyLine(line) };
    return 'stored';
  }

  reject(generation: number, discarded: boolean): 'ignored' | 'retry' {
    if (generation !== this.flightGeneration || !this.flightIdentity) return 'ignored';
    this.finishFlight();
    if (discarded) return 'ignored';
    this.stored = null;
    return 'retry';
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

  private abandon(): void {
    this.generation += 1;
    this.flightGeneration = 0;
    this.controller?.abort();
    this.controller = null;
    this.flightIdentity = null;
    this.stored = null;
  }
}
