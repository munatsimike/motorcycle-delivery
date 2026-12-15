// Temporary, single-process development diagnostics. Never write these events to application logs.
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TTL = 60 * 60_000;
type Trace = { id: string; expiresAt: number; deliveryId?: string; events: object[] };
const traces = new Map<string, Trace>();

let resolvedCustomer: string | undefined;

export function resolveTraceCustomer(id: string | undefined) {
  resolvedCustomer = id && UUID.test(id) ? id : undefined;
}

export function traceWindowOpen() {
  const env = process.env;
  const until = Date.parse(env.GPS_TRACE_UNTIL ?? '');
  return env.RIDERS_DEPLOY_ENV === 'development' && env.RAILWAY_ENVIRONMENT_NAME === 'development'
    && (!env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT === 'development')
    && UUID.test(env.ADMIN_DEVELOPER_TOOLS_OWNER_ID ?? '')
    && Number.isFinite(until) && Date.now() < until;
}

export function diagnosticsEnabled() {
  return traceWindowOpen() && !!resolvedCustomer;
}

export function traceDeadline(customerId: string) {
  if (!diagnosticsEnabled() || customerId !== resolvedCustomer) return undefined;
  return Math.min(Date.now() + TTL, Date.parse(process.env.GPS_TRACE_UNTIL!));
}

function prune() {
  if (!diagnosticsEnabled()) traces.clear();
  for (const [id, trace] of traces) if (trace.expiresAt <= Date.now()) traces.delete(id);
}

export function readDiagnostics(userId?: string) {
  prune();
  if (!diagnosticsEnabled() || userId !== process.env.ADMIN_DEVELOPER_TOOLS_OWNER_ID) return null;
  return Array.from(traces.values());
}

export function customerTrace(customerId: string | undefined, id: unknown) {
  if (!diagnosticsEnabled() || customerId !== resolvedCustomer
    || typeof id !== 'string' || !UUID.test(id)) return;
  prune();
  let trace = traces.get(id);
  if (!trace) {
    if (traces.size >= 64) return;
    const expiresAt = Math.min(Date.now() + TTL, Date.parse(process.env.GPS_TRACE_UNTIL!));
    trace = { id, expiresAt, events: [] };
    traces.set(id, trace);
    const original = trace;
    setTimeout(() => {
      if (traces.get(id) === original) traces.delete(id);
    }, expiresAt - Date.now()).unref();
  }
  return trace;
}

export function deliveryTrace(deliveryId: string) {
  if (!diagnosticsEnabled()) return;
  prune();
  return Array.from(traces.values()).find(trace => trace.deliveryId === deliveryId);
}

export function record(trace: Trace | undefined, stage: string, data: object) {
  if (!trace || trace.expiresAt <= Date.now() || trace.events.length >= 96) return;
  trace.events.push({ stage, receivedAt: Date.now(), ...data });
}

function fields(data: unknown, keys: string[]) {
  const result: Record<string, string | number | boolean | null> = {};
  if (!data || typeof data !== 'object') return result;
  for (const key of keys) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value === 'string') result[key] = value.slice(0, 500);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) result[key] = value;
  }
  return result;
}

const position = ['latitude', 'longitude', 'accuracy', 'timestamp'];
export function recordClient(trace: Trace | undefined, body: unknown) {
  if (!trace || !body || typeof body !== 'object' || !('stage' in body)) return;
  if (body.stage === 'reading' || body.stage === 'selected' || body.stage === 'outcome' || body.stage === 'correction') {
    record(trace, body.stage, fields(body, [...position, 'sequence', 'address', 'index', 'reason', 'number',
      'previousAddress', 'previousLatitude', 'previousLongitude', 'outcome', 'source', 'fullAddress']));
  }
}

export function recordBooking(trace: Trace | undefined, stage: 'submitted' | 'persisted', data: unknown, deliveryId?: string) {
  if (!trace || !data || typeof data !== 'object' || !('pickup' in data)) return;
  if (deliveryId) trace.deliveryId = deliveryId;
  record(trace, stage, fields(data.pickup, ['latitude', 'longitude', 'address', 'coordinateSource']));
}

export function distanceMetres(lat: number, lng: number, otherLat: unknown, otherLng: unknown) {
  if (typeof otherLat !== 'number' || typeof otherLng !== 'number') return null;
  const rad = Math.PI / 180;
  const a = Math.sin((otherLat - lat) * rad / 2) ** 2
    + Math.cos(lat * rad) * Math.cos(otherLat * rad) * Math.sin((otherLng - lng) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function recordArrival(trace: Trace | undefined, body: unknown, pickup: { latitude: string | null; longitude: string | null }) {
  const fix = fields(body, [...position, 'radius', 'arrived', 'displayLatitude', 'displayLongitude']);
  const distance = pickup.latitude && pickup.longitude
    ? distanceMetres(Number(pickup.latitude), Number(pickup.longitude), fix.latitude, fix.longitude) : null;
  record(trace, 'arrival', { ...fix, pickupLatitude: pickup.latitude, pickupLongitude: pickup.longitude, distanceMetres: distance });
}

export type GpsTrace = ReturnType<typeof customerTrace>;
