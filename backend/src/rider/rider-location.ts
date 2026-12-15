import { BadRequestException } from '@nestjs/common';

export type GpsPoint = {
  latitude: string;
  longitude: string;
};

/** Optional horizontal accuracy in metres. Returns null for missing or unusable readings. */
export function readGpsAccuracy(body: unknown): number | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const value = record.accuracyMetres ?? record.accuracy;
  return usableAccuracy(value);
}

function usableAccuracy(value: unknown): number | null {
  const metres = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(metres) || metres <= 0 || metres > 1_000) return null;
  return metres;
}

/** Confirmation rejects anything older than this. Dispatch freshness is separate. */
export const LOCATION_CAPTURE_MAX_AGE_MS = 45_000;
/** A phone clock a few seconds ahead is still the same reading. */
export const LOCATION_CLOCK_SKEW_MS = 5_000;

/**
 * Capture time used for confirmation. Null means the client did not prove when
 * the GPS reading was taken, so the upload may refresh tracking but not confirmation.
 * A future time outside the skew is rejected. It is not rewritten into "now".
 * A reading older than the confirmation window is rejected, so a replay or a
 * delayed upload cannot refresh freshness.
 */
export function readLocationCapture(body: unknown, now: Date): Date | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  if (!Object.prototype.hasOwnProperty.call(body, 'capturedAt')) return null;
  const value = (body as Record<string, unknown>).capturedAt;
  if (value == null) return null;
  const millis = typeof value === 'number' && Number.isFinite(value)
    ? value
    : typeof value === 'string' && /^-?\d+$/.test(value.trim())
      ? Number(value)
      : Number.NaN;
  if (!Number.isInteger(millis) || millis <= 0) {
    throw new BadRequestException('Enter a valid location');
  }
  const earliest = now.getTime() - LOCATION_CAPTURE_MAX_AGE_MS;
  const latest = now.getTime() + LOCATION_CLOCK_SKEW_MS;
  if (millis < earliest || millis > latest) {
    throw new BadRequestException('Enter a current location');
  }
  return new Date(Math.min(millis, now.getTime()));
}

export function readGps(body: unknown): GpsPoint {
  const record = recordOf(body);
  return {
    latitude: readCoordinate(record.latitude, -90, 90),
    longitude: readCoordinate(record.longitude, -180, 180),
  };
}

function readCoordinate(value: unknown, minimum: number, maximum: number): string {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < minimum || numeric > maximum) {
    throw new BadRequestException('Enter a valid location');
  }
  return numeric.toFixed(7);
}

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('Enter a valid location');
  }
  return value as Record<string, unknown>;
}
