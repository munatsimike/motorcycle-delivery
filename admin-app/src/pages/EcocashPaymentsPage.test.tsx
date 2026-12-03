import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { EcocashPaymentPage } from './EcocashPaymentPage';
import { EcocashPaymentsPage } from './EcocashPaymentsPage';

const request = vi.hoisted(() => vi.fn());

vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  return { ...actual, adminApi: { ...actual.adminApi, request } };
});

const payment = {
  paymentId: '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11',
  reference: 'REF-100',
  referenceCode: 'REF-100',
  clientCorrelator: 'corr-100',
  providerTransactionId: 'prov-100',
  ecocashReference: null,
  riderProfileId: '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a22',
  riderName: 'Tendai Moyo',
  riderPhone: '+263771000001',
  payerMsisdn: '263771000001',
  amount: '15.00',
  currency: 'USD',
  status: 'VERIFIED',
  creditStatus: 'verified_uncredited',
  providerVerified: true,
  walletCredited: false,
  createdAt: '2026-12-01T08:00:00.000Z',
  chargeAttemptedAt: '2026-12-01T08:00:00.000Z',
  verifiedAt: '2026-12-01T08:01:00.000Z',
  lastLookupAt: null,
  nextScheduledLookup: null,
  lookupParked: true,
  lastProviderResponseCode: '00',
  exception: { code: 'LOOKUP_AGE_EXCEEDED', reason: 'Automatic lookup stopped after the maximum lookup age. The payment was not marked failed.', usdBalance: '0.00', createdAt: '2026-12-02T00:00:00.000Z' },
  ledger: null,
  reconciliation: { events: [{ label: 'Provider verified the payment', at: '2026-12-01T08:01:00.000Z' }], nextScheduledLookup: null },
};

afterEach(() => {
  cleanup();
  request.mockReset();
});

function renderPayments() {
  request.mockResolvedValue({
    data: [payment],
    pagination: { page: 1, limit: 20, total: 4, totalPages: 1 },
    summary: { total: 4, credited: 1, pendingUnresolved: 2, verifiedUncredited: 1 },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/wallet/ecocash-payments']}>
        <Routes>
          <Route path="/wallet/ecocash-payments" element={<EcocashPaymentsPage />} />
          <Route path="/wallet/ecocash-payments/:paymentId" element={<EcocashPaymentPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('EcoCash payment monitoring', () => {
  it('shows summary counts and does not offer a credit or refund action', async () => {
    renderPayments();
    expect((await screen.findAllByRole('link', { name: 'REF-100' })).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Verified, not credited').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Total payments' }).textContent).toContain('4');
    expect(screen.queryByRole('button', { name: 'Credit wallet' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry charge' })).toBeNull();
  });

  it('filters verified but uncredited payments on the server', async () => {
    renderPayments();
    await screen.findAllByRole('link', { name: 'REF-100' });
    fireEvent.click(screen.getByRole('button', { name: 'Verified but uncredited' }));
    await vi.waitFor(() => {
      expect(request.mock.calls.some((call) => String(call[0]).includes('credit=verified_uncredited'))).toBe(true);
    });
  });

  it('shows an empty list and an error without a payment action', async () => {
    request.mockResolvedValueOnce({
      data: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
      summary: { total: 0, credited: 0, pendingUnresolved: 0, verifiedUncredited: 0 },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/wallet/ecocash-payments']}>
          <Routes><Route path="/wallet/ecocash-payments" element={<EcocashPaymentsPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('No EcoCash payments match these filters.')).toBeTruthy();
    unmount();
    request.mockRejectedValueOnce(new Error('Payments are unavailable'));
    const failed = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={failed}>
        <MemoryRouter initialEntries={['/wallet/ecocash-payments']}>
          <Routes><Route path="/wallet/ecocash-payments" element={<EcocashPaymentsPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Payments are unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Credit wallet' })).toBeNull();
  });

  it('sends a rider or reference search after the debounce', async () => {
    renderPayments();
    await screen.findAllByRole('link', { name: 'REF-100' });
    fireEvent.change(screen.getByPlaceholderText('Rider or payment reference'), { target: { value: 'REF-200' } });
    expect(request.mock.calls.some((call) => String(call[0]).includes('q=REF-200'))).toBe(false);
    await vi.waitFor(() => {
      expect(request.mock.calls.some((call) => String(call[0]).includes('q=REF-200'))).toBe(true);
    });
  });

  it('opens a read-only detail without treating a parked lookup as scheduled', async () => {
    request.mockImplementation(async (path: string) => {
      if (String(path).includes('/wallet/ecocash-payments/')) return payment;
      return { data: [payment], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 }, summary: { total: 1, credited: 0, pendingUnresolved: 0, verifiedUncredited: 1 } };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/wallet/ecocash-payments/018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11']}>
          <Routes>
            <Route path="/wallet/ecocash-payments/:paymentId" element={<EcocashPaymentPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Automatic lookup has stopped')).toBeTruthy();
    expect(screen.getByText('EcoCash verified this payment. The wallet has not been credited.')).toBeTruthy();
    expect(screen.getByText('No ledger credit is recorded.')).toBeTruthy();
    expect(screen.queryByText('9999')).toBeNull();
  });
});
