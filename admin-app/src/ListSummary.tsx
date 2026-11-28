import { useQuery } from '@tanstack/react-query';
import { AdminIcon, type AdminIconName } from './AdminIcon';
import { adminApi } from './lib/client';
import type { DashboardSummary } from './lib/types';
import { ErrorNote } from './ui';

// Share the existing dashboard cache; counts are global, not derived from a paginated list.
export function useListSummary() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: () => adminApi.request<DashboardSummary>('/admin/dashboard/summary'),
  });
}

type Metric = { label: string; value: number | undefined; icon: AdminIconName; tone: 'total' | 'individual' | 'business' | 'recent' | 'danger' | 'neutral'; selected: boolean; onSelect: () => void };

export function ListSummary({ title, metrics, failed }: { title: string; metrics: Metric[]; failed: boolean }) {
  return <>
    <section className="customer-metrics admin-list-metrics" aria-label={title}>
      {metrics.map((metric) => (
        <button type="button" className={`kpi customer-metric customer-metric-${metric.tone}`} key={metric.label} aria-pressed={metric.selected} aria-label={metric.label} onClick={metric.onSelect}>
          <span className="customer-metric-icon"><AdminIcon name={metric.icon}/></span>
          <span className="customer-metric-copy"><span>{metric.label}</span><b>{metric.value ?? '—'}</b></span>
        </button>
      ))}
    </section>
    {failed ? <ErrorNote>Summary statistics could not be refreshed. The list is still available.</ErrorNote> : null}
  </>;
}

export function ListRefresh({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return <button className="button-secondary customer-secondary" type="button" disabled={refreshing} onClick={onRefresh}><AdminIcon name="refresh"/>Refresh</button>;
}
