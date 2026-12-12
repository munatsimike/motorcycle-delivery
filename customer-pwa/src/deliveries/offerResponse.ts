export const ROUTE_COOLDOWN_MS = 300_000;

type MarketplaceDeadlines = {
  status: string;
  searchExpiresAt?: string | null;
  offerResponseExpiresAt?: string | null;
  deliverBy?: string | null;
};

export function offerResponseSeconds(delivery: MarketplaceDeadlines, now: number): number | null {
  const countdown = offerCountdownFor(delivery);
  return countdown?.kind === 'decision' ? countdownSecondsUntil(countdown.deadline, now) : null;
}

export function offerCountdownFor(delivery: MarketplaceDeadlines, availableBidCount?: number): { kind: 'search' | 'decision'; deadline: number } | null {
  if (delivery.status !== 'CREATED') return null;
  // Keep the authoritative expiry; only the displayed phase follows available bids.
  const kind = delivery.offerResponseExpiresAt && availableBidCount !== 0 ? 'decision' : 'search';
  const deadline = Date.parse(delivery.offerResponseExpiresAt ?? delivery.searchExpiresAt ?? '');
  if (!Number.isFinite(deadline)) return null;
  const deliverBy = Date.parse(delivery.deliverBy ?? '');
  return { kind, deadline: Number.isFinite(deliverBy) ? Math.min(deadline, deliverBy) : deadline };
}

/** Whole seconds left until an absolute deadline. Zero once the deadline has passed. */
export function countdownSecondsUntil(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** Waits until the displayed second changes, instead of waking on a fixed interval. */
export function millisecondsUntilCountdownChange(deadline: number, now: number): number | null {
  const remaining = deadline - now;
  if (!(remaining > 0)) return null;
  const partial = remaining % 1000;
  return partial === 0 ? 1000 : partial;
}

/** Delay until the next future instant. Past instants do not wake the parent. */
export function soonestDelay(instants: readonly number[], now: number): number | null {
  let soonest: number | null = null;
  for (const instant of instants) {
    if (!Number.isFinite(instant) || instant <= now) continue;
    const delay = instant - now;
    if (soonest === null || delay < soonest) soonest = delay;
  }
  return soonest;
}

export function offerResponseLabel(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function routeCooldownSeconds(delivery: { status: string; offerResponseExpiresAt?: string | null }, now: number): number {
  if (delivery.status !== 'NO_RIDER_FOUND' || !delivery.offerResponseExpiresAt) return 0;
  const deadline = Date.parse(delivery.offerResponseExpiresAt) + ROUTE_COOLDOWN_MS;
  return Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0;
}
export function routeCooldownErrorDeadline(message: string): number | null {
  const match = /ROUTE_COOLDOWN_UNTIL (\d{4}-\d{2}-\d{2}T[0-9:.]+Z)/.exec(message);
  const deadline = match ? Date.parse(match[1]) : NaN;
  return Number.isFinite(deadline) ? deadline : null;
}
