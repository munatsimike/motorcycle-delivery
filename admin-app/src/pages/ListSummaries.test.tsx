import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { DashboardSummary } from '../lib/types';
import { RidersPage } from './RidersPage';
import { MotorcyclesPage } from './MotorcyclesPage';
import { DeliveriesPage } from './DeliveriesPage';

const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  return { ...actual, adminApi: { ...actual.adminApi, request } };
});

const summary: DashboardSummary = {
  riders: { total: 14, approved: 8, pending: 3, rejected: 2, suspended: 1, availability: { available: 2, offline: 5, busy: 1 } },
  motorcycles: { total: 12, verified: 9, pending: 2, rejected: 1, revoked: 0 },
  deliveries: { total: 40, active: 5, completed: 20, cancelled: 14, failed: 1, byStatus: {}, last24Hours: 3 },
  customers: { total: 8, individual: 8, business: 0, last24Hours: 0 },
};
const emptyPage = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
const cases = [
  { name: 'riders', Page: RidersPage, path: '/riders?approvalStatus=PENDING', total: 'Total riders', value: '14', empty: 'No riders match these filters.' },
  { name: 'motorcycles', Page: MotorcyclesPage, path: '/motorcycles?verificationStatus=PENDING', total: 'Total motorcycles', value: '12', empty: 'No motorcycles match these filters.' },
  { name: 'deliveries', Page: DeliveriesPage, path: '/deliveries?status=DELIVERED', total: 'Total deliveries', value: '40', empty: 'No deliveries match this status.' },
];

afterEach(() => { cleanup(); request.mockReset(); });

function renderPage({ Page, path }: (typeof cases)[number]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Page/></MemoryRouter></QueryClientProvider>);
}

describe('admin list summaries', () => {
  it.each(cases)('shows global $name totals independently of a filtered list', async (entry) => {
    request.mockImplementation((path: string) => Promise.resolve(path === '/admin/dashboard/summary' ? summary : emptyPage));
    renderPage(entry);
    const region = screen.getByRole('region', { name: `All ${entry.name} statistics` });
    await waitFor(() => expect(within(region).getByText(entry.total).parentElement?.querySelector('b')?.textContent).toBe(entry.value));
    expect(await screen.findByText(entry.empty)).toBeTruthy();
  });

  it.each(cases)('keeps the $name list visible when summary loading fails', async (entry) => {
    request.mockImplementation((path: string) => path === '/admin/dashboard/summary' ? Promise.reject(new Error('Unavailable')) : Promise.resolve(emptyPage));
    renderPage(entry);
    expect(await screen.findByText('Summary statistics could not be refreshed. The list is still available.')).toBeTruthy();
    expect(await screen.findByText(entry.empty)).toBeTruthy();
    const region = screen.getByRole('region', { name: `All ${entry.name} statistics` });
    expect(within(region).getByText(entry.total).parentElement?.querySelector('b')?.textContent).toBe('—');
  });
});
