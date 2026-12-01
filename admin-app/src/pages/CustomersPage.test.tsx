import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { CustomersPage } from './CustomersPage';

const request = vi.hoisted(() => vi.fn());

vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  return { ...actual, adminApi: { ...actual.adminApi, request } };
});

const customer = {
  customerAccountId: '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b',
  name: 'Ada Stores',
  fullName: 'Ada Moyo',
  contactName: null,
  phone: '+263771000001',
  accountStatus: 'ACTIVE',
  kind: 'INDIVIDUAL',
  address: 'Harare',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
};

afterEach(() => {
  cleanup();
  request.mockReset();
});

function renderPage(path = '/customers') {
  request.mockImplementation(async (requested: string) => {
    if (requested === '/admin/dashboard/summary') {
      return { customers: { total: 45, individual: 40, business: 5, last24Hours: 3 } };
    }
    const url = new URL(requested, 'http://admin.local');
    return {
      data: url.searchParams.get('page') === '2' ? [] : [customer],
      pagination: { page: Number(url.searchParams.get('page') ?? '1'), limit: 20, total: 1, totalPages: 2 },
    };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/customers/:customerAccountId" element={<p>Customer details opened</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('customer search', () => {
  it('renders customer address and joined date without decorative icons', async () => {
    renderPage();
    const address = await screen.findByRole('cell', { name: customer.address });
    expect(address.querySelector('svg')).toBeNull();
    const joined = address.nextElementSibling;
    expect(joined?.textContent?.trim()).toBeTruthy();
    expect(joined?.querySelector('svg')).toBeNull();
    const mobileAddress = screen.getAllByText(customer.address).find((element) => element.closest('.customer-mobile-cards'));
    expect(mobileAddress).toBeTruthy();
    expect(mobileAddress?.querySelector('svg')).toBeNull();
  });

  it('opens customer details when clicking a non-name cell', async () => {
    renderPage();
    const phone = await screen.findByRole('cell', { name: customer.phone });
    fireEvent.click(phone);
    expect(await screen.findByText('Customer details opened')).toBeTruthy();
  });

  it('uses global customer statistics rather than the current page and exposes customer details', async () => {
    renderPage('/customers?q=Ada');
    expect(await screen.findByText('45')).toBeTruthy();
    expect(screen.getByText('40')).toBeTruthy();
    expect(screen.getByText('New (24 hours)')).toBeTruthy();
    expect((await screen.findAllByRole('link', { name: 'Ada Stores' }))[0].getAttribute('href')).toBe(`/customers/${customer.customerAccountId}`);
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'View Ada Stores' })).toBeNull();
    expect(screen.getAllByRole('columnheader')).toHaveLength(7);
    expect(document.querySelector('.customer-avatar')).toBeNull();
    expect(screen.queryByText('AS')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect((await screen.findByLabelText('Name or phone') as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(request.mock.calls.some((call) => String(call[0]) === '/admin/customers?page=1&limit=20')).toBe(true));
  });

  it('filters business customers across server pages and resets to all customers', async () => {
    renderPage('/customers');
    request.mockImplementation(async (requested: string) => {
      if (requested === '/admin/dashboard/summary') return { customers: { total: 101, individual: 100, business: 1, last24Hours: 0 } };
      const url = new URL(requested, 'http://admin.local');
      const page = Number(url.searchParams.get('page'));
      const scanning = url.searchParams.get('limit') === '100';
      return { data: scanning && page === 2 ? [{ ...customer, customerAccountId: 'business', name: 'Business account', kind: 'BUSINESS' }] : [customer], pagination: { page, limit: scanning ? 100 : 20, total: 101, totalPages: scanning ? 2 : 6 } };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Business' }));
    await waitFor(() => expect(screen.getAllByText('Business account').length).toBeGreaterThan(0));
    expect(screen.queryByText('Ada Stores')).toBeNull();
    expect(screen.getByRole('button', { name: 'Business' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Total customers' }));
    await waitFor(() => expect(screen.getAllByText('Ada Stores').length).toBeGreaterThan(0));
  });

  it('sends the search to the server and keeps it on the next page', async () => {
    renderPage();
    expect((await screen.findAllByText('Ada Stores')).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Name or phone'), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect((await screen.findAllByRole('link', { name: 'Ada Stores' })).length).toBeGreaterThan(0);
    expect(request.mock.calls.some((call) => String(call[0]).includes('q=Ada'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('No customers match this search.');
    const last = String(request.mock.calls.filter((call) => String(call[0]).startsWith('/admin/customers?')).at(-1)?.[0]);
    expect(last).toContain('page=2');
    expect(last).toContain('q=Ada');
  });
});
