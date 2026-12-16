import { DetailField, DetailFields } from '../DetailFields';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { adminApi } from '../lib/client';
import { assignedRider, commissionPercent, commissionStateLabel, commissionStateTime, motorcycleLabel } from '../lib/deliveryDetail';
import { formatStopHint } from '../lib/displayText';
import { label, when } from '../lib/labels';
import { deliveryMoney } from '../lib/money';
import type { AdminAcceptance, DeliveryDetail } from '../lib/types';
import { ErrorNote, Loading, Status, textOf } from '../ui';

export function DeliveryPage() {
  const { deliveryId = '' } = useParams();
  const delivery = useQuery({
    queryKey: ['delivery', deliveryId],
    queryFn: () => adminApi.request<DeliveryDetail>(`/admin/deliveries/${deliveryId}`),
  });
  if (delivery.isLoading) return <Loading label="Loading the delivery" />;
  if (delivery.error) return <ErrorNote>{textOf(delivery.error)}</ErrorNote>;
  if (!delivery.data) return <ErrorNote>Delivery not found.</ErrorNote>;
  return <DeliveryRecord key={deliveryId} trip={delivery.data} />;
}

const DELIVERY_TABS = [
  ['overview', 'Overview'],
  ['bids', 'Bids'],
  ['commission', 'Commission'],
  ['timeline', 'Timeline'],
] as const;
type DeliveryTab = (typeof DELIVERY_TABS)[number][0];

