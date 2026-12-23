import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { RiderApprovalAudit, RiderDetail, RiderLicenceReview, RiderMotorcycleReview, RiderWalletSummary } from '../lib/types';
import { RiderPage } from './RiderPage';

const request = vi.hoisted(() => vi.fn());

vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  vi.spyOn(actual.adminApi, 'request').mockImplementation(request);
  return actual;
});

const RIDER = '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b';

const profile: RiderDetail = {
  riderProfileId: RIDER,
  fullName: 'Sample rider',
  phone: '+263000000000',
  email: null,
  accountStatus: 'ACTIVE',
  verificationStatus: 'VERIFIED',
  approvalStatus: 'APPROVED',
  availability: 'OFFLINE',
  licenceNumber: null,
  licenceClass: null,
  verifiedAt: null,
  licenceImage: null,
  motorcycles: [],
  createdAt: '2026-10-14T09:00:00.000Z',
  updatedAt: '2026-10-14T09:00:00.000Z',
};

function summary(source: RiderWalletSummary['borrowingLimitSource'], limit = '1.00'): RiderWalletSummary {
  return {
    riderProfileId: RIDER,
    balance: '-0.40',
    borrowingLimit: limit,
    borrowingLimitSource: source,
    reservedFees: '0.30',
    availableCapacity: '0.30',
    promotionalBalance: '1.50',
    availablePromotionalCredit: '1.20',
    newDeliveriesRestricted: false,
    currency: 'USD',
  };
}

afterEach(() => {
  cleanup();
  request.mockReset();
});

