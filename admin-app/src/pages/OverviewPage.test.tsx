import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { DashboardSummary } from '../lib/types';
import { OverviewPage } from './OverviewPage';
import { RidersPage } from './RidersPage';

const request = vi.hoisted(() => vi.fn());

vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  return { ...actual, adminApi: { ...actual.adminApi, request } };
});

const summary: DashboardSummary = {
  deliveries: {
    total: 7,
    active: 2,
    completed: 4,
    cancelled: 1,
    failed: 0,
    byStatus: {
      CREATED: 0,
      SEARCHING: 2,
      NO_RIDER_FOUND: 0,
      ASSIGNED: 0,
      RIDER_ASSIGNED: 0,
      COLLECTING: 0,
      COLLECTED: 0,
      OUT_FOR_DELIVERY: 0,
      ARRIVED_AT_PICKUP: 0,
      PICKED_UP: 0,
      IN_TRANSIT: 0,
      ARRIVED_AT_DROPOFF: 0,
      DELIVERED: 4,
      CANCELLED: 1,
      FAILED: 0,
    },
    last24Hours: 3,
  },
  riders: {
    total: 6,
    pending: 2,
    approved: 3,
    suspended: 1,
    rejected: 0,
    availability: { available: 1, busy: 1, offline: 1 },
  },
  customers: { total: 9, individual: 7, business: 2, last24Hours: 1 },
  motorcycles: { total: 4, pending: 0, verified: 2, rejected: 1, revoked: 0 },
};

afterEach(() => {
  cleanup();
  request.mockReset();
});

