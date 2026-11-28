import { adminApi } from './client';
import type { CustomerRow, Page } from './types';

// Match the existing dashboard definition of active deliveries.
export const ACTIVE_DELIVERY_STATUSES = new Set([
  'SEARCHING', 'ASSIGNED', 'RIDER_ASSIGNED', 'COLLECTING', 'COLLECTED',
  'OUT_FOR_DELIVERY', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DROPOFF',
]);

export function customerMatchesSummary(filter: string, now = Date.now()) {
  const cutoff = now - 24 * 60 * 60 * 1000;
  return (row: CustomerRow) => filter === 'RECENT'
    ? Date.parse(row.createdAt) >= cutoff
    : row.kind === filter;
}

// The current API supports search and single-status filtering, but not account
// kind, date or grouped statuses. Scan only on those explicit filter selections.
// Keep the filtered result in the query cache so paging does not repeat the scan.
export async function loadMatchingRows<T>(path: string, base: URLSearchParams, matches: (row: T) => boolean, signal: AbortSignal): Promise<Page<T>> {
  const data: T[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    signal.throwIfAborted();
    const query = new URLSearchParams(base);
    query.set('page', String(page));
    query.set('limit', '100');
    const result = await adminApi.request<Page<T>>(`${path}?${query}`);
    signal.throwIfAborted();
    data.push(...result.data.filter(matches));
    totalPages = result.pagination.totalPages;
    page += 1;
  } while (page <= totalPages);
  return { data, pagination: { page: 1, limit: 20, total: data.length, totalPages: Math.ceil(data.length / 20) } };
}

export function localPage<T>(result: Page<T>, requested: number): Page<T> {
  const totalPages = Math.ceil(result.data.length / 20);
  const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, totalPages || 1) : 1;
  return { data: result.data.slice((page - 1) * 20, page * 20), pagination: { page, limit: 20, total: result.data.length, totalPages } };
}
