import {
  DISPATCH_RADIUS_MAX_METRES,
  DISPATCH_RADIUS_MIN_METRES,
  DISPATCH_ROUND_DELAYS_MS,
  DISPATCH_ROUND_RADII_METRES,
} from './dispatch.constants.js';

const INTERMEDIATE_AT_MS = DISPATCH_ROUND_DELAYS_MS[1];
const FINAL_AT_MS = DISPATCH_ROUND_DELAYS_MS[2];

export function isDispatchMaximumMetres(value: number): boolean {
  return Number.isInteger(value)
    && value >= DISPATCH_RADIUS_MIN_METRES
    && value <= DISPATCH_RADIUS_MAX_METRES;
}

/** Elapsed time since the authoritative search start. A future start is rejected. */
export function dispatchElapsedMillis(searchStartedAt: Date, now: Date): number {
  const started = searchStartedAt instanceof Date ? searchStartedAt.getTime() : Number.NaN;
  const current = now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(started) || !Number.isFinite(current) || current < started) {
    throw new RangeError('Search time is invalid');
  }
  return current - started;
}

/**
 * Radius for one search attempt. The final step is the snapshotted maximum,
 * not the historical 10 km constant. Identical successive steps are intentional
 * when the configured maximum is at or below an earlier step.
 */
export function activeDispatchRadiusMetres(maximumMetres: number, elapsedMs: number): number {
  if (!isDispatchMaximumMetres(maximumMetres)) {
    throw new RangeError('Dispatch radius is invalid');
  }
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new RangeError('Search time is invalid');
  }
  if (elapsedMs < INTERMEDIATE_AT_MS) {
    return Math.min(DISPATCH_ROUND_RADII_METRES[0], maximumMetres);
  }
  if (elapsedMs < FINAL_AT_MS) {
    return Math.min(DISPATCH_ROUND_RADII_METRES[1], maximumMetres);
  }
  return maximumMetres;
}

export function scheduledDispatchRadiusMetres(maximumMetres: number, searchStartedAt: Date, now: Date): number {
  return activeDispatchRadiusMetres(maximumMetres, dispatchElapsedMillis(searchStartedAt, now));
}
