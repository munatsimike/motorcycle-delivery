const METRES_PER_DEGREE = 111_320;

/**
 * Display tolerance chosen after comparing 2, 3 and 5 metres.
 * Five metres reduces a 15 metre roundabout to five points and 4.4 metres of error.
 * Two metres keeps nine points and 1.1 metres of error, and keeps a right-angle corner.
 * The point and byte ceilings are guaranteed: tolerance grows until the display line fits.
 */
export const DISPLAY_TOLERANCE_METRES = 2;
/** Tried in order when a display line is still over the size ceiling. */
export const DISPLAY_TOLERANCE_STEPS_METRES = [2, 3, 5, 8, 12, 20, 40] as const;
export const DISPLAY_POINT_BUDGET = 800;
export const DISPLAY_BYTE_BUDGET = 48_000;
const LARGEST_TOLERANCE_METRES = 20_000_000;
const OPEN_SEGMENT_SOURCE_LIMIT = 160;
const OPEN_SEGMENT_RESULT_LIMIT = 48;

export type RoutePoint = { latitude: number; longitude: number };

export type DisplayRoute = {
  line: RoutePoint[];
  along: number[];
  toleranceMetres: number;
  relaxed: boolean;
};

type MarkedPoint = RoutePoint & { along: number };

export function displayRoute(
  points: readonly RoutePoint[],
  toleranceMetres = DISPLAY_TOLERANCE_METRES,
  limits: { pointBudget?: number; byteBudget?: number } = {},
): DisplayRoute {
  const pointBudget = limits.pointBudget ?? DISPLAY_POINT_BUDGET;
  const byteBudget = limits.byteBudget ?? DISPLAY_BYTE_BUDGET;
  const preferred = toleranceMetres > 0 ? toleranceMetres : DISPLAY_TOLERANCE_METRES;
  let selected = preferred;
  let kept = keepShape(points, selected);
  for (const candidate of toleranceCandidates(preferred)) {
    if (candidate <= selected) continue;
    if (withinBudget(kept, pointBudget, byteBudget)) break;
    selected = candidate;
    kept = keepShape(points, selected);
  }
  if (!withinBudget(kept, pointBudget, byteBudget)) {
    const first = kept[0];
    const last = kept[kept.length - 1];
    kept = first && last ? [first, last] : kept;
  }
  return {
    line: kept.map(plain),
    along: kept.map((point) => point.along),
    toleranceMetres: selected,
    relaxed: selected !== preferred,
  };
}

function toleranceCandidates(preferred: number): number[] {
  const candidates: number[] = [...DISPLAY_TOLERANCE_STEPS_METRES];
  if (!candidates.includes(preferred)) candidates.push(preferred);
  let extra = 80;
  while (extra <= LARGEST_TOLERANCE_METRES) {
    candidates.push(extra);
    extra *= 2;
  }
  candidates.sort((left, right) => left - right);
  return candidates;
}

function withinBudget(kept: readonly MarkedPoint[], pointBudget: number, byteBudget: number): boolean {
  if (kept.length <= 2) return true;
  if (kept.length > pointBudget) return false;
  return serializedRouteBytes(kept.map(plain)) <= byteBudget;
}

export function simplifyRoute(points: readonly RoutePoint[], toleranceMetres: number): RoutePoint[] {
  return keepShape(points, toleranceMetres).map(plain);
}

function keepShape(points: readonly RoutePoint[], toleranceMetres: number): MarkedPoint[] {
  const marked = markPoints(points);
  if (marked.length <= 2 || !(toleranceMetres > 0)) return marked;
  const keep = new Uint8Array(marked.length);
  keep[0] = 1;
  keep[marked.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, marked.length - 1]];
  let examined = 0;
  const examineBudget = Math.max(64, marked.length * 8 * Math.ceil(Math.log2(marked.length + 1)));
  while (stack.length > 0) {
    const range = stack.pop();
    if (!range) continue;
    const [start, end] = range;
    const origin = marked[start];
    const finish = marked[end];
    if (!origin || !finish || end <= start + 1) continue;
    examined += end - start;
    let farthest = 0;
    let index = -1;
    let balancedIndex = -1;
    const middle = (start + end) / 2;
    for (let cursor = start + 1; cursor < end; cursor += 1) {
      const point = marked[cursor];
      if (!point) continue;
      const distance = perpendicularMetres(point, origin, finish);
      if (distance > farthest) {
        farthest = distance;
        index = cursor;
      }
      if (distance > toleranceMetres && (balancedIndex === -1 || Math.abs(cursor - middle) < Math.abs(balancedIndex - middle))) {
        balancedIndex = cursor;
      }
    }
    if (!(index > start && farthest > toleranceMetres)) continue;
    if (examined > examineBudget && balancedIndex > start) index = balancedIndex;
    keep[index] = 1;
    stack.push([start, index], [index, end]);
  }
  return marked.filter((_, index) => keep[index] === 1);
}

