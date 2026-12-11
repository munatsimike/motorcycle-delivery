import { apiBaseUrl } from './env.ts';
import { applyManualPriceBookings, applyServiceAreaMode } from '../booking/places.ts';

let pending: Promise<void> | null = null;

export function loadServiceAreaMode(): Promise<void> {
  pending ??= readServiceAreaMode();
  return pending;
}

/** Bookings wait for the startup request. A page that renders first does not start another one. */
export function serviceAreaReady(): Promise<void> {
  return pending ?? Promise.resolve();
}

async function readServiceAreaMode(): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(`${apiBaseUrl()}/service-area`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) return;
    const body: unknown = await response.json();
    if (isCoverage(body)) {
      applyServiceAreaMode(body.mode);
      applyManualPriceBookings(body.manualPriceBookings === true);
    }
  } catch {
    // Keep the build default when the coverage endpoint is unreachable.
  } finally {
    clearTimeout(timer);
  }
}

function isCoverage(value: unknown): value is { mode: 'worldwide' | 'zimbabwe'; manualPriceBookings?: unknown } {
  return typeof value === 'object'
    && value !== null
    && 'mode' in value
    && (value.mode === 'worldwide' || value.mode === 'zimbabwe');
}
