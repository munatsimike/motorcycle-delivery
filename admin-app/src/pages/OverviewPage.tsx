import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AdminIcon } from '../AdminIcon';
import { adminApi } from '../lib/client';
import { label } from '../lib/labels';
import type { DashboardSummary, Page, RiderRow } from '../lib/types';
import { Empty, ErrorNote, Loading, textOf } from '../ui';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="overview-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

const STATUS_TONE: Record<string, string> = {
  CREATED: 'created', SEARCHING: 'search', NO_RIDER_FOUND: 'warn',
  ASSIGNED: 'assigned', RIDER_ASSIGNED: 'assigned', COLLECTING: 'collect',
  COLLECTED: 'collect', OUT_FOR_DELIVERY: 'transit', ARRIVED_AT_PICKUP: 'collect',
  PICKED_UP: 'collect', IN_TRANSIT: 'transit', ARRIVED_AT_DROPOFF: 'transit',
  DELIVERED: 'done', CANCELLED: 'cancel', FAILED: 'fail',
};

export function OverviewPage() {
  const summary = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => adminApi.request<DashboardSummary>('/admin/dashboard/summary'),
  });
  const licenceReviews = useQuery({
    queryKey: ['dashboard-licence-reviews'],
    queryFn: () => adminApi.request<Page<RiderRow>>('/admin/riders?page=1&limit=1&verificationStatus=PENDING'),
  });
  const [showAllStatuses, setShowAllStatuses] = useState(false);
  const data = summary.data;
  const licenceCount = licenceReviews.data?.pagination.total;
  const refreshing = summary.isFetching || licenceReviews.isFetching;
  const deliveryBars = Object.entries(data ? { ...data.deliveries.byStatus, FAILED: data.deliveries.byStatus.FAILED ?? data.deliveries.failed } : {}).map(([status, value]) => ({ status, label: label(status), value }));
  const visibleBars = showAllStatuses ? deliveryBars : deliveryBars.filter((item) => item.value > 0 || item.status === 'FAILED');
  const barTotal = deliveryBars.reduce((total, item) => total + item.value, 0);
  const updated = summary.dataUpdatedAt ? new Date(summary.dataUpdatedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;

  function refresh() {
    void summary.refetch();
    void licenceReviews.refetch();
  }

  return (
    <div className="stack overview">
      <header className="page-head overview-header">
        <div>
          <p className="eyebrow">Operations</p>
          <h1>Overview</h1>
          <p className="overview-subtitle">Delivery activity, rider availability and pending reviews.</p>
        </div>
        <div className="overview-refresh">
          <span className="overview-updated" role="status">{refreshing ? 'Updating…' : updated ? `Summary updated ${updated}` : 'Not yet updated'}</span>
          <button className="button-secondary" type="button" onClick={refresh} disabled={refreshing}>
            <Icon><path d="M20 11a8 8 0 1 1-3-5.3L20 9M20 4v5h-5" /></Icon>
            Refresh
          </button>
        </div>
      </header>
      {!data ? (summary.isLoading ? <Loading label="Loading the overview" /> : <ErrorNote>{summary.error ? textOf(summary.error) : 'The overview could not be loaded.'}</ErrorNote>) : (
        <>
          {summary.error ? <ErrorNote>Could not refresh the summary. Showing the last loaded figures. {textOf(summary.error)}</ErrorNote> : null}
          <section className="overview-metric-section" aria-label="Key figures">
            <div className="kpis overview-metrics">
              <Link className="kpi kpi-active" to="/deliveries">
                <span className="overview-metric-icon"><Icon><path d="M3 8h11v7H3zM14 11h4l3 3v1h-7" /><circle cx="7" cy="17" r="1.4" /><circle cx="17" cy="17" r="1.4" /></Icon></span>
                <span className="overview-metric-copy">
                  <span className="kpi-label">Active deliveries</span>
                  <b className="kpi-good">{data.deliveries.active}</b>
                  <small>View deliveries <span aria-hidden="true">↗</span></small>
                </span>
              </Link>
              <article className="kpi kpi-recent">
                <span className="overview-metric-icon"><Icon><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></Icon></span>
                <span className="overview-metric-copy">
                  <span className="kpi-label">Last 24 hours</span>
                  <b>{data.deliveries.last24Hours}</b>
                  <small>Deliveries</small>
                </span>
              </article>
              <Link className="kpi kpi-customers" to="/customers">
                <span className="overview-metric-icon"><Icon><circle cx="9" cy="8" r="2.3" /><circle cx="16" cy="9" r="1.8" /><path d="M3.8 18c1.1-2.5 2.8-3.7 5.2-3.7s4.1 1.2 5.2 3.7M14 14.5c1.4.2 2.6.9 3.5 2.3" /></Icon></span>
                <span className="overview-metric-copy">
                  <span className="kpi-label">Customers</span>
                  <b>{data.customers.total}</b>
                  <small>{data.customers.individual} individual · {data.customers.business} business</small>
                </span>
              </Link>
            </div>
          </section>
          <div className="overview-board">
            <div className="overview-side">
              <section className="panel overview-review-panel" aria-label="Pending reviews">
                <div><h2>Pending reviews</h2><p className="muted">Open a queue to review outstanding applications.</p></div>
                {licenceReviews.error ? <ErrorNote>Licence review count could not be refreshed.{licenceCount !== undefined ? ' Showing the last loaded count.' : ''}</ErrorNote> : null}
                <div className="overview-reviews">
                  <ReviewLink to="/riders?approvalStatus=PENDING" title="Rider approvals" count={data.riders.pending} icon={<Icon><circle cx="12" cy="8" r="3" /><path d="M5 19c1.4-3 3.6-4.5 7-4.5s5.6 1.5 7 4.5" /></Icon>} />
                  <ReviewLink to="/riders?verificationStatus=PENDING" title="Licence reviews" count={licenceCount} loading={licenceReviews.isLoading} icon={<Icon><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="12" r="2" /><path d="M14 10h4M14 14h4" /></Icon>} />
                  <ReviewLink to="/motorcycles?verificationStatus=PENDING" title="Motorcycle reviews" count={data.motorcycles.pending} icon={<AdminIcon name="motorcycle" />} />
                </div>
              </section>
              <section className="panel overview-riders-panel">
                <div className="overview-panel-head"><h2>Rider availability</h2><Link className="overview-text-link" to="/riders">View riders <span aria-hidden="true">↗</span></Link></div>
                <p className="muted">{data.riders.approved} approved riders · {data.motorcycles.verified} verified motorcycles</p>
                <ul className="overview-indicators">
                  <li className="indicator-available"><span>Available</span><b>{data.riders.availability.available}</b></li>
                  <li className="indicator-busy"><span>Busy</span><b>{data.riders.availability.busy}</b></li>
                  <li className="indicator-offline"><span>Offline</span><b>{data.riders.availability.offline}</b></li>
                </ul>
              </section>
            </div>
            <section className="panel overview-status-panel">
              <div className="overview-panel-head">
                <div><h2>Deliveries by status</h2><p className="muted">Counts and share by current status</p></div>
                <button className="button-secondary" type="button" aria-expanded={showAllStatuses} onClick={() => setShowAllStatuses((current) => !current)}>
                  {showAllStatuses ? 'Show fewer' : 'Show all statuses'}
                </button>
              </div>
              <div className="overview-chart-layout">
                <div className="overview-donut">
                  <svg viewBox="0 0 220 220" aria-hidden="true" focusable="false">
                    <circle className="donut-track" cx="110" cy="110" r="84" fill="none" strokeWidth="32" />
                    {deliveryBars.filter((item) => item.value > 0).map((item, index, nonzero) => {
                      const share = barTotal > 0 ? item.value / barTotal * 100 : 0;
                      const offset = nonzero.slice(0, index).reduce((sum, previous) => sum + previous.value, 0) / barTotal * 100;
                      const gap = nonzero.length > 1 ? Math.min(.7, share / 4) : 0;
                      return (
                        <Link key={item.status} to={`/deliveries?status=${encodeURIComponent(item.status)}`} tabIndex={-1} aria-hidden="true" className={`donut-segment tone-${STATUS_TONE[item.status] ?? 'created'}`}>
                          <circle data-status={item.status} cx="110" cy="110" r="84" fill="none" strokeWidth="32" pathLength="100" strokeDasharray={`${share - gap} ${100 - share + gap}`} strokeDashoffset={-offset} transform="rotate(-90 110 110)">
                            <title>{item.label}: {item.value}</title>
                          </circle>
                        </Link>
                      );
                    })}
                  </svg>
                  <div className="donut-center"><b>{data.deliveries.total}</b><span>Total deliveries</span></div>
                </div>
                <ul className="overview-status-list" aria-label="Delivery status breakdown">
                  {visibleBars.map((item) => {
                    const share = barTotal > 0 ? item.value / barTotal * 100 : 0;
                    return (
                      <li key={item.status} className={`tone-${STATUS_TONE[item.status] ?? 'created'}`}>
                        <Link className="overview-status-link" aria-label={`View deliveries: ${item.label}, ${item.value}`} to={`/deliveries?status=${encodeURIComponent(item.status)}`}>
                          <span className="status-name">{item.label}</span>
                          <b>{item.value}</b>
                          <span className="status-share">{share.toFixed(1)}%</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
              {barTotal === 0 ? <Empty>No deliveries are in a status yet.</Empty> : null}
              {barTotal !== data.deliveries.total ? <p className="muted">Status counts cover {barTotal} of {data.deliveries.total} deliveries. Percentages use the reported status counts.</p> : null}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function ReviewLink({ to, title, count, loading = false, icon }: { to: string; title: string; count: number | undefined; loading?: boolean; icon: ReactNode }) {
  return (
    <Link className={count !== undefined && count > 0 ? 'review-attention' : undefined} to={to}>
      <span className="overview-review-icon">{icon}</span>
      <span className="review-copy">{title}</span>
      <b className="review-count" aria-label={count === undefined ? (loading ? 'Loading count' : 'Count unavailable') : undefined}>{count ?? (loading ? '…' : '—')}</b>
      <Icon><path d="m9 6 6 6-6 6" /></Icon>
    </Link>
  );
}