function DeliveryRecord({ trip }: { trip: DeliveryDetail }) {
  const [selectedTab, setSelectedTab] = useState<DeliveryTab>('overview');
  const hasBids = Boolean(trip.serviceClass) || trip.bids.length > 0;
  const hasCommission = Boolean(trip.serviceClass) || trip.acceptances.length > 0 || trip.unmatchedReservations.length > 0;
  const tabs = DELIVERY_TABS.filter(([id]) => (id !== 'bids' || hasBids) && (id !== 'commission' || hasCommission));
  const tab = tabs.some(([id]) => id === selectedTab) ? selectedTab : 'overview';
  const riderAssignment = assignedRider(trip);
  const motorcycleName = motorcycleLabel(riderAssignment);
  return (
    <div className="stack delivery-detail-page">
      <div className="page-head">
        <div>
          <p className="eyebrow">Delivery</p>
          <div className="delivery-title-row">
            <h1>{label(trip.deliveryType)}</h1>
            <Status value={trip.status} />
          </div>
          {trip.serviceClass ? <p className="muted">{label(trip.serviceClass)}</p> : null}
        </div>
      </div>
      <div className="settings-tabs delivery-tabs" role="tablist" aria-label="Delivery details" data-tab-count={tabs.length}>
        {tabs.map(([id, title], index) => (
          <button
            key={id}
            id={`delivery-tab-${id}`}
            className="settings-tab"
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`delivery-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setSelectedTab(id)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
              else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
              else if (event.key === 'Home') next = 0;
              else if (event.key === 'End') next = tabs.length - 1;
              else return;
              event.preventDefault();
              const nextId = tabs[next][0];
              setSelectedTab(nextId);
              document.getElementById(`delivery-tab-${nextId}`)?.focus();
            }}
          >{title}</button>
        ))}
      </div>
      <DeliveryTabPanel id="overview" selected={tab}>
        <section className="kpis delivery-kpis" aria-label="Delivery summary">
          <article className="kpi">
            <span>Price</span>
            <div className="delivery-price-row">
              <b>{trip.price ? deliveryMoney(trip.currency, trip.price) : '—'}</b>
              {trip.paymentMethod ? <span className={`pill ${trip.paymentMethod === 'CASH' ? 'good' : trip.paymentMethod === 'ECOCASH' ? 'info' : ''}`}>{label(trip.paymentMethod)}</span> : null}
            </div>
          </article>
          <article className="kpi"><span>Exact-route suggested price</span><b>{trip.suggestedPrice ? deliveryMoney(trip.currency, trip.suggestedPrice) : '—'}</b></article>
          <article className="kpi"><span>Exact route distance</span><b>{trip.distanceMeters === null ? '—' : `${trip.distanceMeters} m`}</b></article>
        </section>
        {trip.estimate ? (
          <section className="panel" aria-label="Suburb estimate">
            <h2>Suburb estimate</h2>
            <DetailFields>
              <DetailField label="Estimated distance">{trip.estimate.distanceMeters} m</DetailField>
              <DetailField label="Estimated price">{deliveryMoney(trip.currency, trip.estimate.suggestedPrice)}</DetailField>
            </DetailFields>
          </section>
        ) : null}
        <section className="panel">
          <h2>Stops</h2>
          <DetailFields>
            <DetailField label="Pickup">{trip.pickupAddress}</DetailField>
            {formatStopHint(trip.pickupLandmark) ? <DetailField label="Pickup hint">{formatStopHint(trip.pickupLandmark)}</DetailField> : null}
            <DetailField label="Drop-off">{trip.dropoffAddress}</DetailField>
            {formatStopHint(trip.dropoffLandmark) ? <DetailField label="Drop-off hint">{formatStopHint(trip.dropoffLandmark)}</DetailField> : null}
            {trip.pickupAreaLabel ? <DetailField label="Confirmed pickup area (approximate)">{trip.pickupAreaLabel}</DetailField> : null}
            {trip.dropoffAreaLabel ? <DetailField label="Confirmed drop-off area (approximate)">{trip.dropoffAreaLabel}</DetailField> : null}
            {trip.deliverBy ? <DetailField label="Deliver by">{when(trip.deliverBy)}</DetailField> : null}
          </DetailFields>
        </section>
        <section className="panel">
          <h2>Rider</h2>
          <DetailFields>
            <DetailField label="Rider name">{riderAssignment?.riderName?.trim() || '—'}</DetailField>
            <DetailField label="Motorcycle">{motorcycleName || '—'}</DetailField>
          </DetailFields>
        </section>
      </DeliveryTabPanel>
      {hasBids ? <DeliveryTabPanel id="bids" selected={tab}>
        <Bids delivery={trip} />
      </DeliveryTabPanel> : null}
      {hasCommission ? <DeliveryTabPanel id="commission" selected={tab}>
        <Commission delivery={trip} />
      </DeliveryTabPanel> : null}
      <DeliveryTabPanel id="timeline" selected={tab}>
        <section className="panel">
          <h2>Status timeline</h2>
          {trip.statusTimeline.length === 0 ? <p className="note">No status events.</p> : (
            <div className="table-scroll delivery-timeline-table" role="region" aria-label="Status timeline" tabIndex={0}>
              <table aria-label="Delivery status history">
                <thead>
                  <tr><th scope="col">Date</th><th scope="col">Time</th><th scope="col">Previous status</th><th scope="col">Status</th><th scope="col">Actor</th></tr>
                </thead>
                <tbody>
                  {trip.statusTimeline.map((event) => {
                    const { date, time } = timelineDateTime(event.occurredAt);
                    return (
                      <tr key={event.id}>
                        <td>{date}</td>
                        <td>{time}</td>
                        <td>{event.previousStatus ? label(event.previousStatus) : '—'}</td>
                        <td><Status value={event.newStatus} /></td>
                        <td>{label(event.actorType)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </DeliveryTabPanel>
      <p className="muted delivery-readonly">This record is read only.</p>
    </div>
  );
}

const timelineDateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric',
});
const timelineTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit',
});

function timelineDateTime(value: string) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return { date: when(value), time: '—' };
  return { date: timelineDateFormatter.format(date), time: timelineTimeFormatter.format(date) };
}

function DeliveryTabPanel({ id, selected, children }: { id: DeliveryTab; selected: DeliveryTab; children: ReactNode }) {
  return <div className="stack" role="tabpanel" id={`delivery-panel-${id}`} aria-labelledby={`delivery-tab-${id}`} hidden={selected !== id} tabIndex={0}>{children}</div>;
}

function Bids({ delivery }: { delivery: DeliveryDetail }) {
  return (
      <section className="panel">
        <h2>Bids</h2>
        {delivery.bids.length === 0 ? <p className="note">No bids have been submitted.</p> : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th>Rider</th><th>Amount</th><th>Status</th><th>Submitted</th><th>Closed</th></tr>
              </thead>
              <tbody>
                {delivery.bids.map((bid) => (
                  <tr key={bid.id}>
                    <td>{bid.riderName || bid.riderProfileId}</td>
                    <td>{deliveryMoney(bid.currency, bid.amount)}</td>
                    <td>{bid.accepted ? <span className="pill accepted-bid">Accepted</span> : <Status value={bid.status} />}</td>
                    <td>{when(bid.createdAt)}</td>
                    <td>{when(bid.closedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
  );
}

function Commission({ delivery }: { delivery: DeliveryDetail }) {
  return (
      <section className="panel">
        <h2>Acceptance and commission</h2>
        {delivery.acceptances.length === 0 ? <p className="note">No bid has been accepted.</p> : (
          <ul className="cards delivery-record-cards">
            {delivery.acceptances.map((acceptance) => (
              <li key={acceptance.assignmentId}><Acceptance acceptance={acceptance} /></li>
            ))}
          </ul>
        )}
        {delivery.unmatchedReservations.length > 0 ? (
          <p className="note">A commission reservation is recorded without an acceptance.</p>
        ) : null}
      </section>
  );
}


function Acceptance({ acceptance }: { acceptance: AdminAcceptance }) {
  const recordedAt = commissionStateTime(acceptance);
  return (
    <article>
      <DetailFields>
        <DetailField label="Status"><Status value={acceptance.assignmentStatus} /></DetailField>
        <DetailField label="Accepted bid">{acceptance.bidAmount ? deliveryMoney(acceptance.currency, acceptance.bidAmount) : '—'}</DetailField>
        <DetailField label="Accepted">{when(acceptance.acceptedAt)}</DetailField>
        <DetailField label="Commission rate">{commissionPercent(acceptance.basisPoints)}</DetailField>
        <DetailField label="Commission">{acceptance.commissionAmount ? deliveryMoney(acceptance.currency, acceptance.commissionAmount) : '—'}</DetailField>
        <DetailField label="Commission status">{commissionStateLabel(acceptance.commissionState)}</DetailField>
        {recordedAt ? <><DetailField label="Recorded at">{when(recordedAt)}</DetailField></> : null}
        {acceptance.reservation ? <><DetailField label="Reservation">{deliveryMoney(acceptance.currency, acceptance.reservation.amount)}</DetailField></> : null}
      </DetailFields>
    </article>
  );
}
