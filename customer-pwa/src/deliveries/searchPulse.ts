/** One radar sweep. Long enough to read, short enough to feel active. */
export const SEARCH_PULSE_MS = 2800;
export const SEARCH_RING_COUNT = 3;
export const SEARCH_PULSE_MIN_RADIUS_METRES = 140;
export const SEARCH_PULSE_GROWTH_METRES = 1360;

const PEAK_OPACITY = 0.16;

export type SearchPulseClock = {
  running: boolean;
  startedAt: number;
  elapsed: number;
};

/** Keeps a running sweep's start time. Pausing stores elapsed time; stopping starts the next sweep from the beginning. */
export function nextSearchPulseClock(clock: SearchPulseClock, now: number, mode: 'run' | 'pause' | 'stop'): SearchPulseClock {
  if (mode === 'stop') return { running: false, startedAt: now, elapsed: 0 };
  if (mode === 'pause') {
    if (!clock.running) return clock;
    return { running: false, startedAt: clock.startedAt, elapsed: now - clock.startedAt };
  }
  if (clock.running) return clock;
  return { running: true, startedAt: now - clock.elapsed, elapsed: clock.elapsed };
}

export function searchPulseProgress(startedAt: number, now: number): number {
  return ((now - startedAt) % SEARCH_PULSE_MS) / SEARCH_PULSE_MS;
}

export type SearchRing = {
  radius: number;
  opacity: number;
};

/** Rings for a search centered on a real coordinate. Progress is the fraction of the current sweep, from 0 to 1. */
export function searchPulseRings(progress: number, reduceMotion: boolean): SearchRing[] {
  if (reduceMotion) {
    return [{ radius: 520, opacity: 0.14 }];
  }
  const turn = wrap(progress);
  return Array.from({ length: SEARCH_RING_COUNT }, (_, index) => {
    const phase = wrap(turn + index / SEARCH_RING_COUNT);
    return {
      radius: SEARCH_PULSE_MIN_RADIUS_METRES + phase * SEARCH_PULSE_GROWTH_METRES,
      opacity: (1 - phase) * PEAK_OPACITY,
    };
  });
}

export function searchRingColor(opacity: number, strength = 1): string {
  const alpha = Math.max(0, Math.min(1, opacity * strength));
  return `rgba(22,155,98,${alpha.toFixed(3)})`;
}

function wrap(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return ((value % 1) + 1) % 1;
}
