export const ROUTE_COOLDOWN_MS = 300_000;

export function offerResponseSeconds(delivery: { status: string; offerResponseExpiresAt?: string | null }, now: number): number | null {
  if (delivery.status !== 'CREATED' || !delivery.offerResponseExpiresAt) return null;
  const deadline = Date.parse(delivery.offerResponseExpiresAt);
  return Number.isFinite(deadline) ? countdownSecondsUntil(deadline, now) : null;
}

/** Show only the clock for the current offer state, without changing either deadline. */
export function offerCountdownFor({ offersLoaded, offerCount, searchDeadline, decisionDeadline }: {
  offersLoaded: boolean;
  offerCount: number;
  searchDeadline: number;
  decisionDeadline: number;
}): { kind: 'search' | 'decision'; deadline: number } | null {
  if (offerCount > 0) {
    return Number.isFinite(decisionDeadline) ? { kind: 'decision', deadline: decisionDeadline } : null;
  }
  return offersLoaded && Number.isFinite(searchDeadline)
    ? { kind: 'search', deadline: searchDeadline }
    : null;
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
