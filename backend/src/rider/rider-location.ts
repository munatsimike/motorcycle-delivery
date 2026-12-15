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

/**
 * When the phone sends the GPS capture time, store that instant so a delayed
 * older reading cannot replace a newer one or look freshly captured.
 * A missing value keeps the server receipt time. A future phone clock is clamped.
 */
export function locationRecordedAt(body: unknown, now: Date): Date {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return now;
  if (!Object.prototype.hasOwnProperty.call(body, 'capturedAt')) return now;
  const value = (body as Record<string, unknown>).capturedAt;
  if (value == null) return now;
  const millis = typeof value === 'number' && Number.isFinite(value)
    ? value
    : typeof value === 'string' && /^-?\d+$/.test(value.trim())
      ? Number(value)
      : Number.NaN;
  if (!Number.isInteger(millis) || millis <= 0) {
    throw new BadRequestException('Enter a valid location');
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
