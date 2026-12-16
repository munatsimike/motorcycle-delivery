import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '../lib/client';
import type { DeliveryDetail } from '../lib/types';
import { DeliveryPage } from './DeliveryPage';

const request = vi.hoisted(() => vi.fn());

vi.mock('../lib/client', async () => {
  const actual = await vi.importActual<typeof import('../lib/client')>('../lib/client');
  return { ...actual, adminApi: { ...actual.adminApi, request } };
});

afterEach(() => {
  cleanup();
  request.mockReset();
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/deliveries/delivery-1']}>
        <Routes>
          <Route path="/deliveries/:deliveryId" element={<DeliveryPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function detail(patch: Partial<DeliveryDetail> = {}): DeliveryDetail {
  return {
    deliveryId: 'delivery-1',
    deliveryType: 'PARCEL',
    status: 'ASSIGNED',
    pickupAddress: 'Avondale',
    dropoffAddress: 'CBD',
    price: '5.00',
    currency: 'USD',
    paymentMethod: 'CASH',
    activeAssignment: { id: 'assignment-1', riderProfileId: 'rider-1', motorcycleId: 'bike-1', status: 'ACCEPTED' },
    createdAt: '2026-10-24T09:00:00.000Z',
    updatedAt: '2026-10-24T10:00:00.000Z',
    parcelSize: 'SMALL',
    suggestedPrice: '5.00',
    distanceMeters: 1200,
    pricingVersion: 4,
    payer: 'SENDER',
    serviceClass: null,
    deliverBy: null,
    assignments: [{
      id: 'assignment-1',
      riderProfileId: 'rider-1',
      riderName: 'Tariro Moyo',
      motorcycleId: 'bike-1',
      status: 'ACCEPTED',
      offerExpiresAt: '2026-10-24T10:10:00.000Z',
      respondedAt: '2026-10-24T10:00:00.000Z',
      releaseReason: null,
      releasedAt: null,
      createdAt: '2026-10-24T09:50:00.000Z',
    }],
    statusTimeline: [{
      id: 'event-1',
      previousStatus: null,
      newStatus: 'CREATED',
      actorType: 'CUSTOMER',
      occurredAt: '2026-10-24T09:00:00.000Z',
    }],
    bids: [],
    acceptances: [],
    unmatchedReservations: [],
    ...patch,
  };
}

describe('DeliveryPage', () => {
  it('shows a hint in sentence case and hides a blank hint', async () => {
    request.mockResolvedValue(detail({
      pickupLandmark: 'NEXT TO THE PARK',
      dropoffLandmark: '   ',
    }));
    renderPage();
    expect(await screen.findByText('Next to the park')).toBeTruthy();
    expect(screen.getByText('Pickup hint')).toBeTruthy();
    expect(screen.queryByText('Drop-off hint')).toBeNull();
    expect(screen.getByText('Avondale')).toBeTruthy();
    expect(screen.getByText('CBD')).toBeTruthy();
  });

  it('shows estimated pricing and confirmed areas without exposing the tariff version', async () => {
    request.mockResolvedValue(detail({
      pickupAddress: 'Blue gate next to the shop',
      dropoffAddress: 'Door next to the canal',
      distanceMeters: null,
      suggestedPrice: null,
      pricingVersion: null,
      estimate: { distanceMeters: 2520, suggestedPrice: '4.00', pricingVersion: 12 },
      pickupAreaLabel: 'Mufakose',
      dropoffAreaLabel: 'Central Harare',
    }));
    renderPage();
    const estimate = await screen.findByRole('region', { name: 'Suburb estimate' });
    expect(within(estimate).getByText('Estimated distance')).toBeTruthy();
    expect(within(estimate).getByText('2520 m')).toBeTruthy();
    expect(within(estimate).getByText('Estimated price')).toBeTruthy();
    expect(within(estimate).getByText('US$ 4.00')).toBeTruthy();
    expect(within(estimate).queryByText(/version/i)).toBeNull();
    expect(within(estimate).queryByText('12')).toBeNull();
    expect(screen.getByText('Mufakose')).toBeTruthy();
    expect(screen.getByText('Central Harare')).toBeTruthy();
    expect(screen.getByText('Blue gate next to the shop')).toBeTruthy();
    expect(screen.getByText('Door next to the canal')).toBeTruthy();
  });

  it('shows a loading state', () => {
    request.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByRole('status').textContent).toBe('Loading the delivery');
  });

  it('shows an error state', async () => {
    request.mockRejectedValue(new ApiError('Delivery detail is unavailable', 500));
    renderPage();
    expect(await screen.findByText('Delivery detail is unavailable')).toBeTruthy();
  });

  it.each(['uuid v 7', 'uuid'])('shows a friendly message for an invalid record ID (%s)', async (rule) => {
    const raw = `Validation failed (${rule} is expected)`;
    const error = new ApiError(raw, 400);
    request.mockRejectedValue(error);
    renderPage();
    expect(await screen.findByText('Invalid record ID.')).toBeTruthy();
    expect(screen.queryByText(raw)).toBeNull();
    expect(error.message).toBe(raw);
  });

  it('organises a legacy delivery into the relevant tabs without extra requests', async () => {
    request.mockResolvedValue(detail());
    renderPage();
    expect(await screen.findByText('Avondale')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Bids' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Commission' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'All deliveries' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Marketplace booking' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Status timeline' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Assignments' })).toBeNull();
    expect(screen.getAllByRole('tab').map((item) => item.textContent)).toEqual(['Overview', 'Timeline']);
    expect(within(screen.getByRole('tabpanel', { name: 'Overview' })).getByText('Tariro Moyo')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(within(screen.getByRole('tabpanel', { name: 'Timeline' })).getByText(/Created/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shows recorded timeline events in a table with separate dates, times, statuses and actors', async () => {
    const trip = detail({ status: 'DELIVERED', statusTimeline: [
      { id: 'event-1', previousStatus: null, newStatus: 'CREATED', actorType: 'CUSTOMER', occurredAt: '2026-10-24T09:00:00.000Z' },
      { id: 'event-2', previousStatus: 'CREATED', newStatus: 'RIDER_ASSIGNED', actorType: 'CUSTOMER', occurredAt: '2026-10-24T09:15:00.000Z' },
      { id: 'event-3', previousStatus: 'RIDER_ASSIGNED', newStatus: 'COLLECTED', actorType: 'RIDER', occurredAt: '2026-10-24T09:30:00.000Z' },
      { id: 'event-4', previousStatus: 'COLLECTED', newStatus: 'DELIVERED', actorType: 'RIDER', occurredAt: '2026-10-24T10:00:00.000Z' },
    ] });
    request.mockResolvedValue(trip);
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'Timeline' }));
    const panel = screen.getByRole('tabpanel', { name: 'Timeline' });
    const table = within(panel).getByRole('table', { name: 'Delivery status history' });
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent))
      .toEqual(['Date', 'Time', 'Previous status', 'Status', 'Actor']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
    const transitions = [
      ['—', 'Created', 'Customer'],
      ['Created', 'Rider assigned', 'Customer'],
      ['Rider assigned', 'Collected', 'Rider'],
      ['Collected', 'Delivered', 'Rider'],
    ];
    rows.forEach((row, index) => {
      const occurredAt = new Date(trip.statusTimeline[index].occurredAt);
      expect(within(row).getAllByRole('cell').map((cell) => cell.textContent))
        .toEqual([dateFormat.format(occurredAt), timeFormat.format(occurredAt), ...transitions[index]]);
      expect(within(row).getAllByRole('cell')[3].querySelector('.pill')).toBeTruthy();
    });
    expect(within(panel).queryByRole('list')).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shows Cash beside Price and the assigned rider and motorcycle in Overview', async () => {
    const trip = detail();
    trip.assignments[0].motorcycle = { registrationNumber: 'ABC 123', make: 'Yamaha', model: '125', colour: 'Blue' };
    request.mockResolvedValue(trip);
    renderPage();
    await screen.findByText('Avondale');
    const overview = screen.getByRole('tabpanel', { name: 'Overview' });
    expect(within(overview).queryByRole('heading', { name: 'Parcel and payment' })).toBeNull();
    expect(within(overview).getByText('Cash').classList.contains('good')).toBe(true);
    expect(within(overview).getByText('Cash').closest('.delivery-price-row')?.textContent).toContain('US$ 5.00');
    expect(within(overview).getByText('Tariro Moyo')).toBeTruthy();
    expect(within(overview).getByText('Yamaha 125 · ABC 123 · Blue')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shows the completed assignment rather than another rider on delivered records', async () => {
    const trip = detail({ status: 'DELIVERED', paymentMethod: 'ECOCASH', activeAssignment: null });
    const completed = { ...trip.assignments[0], status: 'COMPLETED', motorcycle: { registrationNumber: 'XYZ 999', make: 'Honda', model: '125', colour: 'Black' } };
    trip.assignments = [{ ...completed, id: 'later-offer', status: 'CANCELLED', riderName: 'Other rider', motorcycle: null }, completed];
    request.mockResolvedValue(trip);
    renderPage();
    await screen.findByText('Avondale');
    const overview = screen.getByRole('tabpanel', { name: 'Overview' });
    expect(within(overview).getByText('EcoCash').classList.contains('info')).toBe(true);
    expect(within(overview).getByText('Tariro Moyo')).toBeTruthy();
    expect(within(overview).getByText('Honda 125 · XYZ 999 · Black')).toBeTruthy();
    expect(within(overview).queryByText('Other rider')).toBeNull();
  });

  it('shows the accepted rider when the delivery is active even if activeAssignment is empty', async () => {
    const trip = detail({ status: 'COLLECTED', activeAssignment: null });
    trip.assignments[0].motorcycle = { registrationNumber: 'ABC 123', make: 'Yamaha', model: '125', colour: 'Blue' };
    request.mockResolvedValue(trip);
    renderPage();
    const overview = await screen.findByRole('tabpanel', { name: 'Overview' });
    expect(within(overview).getByText('Tariro Moyo')).toBeTruthy();
    expect(within(overview).getByText('Yamaha 125 · ABC 123 · Blue')).toBeTruthy();
  });

  it('shows the stored rider and motorcycle after cancellation', async () => {
    const trip = detail({ status: 'CANCELLED', activeAssignment: null, paymentMethod: null });
    trip.assignments[0] = {
      ...trip.assignments[0],
      status: 'RELEASED',
      motorcycle: { registrationNumber: 'ABC 123', make: 'Honda', model: 'Ace', colour: 'Red' },
    };
    trip.acceptances = [{
      assignmentId: 'assignment-1',
      assignmentStatus: 'RELEASED',
      riderProfileId: 'rider-1',
      riderName: 'Tariro Moyo',
      acceptedBidId: 'bid-1',
      acceptedAt: '2026-10-24T10:00:00.000Z',
      bidAmount: '5.00',
      currency: 'USD',
      basisPoints: 1000,
      rateVersion: 3,
      commissionAmount: '0.50',
      reservation: null,
      commissionState: 'RELEASED',
    }];
    request.mockResolvedValue(trip);
    renderPage();
    const overview = await screen.findByRole('tabpanel', { name: 'Overview' });
    expect(within(overview).getByText('Tariro Moyo')).toBeTruthy();
    expect(within(overview).getByText('Honda Ace · ABC 123 · Red')).toBeTruthy();
  });

  it('does not present a cancelled historical assignment as a current rider', async () => {
    const trip = detail({ status: 'SEARCHING', activeAssignment: null, paymentMethod: null });
    trip.assignments[0].status = 'CANCELLED';
    request.mockResolvedValue(trip);
    renderPage();
    await screen.findByText('Avondale');
    const overview = screen.getByRole('tabpanel', { name: 'Overview' });
    expect(within(overview).queryByText('Cash')).toBeNull();
    expect(within(overview).queryByText('Tariro Moyo')).toBeNull();
    expect(within(overview).getByText('Motorcycle').nextElementSibling?.textContent).toBe('—');
    expect(within(overview).getByText('Rider name').nextElementSibling?.textContent).toBe('—');
  });

  it('supports keyboard navigation with the existing pill tabs', async () => {
    request.mockResolvedValue(detail({ serviceClass: 'FLEXIBLE' }));
    renderPage();
    const overview = await screen.findByRole('tab', { name: 'Overview' });
    expect(screen.getAllByRole('tab').map((item) => item.textContent)).toEqual(['Overview', 'Bids', 'Commission', 'Timeline']);
    overview.focus();
    fireEvent.keyDown(overview, { key: 'ArrowRight' });
    const bids = screen.getByRole('tab', { name: 'Bids' });
    expect(document.activeElement).toBe(bids);
    expect(bids.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Bids' })).toBeTruthy();
    fireEvent.keyDown(bids, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Timeline' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Timeline' }), { key: 'Home' });
    expect(document.activeElement).toBe(overview);
    expect(screen.getByRole('tabpanel', { name: 'Overview' })).toBeTruthy();
  });

  it('shows a Flexible booking, the accepted bid, and a reserved commission', async () => {
    request.mockResolvedValue(detail({
      status: 'RIDER_ASSIGNED',
      price: '9.50',
      suggestedPrice: '8.00',
      paymentMethod: null,
      payer: null,
      serviceClass: 'FLEXIBLE',
      deliverBy: '2026-10-24T16:30:00.000Z',
      bids: [
        {
          id: 'bid-2',
          riderProfileId: 'rider-2',
          riderName: 'Chipo Ncube',
          amount: '11.00',
          currency: 'USD',
          status: 'OPEN',
          closedAt: null,
          createdAt: '2026-10-24T11:02:00.000Z',
          accepted: false,
        },
        {
          id: 'bid-1',
          riderProfileId: 'rider-1',
          riderName: 'Tariro Moyo',
          amount: '9.50',
          currency: 'USD',
          status: 'ACCEPTED',
          closedAt: null,
          createdAt: '2026-10-24T11:00:00.000Z',
          accepted: true,
        },
      ],
      acceptances: [{
        assignmentId: 'assignment-1',
        assignmentStatus: 'ACCEPTED',
        riderProfileId: 'rider-1',
        riderName: 'Tariro Moyo',
        acceptedBidId: 'bid-1',
        acceptedAt: '2026-10-24T11:05:00.000Z',
        bidAmount: '9.50',
        currency: 'USD',
        basisPoints: 1000,
        rateVersion: 3,
        commissionAmount: '0.95',
        reservation: {
          id: 'reservation-1',
          assignmentId: 'assignment-1',
          amount: '0.95',
          currency: 'USD',
          status: 'OPEN',
          createdAt: '2026-10-24T11:05:00.000Z',
          releasedAt: null,
          capturedAt: null,
        },
        commissionState: 'RESERVED',
      }],
      statusTimeline: [
        {
          id: 'event-2',
          previousStatus: 'CREATED',
          newStatus: 'RIDER_ASSIGNED',
          actorType: 'CUSTOMER',
          occurredAt: '2026-10-24T11:05:00.000Z',
        },
      ],
    }));
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Parcel' })).toBeTruthy();
    expect(screen.getByText('Flexible')).toBeTruthy();
    const header = screen.getByRole('heading', { name: 'Parcel' }).closest('.page-head');
    expect(header?.textContent).toContain('Rider assigned');
    expect(screen.queryByRole('heading', { name: 'Marketplace booking' })).toBeNull();
    const overview = screen.getByRole('tabpanel', { name: 'Overview' });
    expect(overview.textContent).toContain('US$ 8.00');
    expect(overview.textContent).toContain('US$ 9.50');
    expect(within(overview).getByText('Deliver by', { selector: 'dt' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Bids' }));
    const amounts = screen.getAllByRole('cell').map((cell) => cell.textContent);
    expect(amounts).toContain('US$ 9.50');
    expect(amounts.indexOf('US$ 11.00')).toBeLessThan(amounts.indexOf('US$ 9.50'));
    const accepted = within(screen.getByRole('tabpanel', { name: 'Bids' })).getByText('Accepted');
    expect(accepted.className).toContain('pill');
    expect(accepted.className).toContain('accepted-bid');
    expect(screen.getByRole('tabpanel', { name: 'Bids' }).textContent).not.toContain('Accepted bid');
    fireEvent.click(screen.getByRole('tab', { name: 'Commission' }));
    const commission = screen.getByRole('tabpanel', { name: 'Commission' });
    expect(within(commission).getByText(/Reserved at acceptance/)).toBeTruthy();
    expect(commission.textContent).not.toContain('Tariro Moyo');
    expect(commission.textContent).not.toContain('rider-1');
    const facts = commission.querySelector('.detail-fields');
    expect(facts?.tagName).toBe('DL');
    expect(within(commission).getByText('Commission', { selector: 'dt' }).nextElementSibling?.textContent).toBe('US$ 0.95');
    expect(within(commission).getByText('Accepted bid', { selector: 'dt' }).nextElementSibling?.textContent).toBe('US$ 9.50');
    expect(within(commission).getByText('Commission rate', { selector: 'dt' }).nextElementSibling?.textContent).toBe('10.00%');
    expect(within(commission).getByText('Reservation', { selector: 'dt' }).nextElementSibling?.textContent).toBe('US$ 0.95');
    expect(within(commission).getByText('Commission status', { selector: 'dt' }).nextElementSibling?.textContent).toBe('Reserved at acceptance');
    expect(within(commission).getByText('Recorded at', { selector: 'dt' }).nextElementSibling?.textContent).toBeTruthy();
    expect(within(commission).getByText('Status', { selector: 'dt' }).nextElementSibling?.querySelector('.pill')?.textContent).toBe('Accepted');
    expect(screen.getAllByText('Rider assigned').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /accept/i })).toBeNull();
  });

  it('shows an empty bid list and does not invent a delivered event', async () => {
    request.mockResolvedValue(detail({
      status: 'DELIVERED',
      serviceClass: 'EXPRESS',
      price: null,
      suggestedPrice: '8.00',
      paymentMethod: null,
      payer: null,
      activeAssignment: null,
      assignments: [],
      bids: [],
      acceptances: [],
      statusTimeline: [],
    }));
    renderPage();
    expect(await screen.findByText('Express')).toBeTruthy();
    expect(screen.getByRole('tabpanel', { name: 'Overview' }).textContent).toContain('—');
    fireEvent.click(screen.getByRole('tab', { name: 'Bids' }));
    expect(within(screen.getByRole('tabpanel', { name: 'Bids' })).getByText('No bids have been submitted.')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Commission' }));
    expect(within(screen.getByRole('tabpanel', { name: 'Commission' })).getByText('No bid has been accepted.')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(within(screen.getByRole('tabpanel', { name: 'Timeline' })).getByText('No status events.')).toBeTruthy();
  });

  it('keeps a closed acceptance visible after the request reopens', async () => {
    request.mockResolvedValue(detail({
      status: 'CREATED',
      serviceClass: 'FLEXIBLE',
      price: null,
      suggestedPrice: '8.00',
      paymentMethod: null,
      payer: null,
      activeAssignment: null,
      bids: [{
        id: 'bid-1',
        riderProfileId: 'rider-1',
        riderName: 'Tariro Moyo',
        amount: '9.50',
        currency: 'USD',
        status: 'ACCEPTED',
        closedAt: '2026-10-24T11:20:00.000Z',
        createdAt: '2026-10-24T11:00:00.000Z',
        accepted: true,
      }],
      acceptances: [{
        assignmentId: 'assignment-1',
        assignmentStatus: 'CANCELLED',
        riderProfileId: 'rider-1',
        riderName: 'Tariro Moyo',
        acceptedBidId: 'bid-1',
        acceptedAt: '2026-10-24T11:05:00.000Z',
        bidAmount: '9.50',
        currency: 'USD',
        basisPoints: 0,
        rateVersion: 3,
        commissionAmount: '0.00',
        reservation: null,
        commissionState: 'NOT_RESERVED',
      }],
    }));
    renderPage();
    const commission = await screen.findByRole('tab', { name: 'Commission' });
    expect(screen.getByRole('tabpanel', { name: 'Overview' }).textContent).toContain('—');
    fireEvent.click(commission);
    const history = screen.getByRole('tabpanel', { name: 'Commission' });
    expect(within(history).getByText(/Accepted bid/)).toBeTruthy();
    expect(within(history).getByText('No commission was reserved')).toBeTruthy();
    expect(within(history).getByText(/0\.00%/)).toBeTruthy();
    expect(within(history).queryByText('Recorded at', { selector: 'dt' })).toBeNull();
    expect(within(history).queryByText('Reservation', { selector: 'dt' })).toBeNull();
  });
});