export type DisplayTrack = {
  /** Remaining line, including the open-segment join. */
  line: RoutePoint[];
  /** Point on the full provider path at the cursor. This is not a display vertex. */
  progress: RoutePoint;
  /**
   * Open-segment head, without the next retained display vertex.
   * A single point means the head is the progress point.
   */
  join: RoutePoint[];
  /** First cached display vertex still ahead of the cursor. */
  nextIndex: number;
};

/**
 * Starts the drawn line at the rider's projected point.
 * The open segment is simplified again only when it is short, so a long collapsed
 * section cannot rebuild a large line on every tracking poll.
 */
export function trimDisplay(
  display: readonly RoutePoint[],
  along: readonly number[],
  path: readonly RoutePoint[],
  cursorMetres: number,
  toleranceMetres = DISPLAY_TOLERANCE_METRES,
): RoutePoint[] {
  return trackDisplay(display, along, path, cursorMetres, toleranceMetres)?.line
    ?? display.map((point) => ({ ...point }));
}

/**
 * Progress against the cached display line.
 * Vertices are chosen by their distance along the full provider path.
 * The simplified line's own length is not used, so a shortcut or a loop cannot
 * select a vertex the rider has not reached.
 */
export function trackDisplay(
  display: readonly RoutePoint[],
  along: readonly number[],
  path: readonly RoutePoint[],
  cursorMetres: number,
  toleranceMetres = DISPLAY_TOLERANCE_METRES,
): DisplayTrack | null {
  const marked = markPoints(path);
  const start = pointAlongMarked(marked, cursorMetres);
  if (!start) return null;
  const nextIndex = nextDisplayIndex(display, along, cursorMetres);
  const next = display[nextIndex];
  const nextAlong = along[nextIndex];
  if (!next || nextAlong == null) {
    const last = marked[marked.length - 1];
    const join = last && !samePoint(start, last) ? [start, plain(last)] : [start];
    return { line: join.map(copyPoint), progress: start, join, nextIndex };
  }
  const middle = marked.filter((point) => point.along > cursorMetres + 0.5 && point.along < nextAlong - 0.5);
  let join: RoutePoint[] = [start];
  if (middle.length > 0 && middle.length <= OPEN_SEGMENT_SOURCE_LIMIT) {
    const local = simplifyRoute([start, ...middle.map(plain), next], toleranceMetres);
    if (local.length >= 2 && local.length <= OPEN_SEGMENT_RESULT_LIMIT) join = local.slice(0, -1);
  }
  return {
    line: joinReusableDisplay(display, nextIndex, join),
    progress: start,
    join,
    nextIndex,
  };
}

/** Trims a cached display line with the server progress point and optional open-segment join. */
export function trimReusableDisplay(
  display: readonly RoutePoint[],
  along: readonly number[],
  cursorMetres: number,
  progress: RoutePoint,
  join: readonly RoutePoint[] = [],
): RoutePoint[] {
  const nextIndex = nextDisplayIndex(display, along, cursorMetres);
  const head = join.length > 0 ? join : [progress];
  if (display[nextIndex] == null) return head.map(copyPoint);
  return joinReusableDisplay(display, nextIndex, head);
}

function nextDisplayIndex(display: readonly RoutePoint[], along: readonly number[], cursorMetres: number): number {
  for (let index = 0; index < display.length; index += 1) {
    if ((along[index] ?? 0) > cursorMetres + 0.5) return index;
  }
  return display.length;
}

function joinReusableDisplay(
  display: readonly RoutePoint[],
  nextIndex: number,
  head: readonly RoutePoint[],
): RoutePoint[] {
  const line = head.map(copyPoint);
  for (const point of display.slice(nextIndex)) {
    const previous = line[line.length - 1];
    if (previous && samePoint(previous, point)) continue;
    line.push(point);
  }
  return line;
}