function renderPage(wallet: RiderWalletSummary, exceptions: Array<Record<string, string>> = [], availability = profile.availability, histories: { reviews?: RiderLicenceReview[]; approvals?: RiderApprovalAudit[]; motorcycles?: RiderDetail['motorcycles']; motorcycleReviews?: RiderMotorcycleReview[] } = {}) {
  const puts: unknown[] = [];
  request.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const method = options?.method ?? 'GET';
    if (method === 'GET' && path === `/admin/riders/${RIDER}`) return { ...profile, availability, motorcycles: histories.motorcycles ?? profile.motorcycles };
    if (method === 'GET' && path.startsWith(`/admin/riders/${RIDER}/activity`)) {
      return { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
    }
    if (method === 'GET' && path.startsWith(`/admin/riders/${RIDER}/licence-reviews`)) {
      const data = histories.reviews ?? [];
      return { data, pagination: { page: 1, limit: 20, total: data.length, totalPages: data.length ? 1 : 0 } };
    }
    if (method === 'GET' && path.startsWith(`/admin/riders/${RIDER}/approval-audits`)) {
      const data = histories.approvals ?? [];
      return { data, pagination: { page: 1, limit: 20, total: data.length, totalPages: data.length ? 1 : 0 } };
    }
    if (method === 'GET' && path.startsWith(`/admin/riders/${RIDER}/motorcycle-reviews`)) {
      const data = histories.motorcycleReviews ?? [];
      return { data, pagination: { page: 1, limit: 20, total: data.length, totalPages: data.length ? 1 : 0 } };
    }
    if (method === 'GET' && path === `/admin/riders/${RIDER}/wallet`) return wallet;
    if (method === 'GET' && path.startsWith(`/admin/riders/${RIDER}/wallet/payment-exceptions`)) {
      return { data: exceptions };
    }
    if (method === 'GET' && path.includes('currency=ZWG')) {
      return { transactions: [], nextCursor: null };
    }
    if (method === 'GET' && path.startsWith(`/admin/riders/${RIDER}/wallet/transactions`)) {
      return {
        transactions: [
          { id: 'top-up', type: 'TOP_UP', amount: '10.00', balanceAfter: '9.60', currency: 'USD', createdAt: '2026-10-14T10:00:00.000Z', reason: null, payment: { method: 'ECOCASH', internalReceiptId: null, externalReceiptNumber: null, ecocashReference: 'EC-1' } },
          { id: 'promo', type: 'PROMOTIONAL_CREDIT', amount: '1.50', balanceAfter: '1.50', currency: 'USD', createdAt: '2026-10-14T09:00:00.000Z', reason: 'Launch', payment: null },
          { id: 'fee', type: 'PLATFORM_FEE', amount: '-0.40', balanceAfter: '-0.40', currency: 'USD', createdAt: '2026-10-14T11:00:00.000Z', reason: null, payment: null },
        ],
        nextCursor: path.includes('cursor=') ? null : 'next-page',
      };
    }
    if (method === 'PUT' && path === `/admin/riders/${RIDER}/wallet/negative-limit`) {
      puts.push(options?.body);
      const body = options?.body as { borrowingLimit: string | null };
      if (body.borrowingLimit === null) return summary('DEFAULT', '1.00');
      return { ...wallet, borrowingLimit: body.borrowingLimit, borrowingLimitSource: 'OVERRIDE' as const };
    }
    if (method === 'POST' && path === `/admin/riders/${RIDER}/wallet/top-ups`) {
      return { amount: '5.50', currency: 'USD', balance: '5.10' };
    }
    throw new Error(`Unexpected ${method} ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/riders/${RIDER}`]}>
        <Routes>
          <Route path="/riders/:riderProfileId" element={<RiderPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return puts;
}

async function openWallet() {
  fireEvent.click(await screen.findByRole('tab', { name: 'Wallet' }));
}

describe('rider detail tabs', () => {
  it('displays administrator names in both histories without exposing internal IDs or the All riders link', async () => {
    const createdAt = '2026-10-14T09:00:00.000Z';
    const review = { id: 'review', decision: 'VERIFY', licenceNumber: '123', licenceClass: 'C', rejectionReason: null, reviewerId: 'internal-reviewer-id', licenceImageId: 'image', createdAt };
    const approval = { id: 'approval', actorId: 'internal-actor-id', action: 'APPROVE', previousApprovalStatus: 'PENDING', newApprovalStatus: 'APPROVED', createdAt };
    renderPage(summary('DEFAULT'), [], profile.availability, {
      reviews: [{ ...review, reviewerName: 'Ada Admin' }, { ...review, id: 'legacy-review', decision: 'REJECT', rejectionReason: 'Sample rejection' }],
      approvals: [{ ...approval, actorName: 'Sam Admin' }, { ...approval, id: 'legacy-approval', actorName: ' ' }],
    });
    const profilePanel = await screen.findByRole('tabpanel', { name: 'Profile' });
    expect(await within(profilePanel).findByText('Ada Admin')).toBeTruthy();
    const history = within(profilePanel).getByRole('table');
    expect(within(history).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['When', 'Decision', 'Administrator']);
    expect(within(history).getByText('Verified').classList.contains('good')).toBe(true);
    expect(within(history).getByText('Rejected').classList.contains('bad')).toBe(true);
    expect(within(history).queryByText('Verify')).toBeNull();
    expect(within(history).queryByText('Number 123 · class C')).toBeNull();
    expect(within(history).queryByText('Sample rejection')).toBeNull();
    expect(within(profilePanel).getByText('Name unavailable')).toBeTruthy();
    expect(within(profilePanel).queryByText('internal-reviewer-id')).toBeNull();
    expect(screen.queryByRole('link', { name: 'All riders' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    const account = screen.getByRole('tabpanel', { name: 'Account' });
    expect(await within(account).findByText('Sam Admin')).toBeTruthy();
    expect(within(account).getByText('Name unavailable')).toBeTruthy();
    expect(within(account).queryByText('internal-actor-id')).toBeNull();
  });

  it('shows a green Active badge only on the active motorcycle and hides verification labels', async () => {
    const bike = { id: 'bike-1', registrationNumber: 'BIKE 001', make: 'Yamaha', model: '125', colour: 'Blue', verificationStatus: 'VERIFIED', isActive: false };
    renderPage(summary('DEFAULT'), [], profile.availability, {
      motorcycles: [bike, { ...bike, id: 'bike-2', registrationNumber: 'BIKE 002', isActive: true }],
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'Motorcycles' }));
    const panel = screen.getByRole('tabpanel', { name: 'Motorcycles' });
    const cards = within(panel).getAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText('Make', { selector: 'dt' }).nextElementSibling?.textContent).toBe('Yamaha');
    expect(within(cards[1]).getByText('Colour', { selector: 'dt' }).nextElementSibling?.textContent).toBe('Blue');
    expect(within(cards[0]).queryByText('Active')).toBeNull();
    expect(within(cards[1]).getByText('Active').classList.contains('good')).toBe(true);
    expect(within(panel).queryByText('Verified')).toBeNull();
    expect(within(panel).queryByText('Verification')).toBeNull();
    expect(within(panel).queryByText('Active motorcycle')).toBeNull();
    expect(within(panel).getAllByRole('button', { name: 'Revoke' })).toHaveLength(2);
    expect(request.mock.calls.every((call) => (call[1]?.method ?? 'GET') === 'GET')).toBe(true);
  });

  it('shows motorcycle verification history with the administrator name', async () => {
    renderPage(summary('DEFAULT'), [], profile.availability, {
      motorcycleReviews: [{
        id: 'moto-review',
        motorcycleId: 'bike-1',
        decision: 'REJECT',
        registrationNumber: 'BIKE 001',
        previousVerificationStatus: 'PENDING',
        newVerificationStatus: 'REJECTED',
        reviewerId: 'internal-reviewer-id',
        reviewerName: 'Ada Admin',
        createdAt: '2026-10-14T09:00:00.000Z',
      }],
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'Motorcycles' }));
    const panel = screen.getByRole('tabpanel', { name: 'Motorcycles' });
    expect(await within(panel).findByText('Ada Admin')).toBeTruthy();
    expect(within(panel).getByText('BIKE 001')).toBeTruthy();
    expect(within(panel).queryByText('internal-reviewer-id')).toBeNull();
  });

  it('starts on Profile and groups existing information in five accessible tabs', async () => {
    renderPage(summary('DEFAULT'));
    const profileTab = await screen.findByRole('tab', { name: 'Profile' });
    expect(profileTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Profile' }).textContent).toContain('Licence verification history');
    expect(screen.getByRole('tabpanel', { name: 'Profile' }).textContent).not.toContain('Approval history');
    expect(screen.getByRole('tabpanel', { name: 'Profile' }).textContent).toContain('Verified');
    const title = screen.getByRole('heading', { name: 'Sample rider' }).parentElement!;
    expect(within(title).getByText('Not available').classList.contains('good')).toBe(false);
    expect(within(title).queryByText('Approved')).toBeNull();
    expect(screen.queryByText('Account: Active')).toBeNull();
    expect(screen.getAllByRole('tab').map((item) => item.textContent)).toEqual(['Profile', 'Account', 'Wallet', 'Deliveries', 'Motorcycles']);
    expect(screen.queryByRole('button', { name: 'Suspend rider' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    const account = screen.getByRole('tabpanel', { name: 'Account' });
    expect(account.textContent).toContain('Approval history');
    expect(within(account).getByText('Offline')).toBeTruthy();
    expect(within(account).getByText('Approved')).toBeTruthy();
    expect(within(account).getByText('Active')).toBeTruthy();
    expect(within(account).getByRole('button', { name: 'Suspend rider' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Negative wallet limit' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Deliveries' }));
    expect(screen.getByRole('tabpanel', { name: 'Deliveries' }).textContent).toContain('Delivery and assignment history');
    expect(screen.queryByRole('heading', { name: 'Driving licence' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Motorcycles' }));
    expect(screen.getByRole('heading', { name: 'Motorcycles' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Delivery and assignment history' })).toBeNull();
    await openWallet();
    expect(screen.getByRole('heading', { name: 'Manual top-up' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'USD wallet history' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'ZiG wallet history' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'USD' })).toHaveProperty('checked', true);
    expect(screen.getByRole('heading', { name: 'Payment exceptions' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Sample rider' })).toBeTruthy();
  });

  it.each(['AVAILABLE', 'BUSY', 'OFFLINE'])('shows a compact availability badge for %s', async (availability) => {
    renderPage(summary('DEFAULT'), [], availability);
    const title = (await screen.findByRole('heading', { name: 'Sample rider' })).parentElement!;
    const isAvailable = availability === 'AVAILABLE';
    const badge = within(title).getByText(isAvailable ? 'Available' : 'Not available');
    expect(badge.classList.contains('pill')).toBe(true);
    expect(badge.classList.contains('good')).toBe(isAvailable);
    expect(within(title).queryByText('Approved')).toBeNull();
  });

  it('supports keyboard navigation and preserves an unsaved wallet draft when switching tabs', async () => {
    renderPage(summary('DEFAULT'));
    const profileTab = await screen.findByRole('tab', { name: 'Profile' });
    profileTab.focus();
    fireEvent.keyDown(profileTab, { key: 'ArrowRight' });
    const accountTab = screen.getByRole('tab', { name: 'Account' });
    expect(accountTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(accountTab);
    fireEvent.keyDown(accountTab, { key: 'ArrowRight' });
    const walletTab = screen.getByRole('tab', { name: 'Wallet' });
    expect(walletTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(walletTab);
    fireEvent.change(await screen.findByLabelText('Custom limit (USD)'), { target: { value: '2.50' } });
    fireEvent.keyDown(walletTab, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Motorcycles' }).getAttribute('aria-selected')).toBe('true');
    await openWallet();
    expect(screen.getByLabelText('Custom limit (USD)')).toHaveProperty('value', '2.50');
    expect(request.mock.calls.every((call) => (call[1]?.method ?? 'GET') === 'GET')).toBe(true);
  });
});

describe('rider negative wallet limit', () => {
  it('shows the standard limit and does not offer a borrow request', async () => {
    renderPage(summary('DEFAULT'));
    await openWallet();
    expect(await screen.findByText('Standard limit')).toBeTruthy();
    expect(screen.getByText('No deliveries or offers are recorded for this rider.')).toBeTruthy();
    expect(screen.getByText('Motorcycle documents and photographs are not stored. Review uses the registration, make, model, and colour.')).toBeTruthy();
    expect(screen.getByText('USD 1.00')).toBeTruthy();
    expect(screen.getByText('USD -0.40')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use the global default' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: /borrow/i })).toBeNull();
  });

  it('saves a zero account limit without changing the displayed balance', async () => {
    const puts = renderPage(summary('DEFAULT'));
    await openWallet();
    fireEvent.change(await screen.findByLabelText('Custom limit (USD)'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review custom limit' }));
    expect(screen.getByText('Set this rider\'s negative wallet limit to USD 0.00. The balance stays USD -0.40.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save limit' }));
    await waitFor(() => expect(puts).toEqual([{ borrowingLimit: '0.00' }]));
    expect(await screen.findByText('Account-specific limit')).toBeTruthy();
    expect(screen.getByText('USD 0.00')).toBeTruthy();
    expect(screen.getByText('USD -0.40')).toBeTruthy();
    expect(request.mock.calls.some((call) => String(call[0]).includes('top-ups'))).toBe(false);
  });

  it('clears an account limit back to the global default', async () => {
    const puts = renderPage(summary('OVERRIDE', '2.00'));
    await openWallet();
    fireEvent.click(await screen.findByRole('button', { name: 'Use the global default' }));
    expect(screen.getByText('Use the global default for this rider. The balance stays USD -0.40.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save limit' }));
    await waitFor(() => expect(puts).toEqual([{ borrowingLimit: null }]));
    expect(await screen.findByText('Standard limit')).toBeTruthy();
    expect(screen.getByText('USD 1.00')).toBeTruthy();
    expect(screen.getByText('USD -0.40')).toBeTruthy();
  });

  it('rejects a negative limit before calling the server', async () => {
    const puts = renderPage(summary('DEFAULT'));
    await openWallet();
    fireEvent.change(await screen.findByLabelText('Custom limit (USD)'), { target: { value: '-1.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review custom limit' }));
    expect(screen.getByText('Enter the limit with up to two decimal places. Zero is allowed.')).toBeTruthy();
    expect(puts).toEqual([]);
  });

  it('shows the wallet summary, restriction, and ledger page', async () => {
    const restricted = { ...summary('DEFAULT'), newDeliveriesRestricted: true };
    renderPage(restricted);
    await openWallet();
    expect(await screen.findByText('Restricted from accepting new deliveries. The server reports the restriction and does not store a separate reason.')).toBeTruthy();
    expect(screen.getByText('USD -0.40')).toBeTruthy();
    expect(screen.getByText('USD -0.40').className).toContain('error');
    expect(screen.queryByText('ZiG 0.00')).toBeNull();
    expect(screen.queryByLabelText('Custom limit (ZiG)')).toBeNull();
    expect(screen.getAllByText('USD 0.30')).toHaveLength(2);
    expect(screen.getByText('USD 1.50')).toBeTruthy();
    expect(screen.getByText('USD 1.20')).toBeTruthy();
    expect(await screen.findByText('Top-up')).toBeTruthy();
    expect(screen.getByText('10.00')).toBeTruthy();
    expect(screen.getByText('EcoCash EC-1')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Administrator' })).toBeTruthy();
    expect(screen.getAllByText('Name unavailable').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Promotional credit').length).toBeGreaterThan(0);
    expect(screen.getByText('Launch')).toBeTruthy();
    expect(screen.getByText('Platform fee')).toBeTruthy();
    expect(screen.getByText('-0.40')).toBeTruthy();
    expect(screen.getByText('No payment exceptions are recorded.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(request.mock.calls.some((call) => String(call[0]).includes('cursor=next-page'))).toBe(true));
  });

  it('shows a ZiG wallet and a payment exception without a ZiG borrowing editor', async () => {
    renderPage({
      ...summary('DEFAULT'),
      zig: {
        riderProfileId: RIDER,
        balance: '12.00',
        promotionalBalance: '1.00',
        reservedFees: '0.25',
        availableCapacity: '11.75',
        availablePromotionalCredit: '1.00',
        currency: 'ZWG',
      },
    }, [{
      id: 'exception-1',
      riderName: 'Sample rider',
      paymentReference: 'PAY-1',
      currency: 'ZWG',
      amount: '5.00',
      code: 'USD_DEBT_AFTER_ZWG_PAYMENT',
      usdBalance: '-0.40',
      createdAt: '2026-10-14T12:00:00.000Z',
    }]);
    await openWallet();
    fireEvent.change(await screen.findByLabelText('Amount (USD)'), { target: { value: '5.00' } });
    fireEvent.click(screen.getByRole('radio', { name: 'ZiG' }));
    expect(screen.getByRole('radio', { name: 'ZiG' })).toHaveProperty('checked', true);
    expect(await screen.findByText('ZiG 12.00')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'ZiG wallet history' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'USD wallet history' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review top-up' })).toBeNull();
    expect(screen.queryByLabelText('Custom limit (USD)')).toBeNull();
    expect(screen.getByText('ZiG 11.75')).toBeTruthy();
    expect(screen.queryByLabelText('Custom limit (ZiG)')).toBeNull();
    expect(screen.getByText('USD_DEBT_AFTER_ZWG_PAYMENT')).toBeTruthy();
    expect(screen.getByText('PAY-1')).toBeTruthy();
    expect(screen.getByText('-0.40')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'USD' }));
    expect(screen.getByRole('radio', { name: 'USD' })).toHaveProperty('checked', true);
    expect(screen.getByLabelText('Amount (USD)')).toHaveProperty('value', '5.00');
    expect(screen.queryByRole('heading', { name: 'ZiG wallet history' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'USD wallet history' })).toBeTruthy();
    expect(request.mock.calls.every((call) => (call[1]?.method ?? 'GET') === 'GET')).toBe(true);
  });
});

it('rejects excess precision and records the reviewed manual top-up amount', async () => {
  renderPage(summary('DEFAULT'));
  await openWallet();
  const amount = await screen.findByLabelText('Amount (USD)');
  const review = screen.getByRole('button', { name: 'Review top-up' });

  fireEvent.change(amount, { target: { value: '5.555' } });
  fireEvent.click(review);
  expect(screen.getByText('Enter an amount greater than zero with up to two decimal places.')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);

  fireEvent.change(amount, { target: { value: '5.5' } });
  fireEvent.click(review);
  const dialog = within(screen.getByRole('dialog', { name: 'Confirm top-up' }));
  expect(dialog.getByText('USD 5.50')).toBeTruthy();
  expect(amount).toHaveProperty('value', '5.5');
  fireEvent.click(dialog.getByRole('checkbox', { name: 'I confirm this payment was received.' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Record payment' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    `/admin/riders/${RIDER}/wallet/top-ups`,
    expect.objectContaining({ method: 'POST', body: expect.objectContaining({ amount: '5.50' }) }),
  ));
});
