import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { adminApi } from '../lib/client';
import { loadMatchingRows, localPage, ACTIVE_DELIVERY_STATUSES } from '../lib/listFilters';
import { ListRefresh, ListSummary, useListSummary } from '../ListSummary';
import { DELIVERY_STATUSES, label, when } from '../lib/labels';

import { deliveryMoney } from '../lib/money';
import type { DeliveryRow, Page } from '../lib/types';
import { ClickableTableRow, Empty, ErrorNote, Loading, Pager, Status, textOf } from '../ui';

export function DeliveriesPage() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? '1') || 1;
  const status = params.get('status') ?? '';
  const query = new URLSearchParams({ page: String(page), limit: '20' });
  const active = status === 'ACTIVE';
  if (status && !active) query.set('status', status);
  const deliveries = useQuery({
    queryKey: active ? ['deliveries', 'active-summary'] : ['deliveries', query.toString()],
    queryFn: ({ signal }) => active
      ? loadMatchingRows<DeliveryRow>('/admin/deliveries', new URLSearchParams(), (row) => ACTIVE_DELIVERY_STATUSES.has(row.status), signal)
      : adminApi.request<Page<DeliveryRow>>(`/admin/deliveries?${query.toString()}`),
    select: (result) => active ? localPage(result, page) : result,
  });

  const summary = useListSummary();
  const stats = summary.data?.deliveries;

  function update(next: Record<string, string>) {
    const values = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) values.set(key, value);
      else values.delete(key);
    }
    if (!('page' in next)) values.set('page', '1');
    setParams(values);
  }

  return (
    <div className="stack admin-list-page">
      <header className="page-head customers-header">
        <div>
          <p className="eyebrow">Trips</p>
          <h1>Deliveries</h1>
          <p className="muted customers-subtitle">View and monitor delivery records and their current status.</p>
        </div>
        <ListRefresh refreshing={deliveries.isFetching || summary.isFetching} onRefresh={() => {
          void deliveries.refetch();
          void summary.refetch();
        }}/>
      </header>
      <ListSummary title="All deliveries statistics" failed={Boolean(summary.error)} metrics={[
        { label: "Total deliveries", value: stats?.total, icon: "parcel", tone: "total", selected: status === "", onSelect: () => { update({ status: "" }); } },
        { label: "Active deliveries", value: stats?.active, icon: "truck", tone: "recent", selected: status === "ACTIVE", onSelect: () => { update({ status: "ACTIVE" }); } },
        { label: "Delivered", value: stats?.completed, icon: "check", tone: "individual", selected: status === "DELIVERED", onSelect: () => { update({ status: "DELIVERED" }); } },
        { label: "Cancelled", value: stats?.cancelled, icon: "cross", tone: "danger", selected: status === "CANCELLED", onSelect: () => { update({ status: "CANCELLED" }); } },
        { label: "Failed", value: stats?.failed, icon: "alert", tone: "danger", selected: status === "FAILED", onSelect: () => { update({ status: "FAILED" }); } },
      ]}/>
      <p className="note">Delivery records are read only. Cancel and reassign are not available here.</p>
      <form key={status} className="filters admin-list-filters" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        update({ status: String(data.get('status') ?? '') });
      }}>
        <label>Status
          <select name="status" defaultValue={status}>
            <option value="">Any</option>
            <option value="ACTIVE">Active deliveries</option>
            {DELIVERY_STATUSES.map((item) => <option key={item} value={item}>{label(item)}</option>)}
          </select>
        </label>
        <button className="button" type="submit">Apply</button>
      </form>
      {deliveries.isLoading ? <Loading label="Loading deliveries" /> : null}
      {deliveries.error ? <ErrorNote>{textOf(deliveries.error)}</ErrorNote> : null}
      {deliveries.data && deliveries.data.data.length === 0 ? <Empty>No deliveries match this status.</Empty> : null}
      {deliveries.data && deliveries.data.data.length > 0 ? (
        <>
          <div className="table-scroll panel admin-list-table-panel">
            <table className="admin-list-table" aria-label="Deliveries">
              <thead><tr><th>Trip</th><th>Status</th><th>Pickup</th><th>Drop-off</th><th>Price</th><th>Created</th></tr></thead>
              <tbody>
                {deliveries.data.data.map((delivery) => (
                  <ClickableTableRow key={delivery.deliveryId} to={`/deliveries/${delivery.deliveryId}`}>
                    <td><Link to={`/deliveries/${delivery.deliveryId}`}>{label(delivery.deliveryType)}</Link></td>
                    <td><Status value={delivery.status} /></td>
                    <td>{delivery.pickupAddress}</td>
                    <td>{delivery.dropoffAddress}</td>
                    <td>{delivery.price ? deliveryMoney(delivery.currency, delivery.price) : '—'}</td>
                    <td>{when(delivery.createdAt)}</td>
                  </ClickableTableRow>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="cards admin-list-mobile">
            {deliveries.data.data.map((delivery) => (
              <li key={delivery.deliveryId}><article>
                <Link to={`/deliveries/${delivery.deliveryId}`}><strong>{label(delivery.deliveryType)}</strong></Link>
                <Status value={delivery.status} />
                <span>{delivery.pickupAddress}</span>
                <span>{delivery.price ? deliveryMoney(delivery.currency, delivery.price) : '—'}</span>
              </article></li>
            ))}
          </ul>
          <Pager page={deliveries.data.pagination.page} totalPages={deliveries.data.pagination.totalPages} onPage={(next) => update({ page: String(next) })} />
        </>
      ) : null}
    </div>
  );
}
