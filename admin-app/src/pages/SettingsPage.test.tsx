import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Outlet } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/client';
import { dispatchPreviewKilometres, formatDispatchKilometres } from '../lib/dispatch-radius';
import { when } from '../lib/labels';
import type { BorrowingLimitAudit, ClassTariff, DispatchConfig, DispatchConfigAudit, ExchangeRate, ExchangeRateAudit, Page, RiderRow, V2CommissionAudit, V2CommissionRate, WalletConfigAudit } from '../lib/types';
import { DeveloperToolsPage, useDeveloperToolsAccess } from './DeveloperTools';
import { SettingsPage } from './SettingsPage';

const request = vi.hoisted(() => vi.fn());

vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  return { ...actual, adminApi: { ...actual.adminApi, request } };
});

type Call = { path: string; body?: unknown };

const wallet = { configVersion: 1, currency: 'USD', welcomeBonus: '0.00', defaultBorrowingLimit: '0.00', platformFee: '0.00' };
const emptyV2Audits: Page<V2CommissionAudit> = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
const openingDispatch: DispatchConfig = { configVersion: 1, maximumRadiusMetres: 10_000, maximumRadiusKilometres: 10 };
const emptyDispatchAudits: Page<DispatchConfigAudit> = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
const openingRate: ExchangeRate = { rateVersion: 1, zigPerUsd: '33.0000', usd: '1.00', createdById: null, createdAt: '2026-11-16T22:00:00.000Z' };
const emptyRateAudits: Page<ExchangeRateAudit> = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };

