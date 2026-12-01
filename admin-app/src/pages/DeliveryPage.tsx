import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { adminApi } from '../lib/client';
import { commissionPercent, commissionStateLabel, commissionStateTime } from '../lib/deliveryDetail';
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
  ['assignments', 'Assignments'],
  ['timeline', 'Timeline'],
] as const;
type DeliveryTab = (typeof DELIVERY_TABS)[number][0];

function DeliveryRecord({ trip }: { trip: DeliveryDetail }) {
  const [selectedTab, setSelectedTab] = useState<DeliveryTab>('overview');
  const hasBids = Boolean(trip.serviceClass) || trip.bids.length > 0;
  const hasCommission = Boolean(trip.serviceClass) || trip.acceptances.length > 0 || trip.unmatchedReservations.length > 0;
  const tabs = DELIVERY_TABS.filter(([id]) => (id !== 'bids' || hasBids) && (id !== 'commission' || hasCommission));
  const tab = tabs.some(([id]) => id === selectedTab) ? selectedTab : 'overview';
  const riderAssignment = trip.status === 'DELIVERED'
    ? trip.assignments.find((assignment) => assignment.status === 'COMPLETED')
      ?? trip.assignments.find((assignment) => assignment.id === trip.activeAssignment?.id)
    : trip.assignments.find((assignment) => assignment.id === trip.activeAssignment?.id);
  const motorcycle = riderAssignment?.motorcycle;
  const motorcycleName = motorcycle
    ? [ [motorcycle.make, motorcycle.model].filter(Boolean).join(' '), motorcycle.registrationNumber, motorcycle.colour ].filter(Boolean).join(' · ')
    : '—';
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
          <article className="kpi"><span>Suggested price</span><b>{trip.suggestedPrice ? deliveryMoney(trip.currency, trip.suggestedPrice) : '—'}</b></article>
          <article className="kpi"><span>Distance</span><b>{trip.distanceMeters === null ? '—' : `${trip.distanceMeters} m`}</b></article>
        </section>
        <section className="panel">
          <h2>Stops</h2>
          <p><strong>Pickup.</strong> {trip.pickupAddress}</p>
          <p><strong>Drop-off.</strong> {trip.dropoffAddress}</p>
          {trip.deliverBy ? <p><strong>Deliver by.</strong> {when(trip.deliverBy)}</p> : null}
        </section>
        <section className="panel">
          <h2>Rider</h2>
          <dl className="delivery-facts">
            <div><dt>Rider name</dt><dd>{riderAssignment?.riderName?.trim() || '—'}</dd></div>
            <div><dt>Motorcycle</dt><dd>{motorcycleName || '—'}</dd></div>
          </dl>
        </section>
      </DeliveryTabPanel>
      {hasBids ? <DeliveryTabPanel id="bids" selected={tab}>
        <Bids delivery={trip} />
      </DeliveryTabPanel> : null}
      {hasCommission ? <DeliveryTabPanel id="commission" selected={tab}>
        <Commission delivery={trip} />
      </DeliveryTabPanel> : null}
      <DeliveryTabPanel id="assignments" selected={tab}>
        <section className="panel">
          <h2>Assignments</h2>
          {trip.assignments.length === 0 ? <p className="note">No assignments.</p> : (
            <ul className="cards delivery-record-cards">
              {trip.assignments.map((assignment) => (
                <li key={assignment.id}><article>
                  <div className="delivery-title-row">
                    <Status value={assignment.status} />
                    {trip.activeAssignment?.id === assignment.id ? <span className="muted">Current assignment</span> : null}
                  </div>
                  <span>Rider {assignment.riderName || assignment.riderProfileId}</span>
                  <span>Motorcycle {assignment.motorcycleId ?? '—'}</span>
                  {assignment.releaseReason ? <span>Release {label(assignment.releaseReason)} · {when(assignment.releasedAt)}</span> : null}
                  {assignment.offerExpiresAt ? <span>Offered until {when(assignment.offerExpiresAt)}</span> : null}
                </article></li>
              ))}
            </ul>
          )}
        </section>
      </DeliveryTabPanel>
      <DeliveryTabPanel id="timeline" selected={tab}>
        <section className="panel">
          <h2>Status timeline</h2>
          {trip.statusTimeline.length === 0 ? <p className="note">No status events.</p> : (
            <ol className="stack">
              {trip.statusTimeline.map((event) => (
                <li key={event.id}>{when(event.occurredAt)} · {event.previousStatus ? `${label(event.previousStatus)} → ` : ''}{label(event.newStatus)} · {label(event.actorType)}</li>
              ))}
            </ol>
          )}
        </section>
      </DeliveryTabPanel>
      <p className="muted delivery-readonly">This record is read only.</p>
    </div>
  );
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
                    <td>{bid.accepted ? 'Accepted bid ' : null}<Status value={bid.status} /></td>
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
      <Status value={acceptance.assignmentStatus} />
      <span>Rider {acceptance.riderName || acceptance.riderProfileId}</span>
      <span>Accepted bid {acceptance.bidAmount ? deliveryMoney(acceptance.currency, acceptance.bidAmount) : '—'}</span>
      <span>Accepted {when(acceptance.acceptedAt)}</span>
      <span>Commission rate {commissionPercent(acceptance.basisPoints)}</span>
      <span>Commission {acceptance.commissionAmount ? deliveryMoney(acceptance.currency, acceptance.commissionAmount) : '—'}</span>
      <span>{commissionStateLabel(acceptance.commissionState)}{recordedAt ? ` · ${when(recordedAt)}` : ''}</span>
      {acceptance.reservation ? <span>Reservation {deliveryMoney(acceptance.currency, acceptance.reservation.amount)}</span> : null}
    </article>
  );
}