function copyPoint(point: RoutePoint): RoutePoint {
  return { latitude: point.latitude, longitude: point.longitude };
}

export function maximumDeviationMetres(source: readonly RoutePoint[], simplified: readonly RoutePoint[]): number {
  const original = markPoints(source).map(plain);
  if (original.length === 0 || simplified.length === 0) return 0;
  if (simplified.length === 1) {
    return original.reduce((max, point) => Math.max(max, segmentMetres(point, simplified[0] ?? point)), 0);
  }
  let max = 0;
  for (const point of original) {
    let nearest = Number.POSITIVE_INFINITY;
    for (let index = 0; index < simplified.length - 1; index += 1) {
      const start = simplified[index];
      const end = simplified[index + 1];
      if (!start || !end) continue;
      nearest = Math.min(nearest, perpendicularMetres(point, start, end));
    }
    max = Math.max(max, nearest);
  }
  return max;
}

export function serializedRouteBytes(line: readonly RoutePoint[]): number {
  return JSON.stringify(line).length;
}

function markPoints(points: readonly RoutePoint[]): MarkedPoint[] {
  const marked: MarkedPoint[] = [];
  let along = 0;
  for (const point of points) {
    if (!usablePoint(point)) continue;
    const previous = marked[marked.length - 1];
    if (previous && samePoint(previous, point)) continue;
    if (previous) along += segmentMetres(previous, point);
    marked.push({ latitude: point.latitude, longitude: point.longitude, along });
  }
  return marked;
}

function pointAlongMarked(marked: readonly MarkedPoint[], alongMetres: number): RoutePoint | null {
  if (marked.length === 0) return null;
  if (alongMetres <= 0) return plain(marked[0] ?? { latitude: 0, longitude: 0, along: 0 });
  for (let index = 0; index < marked.length - 1; index += 1) {
    const start = marked[index];
    const end = marked[index + 1];
    if (!start || !end) continue;
    if (end.along + 0.01 < alongMetres && index < marked.length - 2) continue;
    const span = end.along - start.along;
    const fraction = span < 0.5 ? 0 : Math.min(1, Math.max(0, (alongMetres - start.along) / span));
    return {
      latitude: start.latitude + (end.latitude - start.latitude) * fraction,
      longitude: start.longitude + (end.longitude - start.longitude) * fraction,
    };
  }
  const last = marked[marked.length - 1];
  return last ? plain(last) : null;
}

function usablePoint(point: RoutePoint | undefined): point is RoutePoint {
  return !!point
    && Number.isFinite(point.latitude)
    && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90
    && Math.abs(point.longitude) <= 180;
}

function samePoint(left: RoutePoint, right: RoutePoint): boolean {
  return Math.abs(left.latitude - right.latitude) < 1e-8 && Math.abs(left.longitude - right.longitude) < 1e-8;
}

function plain(point: MarkedPoint): RoutePoint {
  return { latitude: point.latitude, longitude: point.longitude };
}

function perpendicularMetres(point: RoutePoint, start: RoutePoint, end: RoutePoint): number {
  const endOffset = offsetMetres(start, end);
  const pointOffset = offsetMetres(start, point);
  const lengthSquared = endOffset.east * endOffset.east + endOffset.north * endOffset.north;
  if (lengthSquared < 0.25) return Math.hypot(pointOffset.east, pointOffset.north);
  const fraction = Math.min(1, Math.max(0, (
    pointOffset.east * endOffset.east + pointOffset.north * endOffset.north
  ) / lengthSquared));
  return Math.hypot(
    pointOffset.east - endOffset.east * fraction,
    pointOffset.north - endOffset.north * fraction,
  );
}

function segmentMetres(start: RoutePoint, end: RoutePoint): number {
  const offset = offsetMetres(start, end);
  return Math.hypot(offset.east, offset.north);
}

function offsetMetres(origin: RoutePoint, target: RoutePoint) {
  return {
    east: (target.longitude - origin.longitude) * METRES_PER_DEGREE * Math.cos((origin.latitude * Math.PI) / 180),
    north: (target.latitude - origin.latitude) * METRES_PER_DEGREE,
  };
}