const licencePage = {
  data: [],
  pagination: { page: 1, limit: 1, total: 4, totalPages: 4 },
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('admin overview', () => {
  it('opens the Riders page with the Pending approval card and filter selected', async () => {
    const pendingPage = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
    request.mockImplementation((path: string) => Promise.resolve(
      path === '/admin/dashboard/summary' ? summary :
        path.includes('verificationStatus=PENDING') ? licencePage : pendingPage,
    ));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/riders" element={<RidersPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('link', { name: /Rider approvals/ }));
    expect(await screen.findByRole('heading', { name: 'Riders' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pending approval' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Total riders' }).getAttribute('aria-pressed')).toBe('false');
    expect((screen.getByLabelText('Approval') as HTMLSelectElement).value).toBe('PENDING');
    expect((screen.getByLabelText('Licence') as HTMLSelectElement).value).toBe('');
    await waitFor(() => expect(request).toHaveBeenCalledWith('/admin/riders?page=1&limit=20&approvalStatus=PENDING'));
  });

  it('shows compact figures, nonzero statuses and failed count', async () => {
    request.mockImplementation((path: string) => Promise.resolve(String(path).includes('verificationStatus=PENDING') ? licencePage : summary));
    renderPage();
    expect(screen.getByText('Loading the overview')).toBeTruthy();
    expect(await screen.findByRole('link', { name: /Active deliveries/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    await screen.findByText('4', { selector: '.review-count' });
    expect(screen.getByRole('link', { name: /Active deliveries/ }).textContent).toContain('2');
    expect(screen.queryByRole('link', { name: /Completed/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Cancelled/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Customers/ }).textContent).toContain('9');
    expect(screen.getByText('Deliveries (last 24 hours)').parentElement?.textContent).toContain('3');
    const figures = screen.getByRole('region', { name: 'Key figures' });
    expect(figures.querySelectorAll('.overview-metric-copy > small')).toHaveLength(0);
    expect(screen.getByRole('link', { name: /Active deliveries/ }).getAttribute('href')).toBe('/deliveries');
    expect(screen.getByRole('link', { name: /Customers/ }).getAttribute('href')).toBe('/customers');
    expect(screen.getByRole('link', { name: /Failed/ }).textContent).toContain('0');
    const approvals = screen.getByRole('link', { name: /Rider approvals/ });
    const licences = screen.getByRole('link', { name: /Licence reviews/ });
    const motorcycles = screen.getByRole('link', { name: /Motorcycle reviews/ });
    expect(approvals.textContent).toContain('2');
    expect(approvals.className).toContain('review-attention');
    expect(approvals.getAttribute('href')).toBe('/riders?approvalStatus=PENDING');
    expect(licences.textContent).toContain('4');
    expect(licences.textContent).not.toContain('Open');
    expect(licences.getAttribute('href')).toBe('/riders?verificationStatus=PENDING');
    expect(motorcycles.textContent).toContain('0');
    expect(motorcycles.className).not.toContain('review-attention');
    expect(screen.queryByText('Action required')).toBeNull();
    const chart = screen.getByRole('heading', { name: 'Deliveries by status' }).closest('section') as HTMLElement;
    expect(chart.textContent).toContain('Searching');
    expect(chart.textContent).toContain('Delivered');
    expect(chart.textContent).not.toContain('Created');
    expect(chart.textContent).toContain('Failed');
    expect(chart.querySelector('.donut-center')?.textContent).toBe('7Total deliveries');
    const shown = [...chart.querySelectorAll('.overview-status-list b')].map((node) => Number(node.textContent));
    expect(shown).toEqual([2, 4, 1, 0]);
    expect(screen.getByRole('link', { name: 'View deliveries: Searching, 2' }).getAttribute('href')).toBe('/deliveries?status=SEARCHING');
    expect(chart.querySelector('.tone-search .status-share')?.textContent).toBe('28.6%');
    expect(chart.querySelectorAll('circle[data-status]')).toHaveLength(3);
    expect(chart.querySelector('circle[data-status=SEARCHING]')?.parentElement?.getAttribute('href')).toBe('/deliveries?status=SEARCHING');
    expect(chart.querySelector('circle[data-status=FAILED]')).toBeNull();
    expect(shown.reduce((sum, value) => sum + value, 0)).toBe(summary.deliveries.total);
    expect(Object.values(summary.deliveries.byStatus).reduce((sum, value) => sum + value, 0)).toBe(summary.deliveries.total);
    fireEvent.click(screen.getByRole('button', { name: 'Show all statuses' }));
    expect(chart.textContent).toContain('Created');
    expect(chart.textContent).toContain('Failed');
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(chart.textContent).not.toContain('Created');
    expect(screen.getByText('Available').parentElement?.textContent).toContain('1');
    expect(screen.getByText('Busy').parentElement?.textContent).toContain('1');
    expect(screen.getByText('Offline').parentElement?.textContent).toContain('1');
    expect(screen.getByText('3 approved riders · 2 verified motorcycles')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  });

  it('renders an empty ring for an empty delivery summary', async () => {
    const empty = { ...summary, deliveries: { ...summary.deliveries, total: 0, active: 0, completed: 0, cancelled: 0, last24Hours: 0, byStatus: {} } };
    request.mockImplementation((path: string) => Promise.resolve(path.includes('verificationStatus=PENDING') ? licencePage : empty));
    renderPage();
    expect(await screen.findByText('No deliveries are in a status yet.')).toBeTruthy();
    expect(document.querySelectorAll('circle[data-status]')).toHaveLength(0);
    expect(document.querySelector('.donut-center')?.textContent).toBe('0Total deliveries');
    expect(screen.getByRole('link', { name: 'View deliveries: Failed, 0' })).toBeTruthy();
  });

  it('renders a full ring when all deliveries share one status', async () => {
    const single = { ...summary, deliveries: { ...summary.deliveries, total: 7, byStatus: { DELIVERED: 7 } } };
    request.mockImplementation((path: string) => Promise.resolve(path.includes('verificationStatus=PENDING') ? licencePage : single));
    renderPage();
    await screen.findByRole('link', { name: 'View deliveries: Delivered, 7' });
    expect(document.querySelector('circle[data-status=DELIVERED]')?.getAttribute('stroke-dasharray')).toBe('100 0');
    expect(screen.getByText('100.0%')).toBeTruthy();
  });

  it('keeps the dashboard usable when licence counts fail', async () => {
    request.mockImplementation((path: string) => String(path).includes('verificationStatus=PENDING') ? Promise.reject(new Error('Unavailable')) : Promise.resolve(summary));
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Deliveries by status' })).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('Licence review count could not be refreshed');
    expect(screen.getByRole('link', { name: /Licence reviews/ }).textContent).toContain('—');
    expect(screen.getByRole('link', { name: /Rider approvals/ }).textContent).toContain('2');
  });

  it('shows an error without replacing the status counts', async () => {
    request.mockRejectedValue(new Error('The overview could not be loaded.'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('The overview could not be loaded.');
    expect(screen.queryByRole('heading', { name: 'Deliveries by status' })).toBeNull();
  });
});
