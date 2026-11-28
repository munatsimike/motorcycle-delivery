import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  it.each([
    { ...cases[0], path: '/riders?page=3&verificationStatus=VERIFIED', card: 'Pending approval', param: 'approvalStatus=PENDING', select: 'Approval', value: 'PENDING' },
    { ...cases[1], path: '/motorcycles?page=3&registrationNumber=ABC', card: 'Verified', param: 'verificationStatus=VERIFIED', select: 'Verification', value: 'VERIFIED' },
    { ...cases[2], path: '/deliveries?page=3', card: 'Cancelled', param: 'status=CANCELLED', select: 'Status', value: 'CANCELLED' },
  ])('filters $name from the summary card and resets pagination', async (entry) => {
    request.mockImplementation((path: string) => Promise.resolve(path === '/admin/dashboard/summary' ? summary : emptyPage));
    renderPage(entry);
    const card = screen.getByRole('button', { name: entry.card });
    fireEvent.click(card);
    await waitFor(() => expect(request.mock.calls.some(([path]) => String(path) === `/admin/${entry.name}?page=1&limit=20&${entry.param}`)).toBe(true));
    expect(card.getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText(entry.select) as HTMLSelectElement).value).toBe(entry.value);
    fireEvent.click(screen.getByRole('button', { name: entry.total }));
    await waitFor(() => expect(request.mock.calls.some(([path]) => String(path) === `/admin/${entry.name}?page=1&limit=20`)).toBe(true));
  });

  it('finds active deliveries beyond the first server page', async () => {
    const row = { deliveryId: 'trip', deliveryType: 'EXPRESS', status: 'COLLECTED', pickupAddress: 'Active pickup', dropoffAddress: 'Destination', price: null, currency: 'USD', createdAt: '2026-11-28T10:00:00Z' };
    request.mockImplementation(async (path: string) => {
      if (path === '/admin/dashboard/summary') return summary;
      if (path.includes('limit=100')) {
        const page = Number(new URL(path, 'http://admin.local').searchParams.get('page'));
        return { data: page === 1 ? [{ ...row, deliveryId: 'done', status: 'DELIVERED', pickupAddress: 'Completed pickup' }] : [row], pagination: { page, limit: 100, total: 101, totalPages: 2 } };
      }
      return emptyPage;
    });
    renderPage({ ...cases[2], path: '/deliveries' });
    fireEvent.click(screen.getByRole('button', { name: 'Active deliveries' }));
    await waitFor(() => expect(screen.getAllByText('Active pickup').length).toBeGreaterThan(0));
    expect(screen.queryByText('Completed pickup')).toBeNull();
    expect(request.mock.calls.some(([path]) => String(path).includes('page=2&limit=100'))).toBe(true);
    expect(request.mock.calls.every(([path]) => !String(path).includes('status=ACTIVE'))).toBe(true);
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
