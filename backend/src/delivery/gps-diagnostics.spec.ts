import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GooglePlacesClient } from './google-places.js';
import { GpsTraceActivation } from './gps-trace-activation.js';
import { resolveTraceCustomer, traceDeadline, customerTrace, deliveryTrace, readDiagnostics, recordArrival, recordBooking, recordClient } from './gps-diagnostics.js';

const customer = randomUUID();
const owner = randomUUID();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('RIDERS_DEPLOY_ENV', 'development');
  vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'development');
  vi.stubEnv('RAILWAY_ENVIRONMENT', 'development');
  resolveTraceCustomer(customer);
  vi.stubEnv('ADMIN_DEVELOPER_TOOLS_OWNER_ID', owner);
  vi.stubEnv('GPS_TRACE_UNTIL', new Date(Date.now() + 7200000).toISOString());
});

afterEach(() => {
  vi.stubEnv('GPS_TRACE_UNTIL', '');
  readDiagnostics(owner);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('requires matching development account, name and active admin, and stops at the deadline', async () => {
  vi.stubEnv('GPS_TRACE_PHONE', '+31000000000');
  vi.stubEnv('GPS_TRACE_NAME', 'Test');
  const db = { user: { findUnique: vi.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ accountStatus: 'ACTIVE', customerAccount: { id: customer, name: 'Test' } })
    .mockResolvedValueOnce({ accountStatus: 'ACTIVE', role: 'ADMIN' }) } };
  const activation = new GpsTraceActivation(db as never);
  await activation.onApplicationBootstrap();
  expect(traceDeadline(customer)).toBeUndefined();
  vi.stubEnv('GPS_TRACE_UNTIL', new Date(Date.now() + 1000).toISOString());
  await activation.onApplicationBootstrap();
  expect(traceDeadline(customer)).toBe(Date.now() + 1000);
  expect(traceDeadline(randomUUID())).toBeUndefined();
  const id = randomUUID();
  expect(customerTrace(customer, id)?.id).toBe(id);
  vi.advanceTimersByTime(1000);
  expect(readDiagnostics(owner)).toBeNull();
  expect(customerTrace(customer, id)).toBeUndefined();
});

it('fails closed outside development, without a test window, and for other accounts', () => {
  expect(customerTrace(randomUUID(), randomUUID())).toBeUndefined();
  expect(customerTrace(customer, 'bad')).toBeUndefined();
  expect(readDiagnostics(randomUUID())).toBeNull();
  for (const key of ['RIDERS_DEPLOY_ENV', 'RAILWAY_ENVIRONMENT_NAME', 'RAILWAY_ENVIRONMENT']) {
    vi.stubEnv(key, 'production');
    expect(customerTrace(customer, randomUUID())).toBeUndefined();
    expect(readDiagnostics(owner)).toBeNull();
    vi.stubEnv(key, 'development');
  }
  vi.stubEnv('GPS_TRACE_UNTIL', '');
  expect(customerTrace(customer, randomUUID())).toBeUndefined();
});

it('correlates 30 stationary tests, limits fields and expires without extending on arrival', () => {
  const ids = Array.from({ length: 30 }, () => randomUUID());
  for (const id of ids) {
    const trace = customerTrace(customer, id);
    recordClient(trace, { stage: 'reading', latitude: 0, longitude: 0, accuracy: 10, token: 'secret' });
    recordClient(trace, { stage: 'correction', previousAddress: '1Z', address: '3' });
    const data = { pickup: { latitude: '0', longitude: '0', address: '3', contactPhone: 'secret' } };
    recordBooking(trace, 'submitted', data);
    recordBooking(trace, 'persisted', data, id);
  }
  vi.advanceTimersByTime(3599000);
  recordArrival(deliveryTrace(ids[1]), { latitude: 0, longitude: 0.001, accuracy: 9 }, { latitude: '0', longitude: '0' });
  const result = readDiagnostics(owner)!;
  expect(result).toHaveLength(30);
  expect(result[1].events.at(-1)).toMatchObject({ stage: 'arrival', distanceMetres: expect.closeTo(111.195, 2) });
  expect(JSON.stringify(result)).not.toContain('secret');
  vi.advanceTimersByTime(1000);
  expect(readDiagnostics(owner)).toEqual([]);
});

it('preserves Google order and geometry privately without changing the address response', async () => {
  const trace = customerTrace(customer, randomUUID())!;
  const results = ['1Z', '3', '14'].map((number, i) => ({
    formatted_address: number + ' Road', place_id: 'p' + i, types: ['street_address'],
    geometry: { location_type: 'ROOFTOP', location: { lat: 0, lng: i / 1000 } },
  }));
  const client = new GooglePlacesClient('test', async () => new Response(JSON.stringify({ status: 'OK', results })));
  const response = await client.reverseGeocode(0, 0, trace);
  expect(response).toEqual(await client.reverseGeocode(0, 0));
  expect(response.results[0]).not.toHaveProperty('geometry');
  expect(trace.events[0]).toMatchObject({ candidates: [
    { placeId: 'p0', distanceMetres: 0, locationType: 'ROOFTOP' },
    { placeId: 'p1', returnedIndex: 1, distanceMetres: expect.closeTo(111.195, 2) },
    { placeId: 'p2', returnedIndex: 2 },
  ] });
});
