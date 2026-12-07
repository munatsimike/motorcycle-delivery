// Matches backend activeDispatchRadiusMetres. The steps are not configurable.
const FIRST_RADIUS_METRES = 2_000;
const SECOND_RADIUS_METRES = 5_000;
const SECOND_AT_MS = 20_000;
const FINAL_AT_MS = 40_000;

export function dispatchPreviewKilometres(maximumKilometres: number): {
  immediately: number;
  after20Seconds: number;
  after40Seconds: number;
} {
  return {
    immediately: radiusAt(maximumKilometres, 0),
    after20Seconds: radiusAt(maximumKilometres, SECOND_AT_MS),
    after40Seconds: radiusAt(maximumKilometres, FINAL_AT_MS),
  };
}

function radiusAt(maximumKilometres: number, elapsedMs: number): number {
  const maximumMetres = maximumKilometres * 1_000;
  if (elapsedMs < SECOND_AT_MS) {
    return Math.min(FIRST_RADIUS_METRES, maximumMetres) / 1_000;
  }
  if (elapsedMs < FINAL_AT_MS) {
    return Math.min(SECOND_RADIUS_METRES, maximumMetres) / 1_000;
  }
  return maximumKilometres;
}

export function wholeDispatchKilometres(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 30) {
    return null;
  }
  return parsed;
}

export function formatDispatchKilometres(kilometres: number): string {
  return `${kilometres} km`;
}