const world = {
  developerTools: null as null | { environment: 'development' | 'production'; backendUrl: string; customerPwaUrl: string; otherAdminUrl: string },
  express: null as ClassTariff | null,
  flexible: null as ClassTariff | null,
  expressError: null as Error | null,
  failPublish: null as string | null,
  publishGate: null as Promise<void> | null,
  posts: [] as Call[],
  puts: [] as unknown[],
  walletPuts: [] as unknown[],
  dispatch: openingDispatch,
  dispatchAudits: emptyDispatchAudits,
  dispatchError: null as Error | null,
  dispatchAuditError: null as Error | null,
  dispatchPutError: null as Error | null,
  dispatchGate: null as Promise<void> | null,
  dispatchPuts: [] as unknown[],
  v2Posts: [] as unknown[],
  v2Rate: { configured: false } as V2CommissionRate,
  v2Audits: emptyV2Audits,
  walletAudits: { data: [] as WalletConfigAudit[], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
  limitAudits: { data: [] as BorrowingLimitAudit[], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
  riders: { data: [] as RiderRow[], pagination: { page: 1, limit: 8, total: 0, totalPages: 0 } },
};

beforeEach(() => {
  world.developerTools = null;
  world.express = null;
  world.flexible = null;
  world.expressError = null;
  world.failPublish = null;
  world.publishGate = null;
  world.posts = [];
  world.puts = [];
  world.walletPuts = [];
  world.dispatch = openingDispatch;
  world.dispatchAudits = emptyDispatchAudits;
  world.dispatchError = null;
  world.dispatchAuditError = null;
  world.dispatchPutError = null;
  world.dispatchGate = null;
  world.dispatchPuts = [];
  world.v2Posts = [];
  world.v2Rate = { configured: false };
  world.v2Audits = emptyV2Audits;
  world.walletAudits = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
  world.limitAudits = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
  world.riders = { data: [], pagination: { page: 1, limit: 8, total: 0, totalPages: 0 } };
  request.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const method = options?.method ?? 'GET';
    if (path === '/admin/developer-tools') {
      if (!world.developerTools) throw new ApiError('Forbidden', 403);
      return world.developerTools;
    }
    if (method === 'PUT' && path === '/admin/delivery-pricing') {
      world.puts.push(options?.body);
      return classTariff('EXPRESS', 5);
    }
    if (method === 'POST' && path.includes('/windows/')) {
      world.posts.push({ path, body: options?.body });
      if (world.failPublish) {
        throw new ApiError(world.failPublish, 400);
      }
      const next = path.includes('FLEXIBLE') ? world.flexible : world.express;
      return next;
    }
    if (method === 'POST' && path.startsWith('/admin/delivery-pricing/classes/')) {
      world.posts.push({ path, body: options?.body });
      if (world.publishGate) {
        await world.publishGate;
      }
      if (world.failPublish) {
        throw new ApiError(world.failPublish, 400);
      }
      if (path.endsWith('/FLEXIBLE')) {
        return world.flexible;
      }
      return world.express;
    }
    if (method === 'POST' && path === '/admin/v2-commission-rate') {
      world.v2Posts.push(options?.body);
      return {
        configured: true,
        basisPoints: 0,
        percentage: '0',
        rateVersion: 1,
        createdById: 'admin-1',
        createdAt: '2026-10-24T07:00:00.000Z',
      };
    }
    if (path.startsWith('/admin/wallet-config/audits')) return world.walletAudits;
    if (path.startsWith('/admin/wallet-borrowing-limit-audits')) {
      const selected = new URL(path, 'http://local').searchParams.get('riderProfileId');
      const rows = selected ? world.limitAudits.data.filter((row) => row.riderProfileId === selected) : world.limitAudits.data;
      return { data: rows, pagination: { page: 1, limit: 20, total: rows.length, totalPages: rows.length === 0 ? 0 : 1 } };
    }
    if (path.startsWith('/admin/riders?')) return world.riders;
    if (path === '/admin/wallet-config') {
      if (method === 'PUT') world.walletPuts.push(options?.body);
      return wallet;
    }
    if (path === '/admin/dispatch-config') {
      if (method === 'GET' && world.dispatchError) throw world.dispatchError;
      if (method === 'PUT') {
        world.dispatchPuts.push(options?.body);
        if (world.dispatchGate) await world.dispatchGate;
        if (world.dispatchPutError) throw world.dispatchPutError;
        const body = options?.body as { maximumRadiusKilometres: number };
        world.dispatch = {
          configVersion: world.dispatch.configVersion + 1,
          maximumRadiusKilometres: body.maximumRadiusKilometres,
          maximumRadiusMetres: body.maximumRadiusKilometres * 1_000,
        };
        return world.dispatch;
      }
      return world.dispatch;
    }
    if (path.startsWith('/admin/dispatch-config/audits')) {
      if (world.dispatchAuditError) throw world.dispatchAuditError;
      return world.dispatchAudits;
    }
    if (path === '/admin/v2-commission-rate') return world.v2Rate;
    if (path.startsWith('/admin/v2-commission-rate/audits')) return world.v2Audits;
    if (method === 'POST' && path === '/admin/exchange-rate') {
      return { ...openingRate, zigPerUsd: '34.0000', rateVersion: 2, createdById: 'admin-1' };
    }
    if (path === '/admin/exchange-rate') return openingRate;
    if (path.startsWith('/admin/exchange-rate/audits')) return emptyRateAudits;
    if (path === '/admin/delivery-pricing/classes/EXPRESS') {
      if (world.expressError) throw world.expressError;
      return world.express;
    }
    if (path === '/admin/delivery-pricing/classes/FLEXIBLE') return world.flexible;
    throw new Error(`Unexpected ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
});

describe('admin wallet settings', () => {
  it('shows administrator and rider names without raw identifiers', async () => {
    const riderId = '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a22';
    const adminId = '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a33';
    world.walletAudits = {
      data: [
        { id: 'audit-admin', configVersion: 2, actorType: 'ADMIN', actorId: adminId, actorName: 'Ada Admin', previousWelcomeBonus: '0.00', previousDefaultBorrowingLimit: '0.00', previousPlatformFee: '0.00', newWelcomeBonus: '1.00', newDefaultBorrowingLimit: '1.00', newPlatformFee: '0.30', createdAt: '2026-12-01T08:00:00.000Z' },
        { id: 'audit-system', configVersion: 1, actorType: 'SYSTEM', actorId: null, actorName: null, previousWelcomeBonus: null, previousDefaultBorrowingLimit: null, previousPlatformFee: null, newWelcomeBonus: '0.00', newDefaultBorrowingLimit: '0.00', newPlatformFee: '0.00', createdAt: '2026-11-01T08:00:00.000Z' },
      ],
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
    };
    world.limitAudits = {
      data: [{ id: 'limit-1', riderWalletId: 'wallet-1', riderProfileId: riderId, riderName: 'Tendai Moyo', actorId: adminId, actorName: null, previousOverride: null, newOverride: '5.00', createdAt: '2026-12-02T08:00:00.000Z' }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    };
    world.riders = {
      data: [{ riderProfileId: riderId, fullName: 'Tendai Moyo', phone: '+263771000001', accountStatus: 'ACTIVE', verificationStatus: 'VERIFIED', approvalStatus: 'APPROVED', availability: 'OFFLINE', createdAt: '2026-11-01T08:00:00.000Z' }],
      pagination: { page: 1, limit: 8, total: 1, totalPages: 1 },
    };
    await renderReady();
    expect(await screen.findByText('Currency: USD')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Wallet history' })).toBeTruthy();
    expect(screen.queryByText(/\bversion\b/i)).toBeNull();
    expect(screen.getByText('Ada Admin')).toBeTruthy();
    expect(screen.getByText('System')).toBeTruthy();
    const rider = screen.getByRole('link', { name: 'Tendai Moyo' });
    expect(rider.getAttribute('href')).toBe(`/riders/${riderId}`);
    expect(screen.getAllByText('Unavailable')).toHaveLength(1);
    expect(screen.queryByText(adminId)).toBeNull();
    expect(screen.queryByText(riderId)).toBeNull();
    fireEvent.change(screen.getByLabelText('Rider'), { target: { value: 'Tendai' } });
    await waitFor(() => expect(request.mock.calls.some((call) => String(call[0]).includes('name=Tendai'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: /Tendai Moyo/ }));
    await waitFor(() => expect(request.mock.calls.some((call) => String(call[0]).includes(`riderProfileId=${riderId}`))).toBe(true));
    expect(screen.queryByText(riderId)).toBeNull();
  });

  it('restores the full history when cleared and keeps riders who share a name distinct', async () => {
    const firstId = '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a22';
    const secondId = '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a44';
    const adminId = '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a33';
    world.limitAudits = {
      data: [
        { id: 'limit-1', riderWalletId: 'wallet-1', riderProfileId: firstId, riderName: 'Tendai Moyo', actorId: adminId, actorName: 'Ada Admin', previousOverride: null, newOverride: '5.00', createdAt: '2026-12-02T08:00:00.000Z' },
        { id: 'limit-2', riderWalletId: 'wallet-2', riderProfileId: secondId, riderName: 'Tendai Moyo', actorId: adminId, actorName: 'Ada Admin', previousOverride: null, newOverride: '9.00', createdAt: '2026-12-03T08:00:00.000Z' },
      ],
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
    };
    world.riders = {
      data: [
        { riderProfileId: firstId, fullName: 'Tendai Moyo', phone: '+263771000001', accountStatus: 'ACTIVE', verificationStatus: 'VERIFIED', approvalStatus: 'APPROVED', availability: 'OFFLINE', createdAt: '2026-11-01T08:00:00.000Z' },
        { riderProfileId: secondId, fullName: 'Tendai Moyo', phone: '+263771000002', accountStatus: 'ACTIVE', verificationStatus: 'VERIFIED', approvalStatus: 'APPROVED', availability: 'OFFLINE', createdAt: '2026-11-02T08:00:00.000Z' },
      ],
      pagination: { page: 1, limit: 8, total: 2, totalPages: 1 },
    };
    await renderReady();
    expect(screen.getByText('5.00')).toBeTruthy();
    expect(screen.getByText('9.00')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Rider'), { target: { value: 'Tendai' } });
    const choices = await screen.findAllByRole('button', { name: /Tendai Moyo/ });
    const firstChoice = choices.find((button) => button.textContent?.includes('771000001'));
    const secondChoice = choices.find((button) => button.textContent?.includes('771000002'));
    if (!firstChoice || !secondChoice) throw new Error('Both riders should be offered');
    fireEvent.click(firstChoice);
    await waitFor(() => expect(screen.getByText('5.00')).toBeTruthy());
    expect(screen.queryByText('9.00')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Tendai Moyo' })[0]?.getAttribute('href')).toBe(`/riders/${firstId}`);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => {
      expect(screen.getByText('5.00')).toBeTruthy();
      expect(screen.getByText('9.00')).toBeTruthy();
    });
    expect(request.mock.calls.filter((call) => String(call[0]).startsWith('/admin/wallet-borrowing-limit-audits')).at(-1)?.[0]).not.toContain('riderProfileId=');
    fireEvent.change(screen.getByLabelText('Rider'), { target: { value: 'Tendai' } });
    const again = await screen.findAllByRole('button', { name: /Tendai Moyo/ });
    const other = again.find((button) => button.textContent?.includes('771000002'));
    if (!other) throw new Error('The second rider should be offered');
    fireEvent.click(other);
    await waitFor(() => expect(screen.getByText('9.00')).toBeTruthy());
    expect(screen.queryByText('5.00')).toBeNull();
    expect(screen.getByRole('link', { name: 'Tendai Moyo' }).getAttribute('href')).toBe(`/riders/${secondId}`);
    expect(screen.queryByText(firstId)).toBeNull();
    expect(screen.queryByText(secondId)).toBeNull();
  });

  it('normalizes wallet amounts for review and submission without rewriting the inputs', async () => {
    await renderReady();
    expect(screen.getByRole('tab', { name: 'Wallet' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Default negative wallet limit')).toBeTruthy();
    expect(screen.queryByLabelText('Default borrowing limit')).toBeNull();
    const welcomeBonus = screen.getByLabelText('Welcome bonus');
    const platformFee = screen.getByLabelText('Platform fee');
    fireEvent.change(welcomeBonus, { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Default negative wallet limit'), { target: { value: '0' } });
    fireEvent.change(platformFee, { target: { value: '5.555' } });
    const review = screen.getByRole('button', { name: 'Review wallet settings' });
    fireEvent.click(review);
    expect(screen.getByText('Enter wallet amounts with up to two decimal places. Zero is allowed.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(world.walletPuts).toEqual([]);
    fireEvent.change(platformFee, { target: { value: '5.5' } });
    fireEvent.click(review);
    const dialog = screen.getByRole('dialog', { name: 'Save wallet settings?' });
    expect(within(dialog).getByText('Welcome bonus')).toBeTruthy();
    expect(within(dialog).getByText('Default negative wallet limit')).toBeTruthy();
    expect(within(dialog).getByText('Platform fee')).toBeTruthy();
    expect(within(dialog).getByText('USD 5.00')).toBeTruthy();
    expect(within(dialog).getByText('USD 0.00')).toBeTruthy();
    expect(within(dialog).getByText('USD 5.50')).toBeTruthy();
    expect(welcomeBonus).toHaveProperty('value', '5');
    expect(platformFee).toHaveProperty('value', '5.5');
    expect(within(dialog).getAllByRole('button').map(button => button.textContent)).toEqual(['Cancel', 'Save settings']);
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(world.walletPuts).toEqual([{
      currency: 'USD',
      welcomeBonus: '5.00',
      defaultBorrowingLimit: '0.00',
      platformFee: '5.50',
    }]));
  });

  it('uses the secondary action first and cancels without saving', async () => {
    await renderReady();
    const review = screen.getByRole('button', { name: 'Review wallet settings' });
    review.focus();
    fireEvent.click(review);
    const dialog = screen.getByRole('dialog', { name: 'Save wallet settings?' });
    const [cancel, save] = within(dialog).getAllByRole('button');
    expect(cancel.className).toBe('button-cancel');
    expect(save.className).toBe('button');
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(world.walletPuts).toEqual([]);
    expect(document.activeElement).toBe(review);
  });

  it('loads another settings section only after its tab is opened', async () => {
    await renderReady();
    const tabs = within(screen.getByRole('tablist', { name: 'Settings' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Wallet', 'Pricing', 'Dispatch', 'Commission', 'Exchange rate']);
    expect(screen.queryByRole('heading', { name: 'Commission percentage' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Exchange rate' })).toBeNull();
    expect(request.mock.calls.some(([path]) => path === '/admin/v2-commission-rate' || path === '/admin/exchange-rate')).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Commission' }));
    expect(await screen.findByRole('heading', { name: 'Commission percentage' })).toBeTruthy();
    expect(screen.queryByLabelText('Default negative wallet limit')).toBeNull();
    await waitFor(() => expect(request).toHaveBeenCalledWith('/admin/v2-commission-rate'));
    expect(screen.getByRole('tab', { name: 'Commission' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Commission history' })).toBeTruthy();
    expect(await screen.findByText('No commission changes have been published.')).toBeTruthy();
  });
});

describe('admin pricing settings', () => {
  it('shows Express and Flexible pricing without the legacy tariff or commission policy', async () => {
    await renderReady('pricing');
    expect(screen.queryByRole('tab', { name: 'V1 Legacy' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Commission policy' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Express' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Flexible' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Pricing history' })).toBeNull();
    expect(request.mock.calls.some(([path]) => String(path).includes('/admin/delivery-pricing/audits'))).toBe(false);
    expect(screen.queryByRole('heading', { name: 'Commission percentage' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Commission' }));
    expect(await screen.findByRole('heading', { name: 'Commission percentage' })).toBeTruthy();
  });

  it('keeps Express and Flexible drafts apart', async () => {
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const express = await screen.findByRole('tabpanel', { name: 'Express' });
    expect(express.textContent).toContain('Express pricing has not been published');
    fireEvent.change(within(express).getByLabelText('Pricing model'), { target: { value: 'FIXED' } });
    fireEvent.change(within(express).getByLabelText('Base fee'), { target: { value: '9.00' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Flexible' }));
    const flexible = await screen.findByRole('tabpanel', { name: 'Flexible' });
    expect(flexible.textContent).toContain('Flexible pricing has not been published');
    expect(within(flexible).queryByDisplayValue('9.00')).toBeNull();
    expect(within(flexible).queryByLabelText('Base fee')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    expect((within(await screen.findByRole('tabpanel', { name: 'Express' })).getByLabelText('Base fee') as HTMLInputElement).value).toBe('9.00');
  });

  it('shows an empty class without invented prices', async () => {
    world.expressError = new ApiError('Express pricing is not available', 404);
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    expect(panel.textContent).toContain('Enter a tariff to get started.');
    expect(panel.textContent).not.toContain('Express pricing is not available');
    expect(panel.textContent).not.toContain('0.00');
    expect((within(panel).getByLabelText('Pricing model') as HTMLSelectElement).value).toBe('');
  });

  it('shows only the money fields for the selected model', async () => {
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    const model = within(panel).getByLabelText('Pricing model');
    fireEvent.change(model, { target: { value: 'FIXED' } });
    expect(within(panel).getByLabelText('Base fee')).toBeTruthy();
    expect(within(panel).queryByLabelText('Price per kilometre')).toBeNull();
    fireEvent.change(model, { target: { value: 'PER_KILOMETRE' } });
    expect(within(panel).queryByLabelText('Base fee')).toBeNull();
    expect(within(panel).getByLabelText('Price per kilometre')).toBeTruthy();
    fireEvent.change(model, { target: { value: 'BASE_PLUS_PER_KILOMETRE' } });
    expect(within(panel).getByLabelText('Base fee')).toBeTruthy();
    expect(within(panel).getByLabelText('Price per kilometre')).toBeTruthy();
    fireEvent.change(model, { target: { value: 'DISTANCE_TIERS' } });
    expect(within(panel).queryByLabelText('Base fee')).toBeNull();
    expect(within(panel).queryByLabelText('Price per kilometre')).toBeNull();
    expect(within(panel).queryByLabelText('Included distance (km)')).toBeNull();
    expect(panel.textContent).toContain('own slice');
    expect(within(panel).getByRole('button', { name: 'Add tier' })).toBeTruthy();
    fireEvent.change(model, { target: { value: 'INCLUDED_DISTANCE' } });
    expect(within(panel).getByLabelText('Base price (USD)')).toBeTruthy();
    expect(within(panel).getByLabelText('Included distance (km)')).toBeTruthy();
    expect(within(panel).getByLabelText('Additional price per kilometre (USD)')).toBeTruthy();
    expect(within(panel).queryByLabelText('Base fee')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Add tier' })).toBeNull();
  });

  it('publishes included distance in metres and reloads a saved version', async () => {
    world.express = classTariff('EXPRESS', 8, {
      pricingModel: 'INCLUDED_DISTANCE',
      baseFee: '5.00',
      pricePerKilometre: '0.80',
      includedMetres: 5500,
      minimumTripMetres: 100,
      maximumTripMetres: 100000,
    });
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    expect((within(panel).getByLabelText('Base price (USD)') as HTMLInputElement).value).toBe('5.00');
    expect((within(panel).getByLabelText('Included distance (km)') as HTMLInputElement).value).toBe('5.5');
    expect((within(panel).getByLabelText('Additional price per kilometre (USD)') as HTMLInputElement).value).toBe('0.80');
    fireEvent.change(within(panel).getByLabelText('Base price (USD)'), { target: { value: '5' } });
    fireEvent.change(within(panel).getByLabelText('Additional price per kilometre (USD)'), { target: { value: '0.8' } });
    fireEvent.change(within(panel).getByLabelText('Included distance (km)'), { target: { value: '5' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review pricing' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Included distance', { selector: 'dt' }).nextElementSibling?.textContent).toBe('5000 metres');
    expect(dialog.getByText('USD 5.00')).toBeTruthy();
    expect(dialog.getByText('USD 0.80 per kilometre')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publish pricing' }));
    await waitFor(() => expect(world.posts).toHaveLength(1));
    expect(world.posts[0]).toEqual({
      path: '/admin/delivery-pricing/classes/EXPRESS',
      body: {
        pricingModel: 'INCLUDED_DISTANCE',
        currency: 'USD',
        baseFee: '5.00',
        pricePerKilometre: '0.80',
        includedMetres: 5000,
        minimumTripMetres: 100,
        maximumTripMetres: 100000,
        windows: [],
      },
    });
  });

  it('edits distance tiers without repairing an invalid order', async () => {
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Flexible' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Flexible' });
    fireEvent.change(within(panel).getByLabelText('Pricing model'), { target: { value: 'DISTANCE_TIERS' } });
    fireEvent.change(within(panel).getByLabelText('Minimum trip metres'), { target: { value: '0' } });
    fireEvent.change(within(panel).getByLabelText('Maximum trip metres'), { target: { value: '5000' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add tier' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Add tier' }));
    const first = within(panel).getByRole('region', { name: 'Tier 1' });
    const second = within(panel).getByRole('region', { name: 'Tier 2' });
    fireEvent.change(within(first).getByLabelText('Upper boundary in metres'), { target: { value: '1000' } });
    fireEvent.change(within(first).getByLabelText('Rate per kilometre'), { target: { value: '1.00' } });
    fireEvent.change(within(second).getByLabelText('Upper boundary in metres'), { target: { value: '5000' } });
    fireEvent.change(within(second).getByLabelText('Rate per kilometre'), { target: { value: '2.00' } });
    fireEvent.click(within(second).getByRole('button', { name: 'Move tier earlier' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Review pricing' }));
    expect(panel.textContent).toContain('Tier boundaries must increase');
    expect((within(panel).getByRole('region', { name: 'Tier 1' }).querySelector('input') as HTMLInputElement).value).toBe('5000');
    expect((within(panel).getByRole('region', { name: 'Tier 2' }).querySelector('input') as HTMLInputElement).value).toBe('1000');
    fireEvent.click(within(panel).getByRole('region', { name: 'Tier 2' }).querySelector('button') as HTMLButtonElement);
    world.flexible = classTariff('FLEXIBLE', 2);
    fireEvent.click(within(panel).getByRole('button', { name: 'Review pricing' }));
    expect(screen.getByRole('dialog').textContent).toContain('USD 1.00');
    expect(screen.getByRole('dialog').textContent).toContain('USD 2.00');
    fireEvent.click(screen.getByRole('button', { name: 'Publish pricing' }));
    await waitFor(() => expect(world.posts).toHaveLength(1));
    expect(world.posts[0]).toEqual({
      path: '/admin/delivery-pricing/classes/FLEXIBLE',
      body: {
        pricingModel: 'DISTANCE_TIERS',
        currency: 'USD',
        minimumTripMetres: 0,
        maximumTripMetres: 5000,
        tiers: [
          { position: 1, upToMetres: 1000, amount: '1.00' },
          { position: 2, upToMetres: 5000, amount: '2.00' },
        ],
        windows: [],
      },
    });
    expect(world.puts).toEqual([]);
  });

  it('warns about overlapping windows and explains midnight windows', async () => {
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    selectFixed(panel);
    fireEvent.click(within(panel).getByRole('button', { name: 'Add window' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Add window' }));
    fillWindow(within(panel).getByRole('region', { name: 'Window 1' }), '08:00', '10:00');
    fillWindow(within(panel).getByRole('region', { name: 'Window 2' }), '09:00', '11:00');
    expect(panel.textContent).toContain('Night takes priority over Peak');
    expect(panel.textContent).toContain('stay as entered');
    expect((within(panel).getByRole('region', { name: 'Window 1' }).querySelector('input[placeholder="HH:MM"]') as HTMLInputElement).value).toBe('08:00');
    expect((within(panel).getByRole('region', { name: 'Window 2' }).querySelector('input[placeholder="HH:MM"]') as HTMLInputElement).value).toBe('09:00');
    fillWindow(within(panel).getByRole('region', { name: 'Window 2' }), '22:00', '02:00');
    expect(panel.textContent).toContain('This window crosses midnight');
  });

  it('publishes the confirmed Express request and refreshes the tariff', async () => {
    world.express = classTariff('EXPRESS', 3);
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    expect(within(panel).getByText('Currency: USD')).toBeTruthy();
    expect(within(panel).queryByText(/\bversion\b/i)).toBeNull();
    selectFixed(panel);
    fireEvent.change(within(panel).getByLabelText('Base fee'), { target: { value: '3.50' } });
    fireEvent.change(within(panel).getByLabelText('Minimum trip metres'), { target: { value: '0' } });
    fireEvent.change(within(panel).getByLabelText('Maximum trip metres'), { target: { value: '10000' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add window' }));
    const window = within(panel).getByRole('region', { name: 'Window 1' });
    fireEvent.change(within(window).getByLabelText('Window'), { target: { value: 'NIGHT' } });
    fireEvent.click(within(window).getByRole('checkbox', { name: 'Monday' }));
    fillWindow(window, '22:00', '02:00', '-5');
    fireEvent.click(within(panel).getByRole('button', { name: 'Review pricing' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Pricing model', { selector: 'dt' }).nextElementSibling?.textContent).toBe('Fixed');
    expect(within(dialog).getByText('Base fee', { selector: 'dt' }).nextElementSibling?.textContent).toBe('USD 3.50');
    expect(dialog.textContent).toContain('crosses midnight');
    expect(dialog.textContent).toContain('-5%');
    expect(dialog.textContent).toContain('New quotes use this pricing as soon as you publish.');
    expect(dialog.textContent).toContain('Prices for existing deliveries stay the same.');
    world.express = classTariff('EXPRESS', 3);
    fireEvent.click(screen.getByRole('button', { name: 'Publish pricing' }));
    await waitFor(() => expect(world.posts).toHaveLength(1));
    expect(world.posts[0]).toEqual({
      path: '/admin/delivery-pricing/classes/EXPRESS',
      body: {
        pricingModel: 'FIXED',
        currency: 'USD',
        baseFee: '3.50',
        minimumTripMetres: 0,
        maximumTripMetres: 10000,
        windows: [{
          kind: 'NIGHT',
          enabled: true,
          daysOfWeek: [1],
          startsAt: '22:00',
          endsAt: '02:00',
          adjustmentBasisPoints: -500,
        }],
      },
    });
    expect(await screen.findByText('Express pricing published.')).toBeTruthy();
    expect(world.puts).toEqual([]);
  });

  it('keeps the entered tariff when publication fails', async () => {
    world.failPublish = 'Suggested price is negative';
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    selectFixed(panel);
    fireEvent.change(within(panel).getByLabelText('Base fee'), { target: { value: '4.25' } });
    fireEvent.change(within(panel).getByLabelText('Minimum trip metres'), { target: { value: '0' } });
    fireEvent.change(within(panel).getByLabelText('Maximum trip metres'), { target: { value: '1000' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review pricing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish pricing' }));
    expect(await screen.findByText('Suggested price is negative')).toBeTruthy();
    expect((within(panel).getByLabelText('Base fee') as HTMLInputElement).value).toBe('4.25');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((within(panel).getByLabelText('Base fee') as HTMLInputElement).value).toBe('4.25');
  });

  it('sends one publish request when confirm is clicked twice', async () => {
    let release = () => {};
    world.publishGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.express = classTariff('EXPRESS', 2);
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    selectFixed(panel);
    fireEvent.change(within(panel).getByLabelText('Minimum trip metres'), { target: { value: '0' } });
    fireEvent.change(within(panel).getByLabelText('Maximum trip metres'), { target: { value: '1000' } });
    fireEvent.change(within(panel).getByLabelText('Base fee'), { target: { value: '1.00' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review pricing' }));
    const publish = within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish pricing' });
    fireEvent.click(publish);
    fireEvent.click(publish);
    await waitFor(() => expect(world.posts).toHaveLength(1));
    release();
    await waitFor(() => expect(screen.getByText('Express pricing published.')).toBeTruthy());
    expect(world.posts).toHaveLength(1);
  });

  it('toggles a published window through the next version and uses the new id', async () => {
    world.express = classTariff('EXPRESS', 1, {
      windows: [windowRow('window-1', true)],
    });
    await renderReady('pricing');
    fireEvent.click(screen.getByRole('tab', { name: 'Express' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Express' });
    expect(panel.querySelector('[data-window-id="window-1"]')).toBeTruthy();
    fireEvent.change(within(panel).getByLabelText('Base fee'), { target: { value: '9.00' } });
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Enabled' }));
    const confirmation = screen.getByRole('dialog');
    expect(confirmation.textContent).toContain('This change applies to new quotes immediately.');
    expect(confirmation.textContent).toContain('Prices for existing deliveries stay the same.');
    expect(confirmation.textContent).toContain('Confirming discards other unsaved edits on this form.');
    expect(confirmation.textContent).not.toMatch(/version|identifier/i);
    world.express = classTariff('EXPRESS', 2, { windows: [windowRow('window-2', false)] });
    fireEvent.click(screen.getByRole('button', { name: 'Disable window' }));
    await waitFor(() => expect(panel.querySelector('[data-window-id="window-2"]')).toBeTruthy());
    expect(world.posts[0]).toEqual({
      path: '/admin/delivery-pricing/classes/EXPRESS/windows/window-1',
      body: { enabled: false },
    });
    expect(panel.querySelector('[data-window-id="window-1"]')).toBeNull();
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Enabled' }));
    world.express = classTariff('EXPRESS', 3, { windows: [windowRow('window-3', true)] });
    fireEvent.click(screen.getByRole('button', { name: 'Enable window' }));
    await waitFor(() => expect(world.posts[1]?.path).toBe('/admin/delivery-pricing/classes/EXPRESS/windows/window-2'));
    expect(world.posts[1]?.body).toEqual({ enabled: true });
  });

  it('shows authorization and API errors with retry', async () => {
    world.expressError = new ApiError('Admin access is required', 403);
    await renderReady('pricing');
    expect(screen.getByText('Admin access is required')).toBeTruthy();
    world.expressError = null;
    fireEvent.click(within(screen.getByRole('tabpanel', { name: 'Express' })).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Express pricing has not been published/)).toBeTruthy();
  });

  it('shows an unpublished V2 percentage separately from a published 0%', async () => {
    await renderReady('commission');
    const section = v2Section();
    expect(section.textContent).toContain('No commission percentage has been published.');
    expect(within(section).queryByText(/Version/)).toBeNull();
    world.v2Rate = {
      configured: true,
      basisPoints: 0,
      percentage: '0',
      rateVersion: 3,
      createdById: 'admin-1',
      createdAt: '2026-10-24T07:00:00.000Z',
    };
    cleanup();
    await renderReady('commission');
    const published = v2Section();
    expect(within(published).getByText('Current percentage', { selector: 'dt' }).nextElementSibling?.textContent).toBe('0%');
    expect(within(published).queryByText('Version', { selector: 'dt' })).toBeNull();
    expect(published.textContent).not.toContain('No commission percentage has been published.');
    expect((within(published).getByLabelText('Percentage') as HTMLInputElement).value).toBe('0');
  });

  it('asks for confirmation before publishing 100% and rejects an invalid percentage', async () => {
    await renderReady('commission');
    const section = v2Section();
    fireEvent.change(within(section).getByLabelText('Percentage'), { target: { value: '101' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Review commission' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(world.v2Posts).toEqual([]);
    expect(screen.getByText('Enter a commission percentage from 0 to 100, with at most two decimal places.')).toBeTruthy();
    fireEvent.change(within(section).getByLabelText('Percentage'), { target: { value: '100' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Review commission' }));
    expect(within(screen.getByRole('dialog')).getByText('100%')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('Applies to Express and Flexible deliveries.');
    expect(world.v2Posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Publish rate' }));
    await waitFor(() => expect(world.v2Posts).toEqual([{ percentage: '100' }]));
    expect(screen.getByRole('heading', { name: 'Commission percentage' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Commission policy' })).toBeNull();
  });

  it('shows commission history rates, administrators and timestamps without versions', async () => {
    world.v2Audits = {
      data: [{
        id: 'audit-1',
        actorId: 'admin-9',
        actorName: 'Ada Admin',
        previousVersion: null,
        nextVersion: 1,
        previousBasisPoints: null,
        nextBasisPoints: 1000,
        previousPercentage: null,
        nextPercentage: '10',
        createdAt: '2026-10-24T07:00:00.000Z',
      }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    };
    await renderReady('commission');
    const history = screen.getByRole('heading', { name: 'Commission history' }).closest('section') as HTMLElement;
    expect(within(history).getByRole('columnheader', { name: 'Previous rate' })).toBeTruthy();
    expect(within(history).getByRole('columnheader', { name: 'New rate' })).toBeTruthy();
    expect(history.textContent).not.toContain('admin-9');
    expect(within(history).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      when('2026-10-24T07:00:00.000Z'), 'Ada Admin', 'None', '10%',
    ]);
  });

  it('asks before publishing a new internal exchange rate', async () => {
    await renderReady('exchange');
    const section = screen.getByRole('heading', { name: 'Exchange rate' }).closest('section') as HTMLElement;
    expect(section.textContent).toContain('1 USD = 33.0000 ZiG');
    expect(within(section).queryByText(/\bversion\b/i)).toBeNull();
    fireEvent.change(within(section).getByLabelText('ZiG per 1 USD'), { target: { value: '34.5' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Review exchange rate' }));
    expect(screen.getByRole('dialog').textContent).toContain('1 USD = 34.5 ZiG');
    fireEvent.click(screen.getByRole('button', { name: 'Publish rate' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('/admin/exchange-rate', expect.objectContaining({ method: 'POST', body: { zigPerUsd: '34.5' } })));
  });
});

describe('admin dispatch settings', () => {
  it('previews the same schedule for 1, 2, 4, 5, 10 and 30 km', async () => {
    world.dispatchAudits = {
      data: [{
        id: 'audit-seed',
        configVersion: 1,
        actorType: 'SYSTEM',
        actorId: null,
        actorName: null,
        previousMaximumRadiusKilometres: null,
        newMaximumRadiusKilometres: 10,
        createdAt: '2026-12-07T08:00:00.000Z',
      }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    };
    await renderReady('dispatch');
    const form = screen.getByRole('heading', { name: 'Rider dispatch' }).closest('section') as HTMLElement;
    expect(within(form).queryByText('Version')).toBeNull();
    expect(form.textContent).toContain('Maximum distance from the pickup location within which riders can receive requests.');
    expect(form.textContent).toContain('Changes apply to new searches and customer retries.');
    const history = screen.getByRole('heading', { name: 'Dispatch history' }).closest('section') as HTMLElement;
    expect(within(history).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Previous radius', 'New radius', 'Changed by', 'Date and time',
    ]);
    expect(within(history).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'None', '10 km', 'System', when('2026-12-07T08:00:00.000Z'),
    ]);

    for (const kilometres of [1, 2, 4, 5, 10, 30]) {
      fireEvent.change(within(form).getByLabelText('Maximum pickup radius (km)'), { target: { value: String(kilometres) } });
      const preview = dispatchPreviewKilometres(kilometres);
      expect(within(form).getByText('Immediately').nextElementSibling?.textContent).toBe(formatDispatchKilometres(preview.immediately));
      expect(within(form).getByText('After 20 seconds').nextElementSibling?.textContent).toBe(formatDispatchKilometres(preview.after20Seconds));
      expect(within(form).getByText('After 40 seconds').nextElementSibling?.textContent).toBe(formatDispatchKilometres(preview.after40Seconds));
    }
    expect(dispatchPreviewKilometres(1)).toEqual({ immediately: 1, after20Seconds: 1, after40Seconds: 1 });
    expect(dispatchPreviewKilometres(2)).toEqual({ immediately: 2, after20Seconds: 2, after40Seconds: 2 });
    expect(dispatchPreviewKilometres(4)).toEqual({ immediately: 2, after20Seconds: 4, after40Seconds: 4 });
    expect(dispatchPreviewKilometres(5)).toEqual({ immediately: 2, after20Seconds: 5, after40Seconds: 5 });
    expect(dispatchPreviewKilometres(10)).toEqual({ immediately: 2, after20Seconds: 5, after40Seconds: 10 });
    expect(dispatchPreviewKilometres(30)).toEqual({ immediately: 2, after20Seconds: 5, after40Seconds: 30 });
  });

  it('reviews the current and proposed maximum before publishing', async () => {
    await renderReady('dispatch');
    const form = screen.getByRole('heading', { name: 'Rider dispatch' }).closest('section') as HTMLElement;
    fireEvent.change(within(form).getByLabelText('Maximum pickup radius (km)'), { target: { value: '4' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Review dispatch settings' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Current maximum');
    expect(dialog.textContent).toContain('10 km');
    expect(dialog.textContent).toContain('Proposed maximum');
    expect(dialog.textContent).toContain('4 km');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish settings' }));
    await waitFor(() => expect(world.dispatchPuts).toEqual([{ maximumRadiusKilometres: 4, expectedConfigVersion: 1 }]));
    await waitFor(() => expect((within(form).getByLabelText('Maximum pickup radius (km)') as HTMLInputElement).value).toBe('4'));
    fireEvent.change(within(form).getByLabelText('Maximum pickup radius (km)'), { target: { value: '6' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Review dispatch settings' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish settings' }));
    await waitFor(() => expect(world.dispatchPuts[1]).toEqual({ maximumRadiusKilometres: 6, expectedConfigVersion: 2 }));
  });

  it('keeps invalid radii unpublished', async () => {
    await renderReady('dispatch');
    const form = screen.getByRole('heading', { name: 'Rider dispatch' }).closest('section') as HTMLElement;
    for (const value of ['', '1.5', '0', '31', '10km']) {
      fireEvent.change(within(form).getByLabelText('Maximum pickup radius (km)'), { target: { value } });
      fireEvent.click(within(form).getByRole('button', { name: 'Review dispatch settings' }));
      expect(screen.getByText('Enter a maximum pickup radius from 1 to 30 kilometres')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(world.dispatchPuts).toEqual([]);
  });

  it('shows loading, save and history failures without publishing twice', async () => {
    let release = () => {};
    world.dispatchGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await renderReady('dispatch');
    const form = screen.getByRole('heading', { name: 'Rider dispatch' }).closest('section') as HTMLElement;
    fireEvent.change(within(form).getByLabelText('Maximum pickup radius (km)'), { target: { value: '6' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Review dispatch settings' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish settings' }));
    const working = await screen.findByRole('button', { name: 'Working…' });
    fireEvent.click(working);
    expect(world.dispatchPuts).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    world.dispatchPutError = new ApiError('Dispatch settings changed. Review the current radius and try again.', 409);
    fireEvent.change(within(form).getByLabelText('Maximum pickup radius (km)'), { target: { value: '8' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Review dispatch settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish settings' }));
    expect(await screen.findByText('Dispatch settings changed. Review the current radius and try again.')).toBeTruthy();

    cleanup();
    world.dispatchError = new ApiError('Dispatch radius is not configured', 404);
    world.dispatchPutError = null;
    renderSettings('dispatch');
    expect(await screen.findByText('Dispatch radius is not configured')).toBeTruthy();

    cleanup();
    world.dispatchError = null;
    world.dispatchAuditError = new ApiError('Dispatch history could not be loaded', 500);
    renderSettings('dispatch');
    expect(await screen.findByText('Dispatch history could not be loaded')).toBeTruthy();
    expect(screen.getByLabelText('Maximum pickup radius (km)')).toBeTruthy();
  });

  it('keeps the other settings tabs usable', async () => {
    await renderReady('dispatch');
    fireEvent.click(screen.getByRole('tab', { name: 'Wallet' }));
    expect(await screen.findByRole('heading', { name: 'Wallet settings' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Pricing' }));
    expect(await screen.findByRole('heading', { name: 'Delivery pricing' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Commission' }));
    expect(await screen.findByLabelText('Percentage')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Exchange rate' }));
    expect(await screen.findByLabelText('ZiG per 1 USD')).toBeTruthy();
  });
});

function v2Section() {
  return screen.getByRole('heading', { name: 'Commission percentage' }).closest('section') as HTMLElement;
}

describe('Developer Tools access', () => {
  it('keeps the tab hidden when the backend denies access', async () => {
    renderDeveloperTools();
    await screen.findByText('Developer Tools access is unavailable.');
    expect(screen.queryByRole('tab', { name: 'Developer Tools' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Open Customer PWA/ })).toBeNull();
  });

  it.each([
    ['development', 'production', 'Open Production Admin'],
    ['production', 'development', 'Open Development Admin'],
  ] as const)('shows the %s backend and links to the other admin site', async (environment, other, label) => {
    world.developerTools = {
      environment,
      backendUrl: `https://backend.${environment}.example.test`,
      customerPwaUrl: `https://customer.${environment}.example.test`,
      otherAdminUrl: `https://admin.${other}.example.test/settings`,
    };
    renderDeveloperTools();
    await screen.findByRole('heading', { name: 'Developer Tools', level: 1 });
    expect(screen.getByText(world.developerTools.backendUrl)).toBeTruthy();
    const switchLink = screen.getByRole('link', { name: label });
    expect(switchLink.getAttribute('href')).toBe(world.developerTools.otherAdminUrl);
    expect(switchLink.getAttribute('referrerpolicy')).toBe('no-referrer');
    const customer = screen.getByRole('link', { name: /Open Customer PWA/ });
    expect(customer.getAttribute('href')).toBe(world.developerTools.customerPwaUrl);
    expect(customer.getAttribute('target')).toBe('_blank');
    expect(customer.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

function DeveloperToolsTestShell() {
  const access = useDeveloperToolsAccess();
  return <Outlet context={access} />;
}

function renderDeveloperTools() {
  render(<MemoryRouter initialEntries={['/developer-tools']}><Routes><Route element={<DeveloperToolsTestShell />}><Route path="developer-tools" element={<DeveloperToolsPage />} /></Route></Routes></MemoryRouter>);
}

function renderSettings(tab: 'wallet' | 'pricing' | 'dispatch' | 'commission' | 'exchange' = 'wallet') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  if (tab !== 'wallet') {
    fireEvent.click(screen.getByRole('tab', { name: tab === 'pricing' ? 'Pricing' : tab === 'dispatch' ? 'Dispatch' : tab === 'commission' ? 'Commission' : 'Exchange rate' }));
  }
}

async function renderReady(tab: 'wallet' | 'pricing' | 'dispatch' | 'commission' | 'exchange' = 'wallet') {
  renderSettings(tab);
  await screen.findByRole('heading', { name: 'Settings' });
  const tabName = tab === 'wallet' ? 'Wallet' : tab === 'pricing' ? 'Pricing' : tab === 'dispatch' ? 'Dispatch' : tab === 'commission' ? 'Commission' : 'Exchange rate';
  if (tab !== 'wallet') {
    fireEvent.click(screen.getByRole('tab', { name: tabName }));
  }
  if (tab === 'wallet') {
    await screen.findByRole('heading', { name: 'Wallet settings' });
  }
  if (tab === 'pricing') {
    await screen.findByRole('tab', { name: 'Express' });
    await screen.findByRole('heading', { name: 'Delivery pricing' });
  }
  if (tab === 'dispatch') {
    await screen.findByRole('heading', { name: 'Rider dispatch' });
    await screen.findByLabelText('Maximum pickup radius (km)');
  }
  if (tab === 'commission') {
    await screen.findByLabelText('Percentage');
  }
  if (tab === 'exchange') {
    await screen.findByLabelText('ZiG per 1 USD');
  }
}

function selectFixed(panel: HTMLElement) {
  fireEvent.change(within(panel).getByLabelText('Pricing model'), { target: { value: 'FIXED' } });
}

function fillWindow(region: HTMLElement, startsAt: string, endsAt: string, percent = '0') {
  const times = within(region).getAllByPlaceholderText('HH:MM');
  fireEvent.change(times[0] as HTMLInputElement, { target: { value: startsAt } });
  fireEvent.change(times[1] as HTMLInputElement, { target: { value: endsAt } });
  fireEvent.change(within(region).getByLabelText('Price adjustment (%)'), { target: { value: percent } });
  const monday = within(region).getByRole('checkbox', { name: 'Monday' }) as HTMLInputElement;
  if (!monday.checked) {
    fireEvent.click(monday);
  }
}

function classTariff(serviceClass: 'EXPRESS' | 'FLEXIBLE', pricingVersion: number, patch: Partial<ClassTariff> = {}): ClassTariff {
  return {
    serviceClass,
    pricingVersion,
    pricingModel: 'FIXED',
    currency: 'USD',
    baseFee: '1.00',
    pricePerKilometre: '0.00',
    includedMetres: null,
    minimumTripMetres: 0,
    maximumTripMetres: 10000,
    isActive: true,
    tiers: [],
    windows: [],
    ...patch,
  };
}

function windowRow(id: string, enabled: boolean): ClassTariff['windows'][number] {
  return {
    id,
    kind: 'NIGHT',
    enabled,
    daysOfWeek: [1],
    startsAt: '22:00',
    endsAt: '02:00',
    adjustmentBasisPoints: 0,
    createdAt: '2026-01-05T10:00:00.000Z',
  };
}
