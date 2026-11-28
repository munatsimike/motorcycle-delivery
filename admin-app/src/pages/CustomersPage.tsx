import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { adminApi } from '../lib/client';
import { loadMatchingRows, localPage, customerMatchesSummary } from '../lib/listFilters';
import { when } from '../lib/labels';
import type { CustomerRow, DashboardSummary, Page } from '../lib/types';
import { Empty, ErrorNote, Loading, Pager, Status, textOf } from '../ui';

function Icon({ children }: { children: ReactNode }) {
  return <svg className="customer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}

function Avatar({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0] ?? '').join('').toUpperCase() || '?';
  const tone = Array.from(name).reduce((sum, character) => sum + (character.codePointAt(0) ?? 0), 0) % 5;
  return <span className={`customer-avatar customer-avatar-${tone}`} aria-hidden="true">{initials}</span>;
}

function CustomerName({ customer }: { customer: CustomerRow }) {
  return (
    <div className="customer-identity">
      <Avatar name={customer.name} />
      <div>
        <Link to={`/customers/${customer.customerAccountId}`}><strong>{customer.name}</strong></Link>
        {customer.contactName ? <small>{customer.contactName}</small> : null}
      </div>
    </div>
  );
}

export function CustomersPage() {
  const [params, setParams] = useSearchParams();
  const requestedPage = Number(params.get('page') ?? '1');
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const q = params.get('q') ?? '';
  const requestedFilter = params.get('summary') ?? '';
  const filter = ['INDIVIDUAL', 'BUSINESS', 'RECENT'].includes(requestedFilter) ? requestedFilter : '';
  const query = new URLSearchParams({ page: String(page), limit: '20' });
  if (q) query.set('q', q);
  const customers = useQuery({
    queryKey: filter ? ['customers', 'summary-filter', filter, q] : ['customers', query.toString()],
    queryFn: ({ signal }) => filter
      ? loadMatchingRows<CustomerRow>('/admin/customers', new URLSearchParams(q ? { q } : {}), customerMatchesSummary(filter), signal)
      : adminApi.request<Page<CustomerRow>>(`/admin/customers?${query.toString()}`),
    select: (result) => filter ? localPage(result, page) : result,
  });
  const summary = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => adminApi.request<DashboardSummary>('/admin/dashboard/summary'),
  });
  const stats = summary.data?.customers;
  const pagination = customers.data?.pagination;
  const rows = customers.data?.data ?? [];
  const first = pagination && rows.length ? (pagination.page - 1) * pagination.limit + 1 : 0;
  const last = first ? first + rows.length - 1 : 0;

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
    <div className="stack customers-page">
      <header className="page-head customers-header">
        <div>
          <p className="eyebrow">People</p>
          <h1>Customers</h1>
          <p className="muted customers-subtitle">Manage and view all registered customers.</p>
        </div>
        <button className="button-secondary customer-secondary" type="button" disabled={customers.isFetching || summary.isFetching} onClick={() => {
          void customers.refetch();
          void summary.refetch();
        }}><Icon><path d="M20 11a8 8 0 1 1-3-5.3L20 9M20 4v5h-5" /></Icon>Refresh</button>
      </header>

      <section className="customer-metrics" aria-label="All customer statistics">
        <button type="button" className="kpi customer-metric customer-metric-total" aria-label="Total customers" aria-pressed={filter === "" && !q} onClick={() => update({ summary: "", q: "" })}>
          <span className="customer-metric-icon"><Icon><circle cx="9" cy="8" r="2.5"/><circle cx="16" cy="9" r="2"/><path d="M3 19v-2a6 6 0 0 1 12 0v2M16 14a5 5 0 0 1 5 5"/></Icon></span>
          <span className="customer-metric-copy"><span>Total customers</span><b>{stats?.total ?? (!q && !filter ? pagination?.total : undefined) ?? '—'}</b></span>
        </button>
        <button type="button" className="kpi customer-metric customer-metric-individual" aria-label="Individual" aria-pressed={filter === "INDIVIDUAL" && !q} onClick={() => update({ summary: "INDIVIDUAL", q: "" })}>
          <span className="customer-metric-icon"><Icon><circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/></Icon></span>
          <span className="customer-metric-copy"><span>Individual</span><b>{stats?.individual ?? '—'}</b></span>
        </button>
        <button type="button" className="kpi customer-metric customer-metric-business" aria-label="Business" aria-pressed={filter === "BUSINESS" && !q} onClick={() => update({ summary: "BUSINESS", q: "" })}>
          <span className="customer-metric-icon"><Icon><rect x="4" y="7" width="16" height="13" rx="2"/><path d="M9 7V4h6v3M4 13h16M10 13v2h4v-2"/></Icon></span>
          <span className="customer-metric-copy"><span>Business</span><b>{stats?.business ?? '—'}</b></span>
        </button>
        <button type="button" className="kpi customer-metric customer-metric-recent" aria-label="New (24 hours)" aria-pressed={filter === "RECENT" && !q} onClick={() => update({ summary: "RECENT", q: "" })}>
          <span className="customer-metric-icon"><Icon><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 10h16"/></Icon></span>
          <span className="customer-metric-copy"><span>New (24 hours)</span><b>{stats?.last24Hours ?? '—'}</b></span>
        </button>
      </section>
      {summary.error ? <ErrorNote>Customer statistics could not be refreshed. The customer list is still available.</ErrorNote> : null}

      <form className="filters customer-search" key={JSON.stringify([q, filter])} onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        update({ q: String(data.get('q') ?? '').trim() });
      }}>
        <label className="customer-search-field">
          <span className="customer-visually-hidden">Name or phone</span>
          <Icon><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></Icon>
          <input name="q" defaultValue={q} placeholder="Search by name or phone…" />
        </label>
        <button className="button" type="submit">Search</button>
        <button className="button-secondary customer-secondary customer-reset" type="reset" onClick={() => update({ q: '', summary: '' })}>
          <Icon><path d="M20 11a8 8 0 1 1-3-5.3L20 9M20 4v5h-5"/></Icon>Reset
        </button>
      </form>

      {customers.isLoading ? <Loading label="Loading customers" /> : null}
      {customers.error ? <ErrorNote>{textOf(customers.error)}</ErrorNote> : null}
      {customers.data && rows.length === 0 ? <Empty>{q ? 'No customers match this search.' : filter ? 'No customers match this filter.' : 'No customers are registered.'}</Empty> : null}
      {customers.data && rows.length > 0 ? (
        <>
          <div className="table-scroll panel customer-table-panel">
            <table className="customer-table" aria-label="Registered customers">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Phone</th>
                  <th scope="col">Account</th>
                  <th scope="col">Status</th>
                  <th scope="col">Address</th>
                  <th scope="col">Joined</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((customer, index) => (
                  <tr key={customer.customerAccountId}>
                    <td className="customer-row-number">{first + index}</td>
                    <td><CustomerName customer={customer} /></td>
                    <td className="customer-phone">{customer.phone}</td>
                    <td><span className="customer-kind"><Status value={customer.kind} /></span></td>
                    <td><span className="customer-status"><Status value={customer.accountStatus} /></span></td>
                    <td><span className="customer-with-icon"><Icon><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/></Icon><span>{customer.address || '—'}</span></span></td>
                    <td><span className="customer-with-icon customer-joined"><Icon><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 10h16"/></Icon>{when(customer.createdAt)}</span></td>
                    <td><Link className="customer-view" to={`/customers/${customer.customerAccountId}`} aria-label={`View ${customer.name}`} title="View customer"><Icon><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></Icon></Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="cards customer-mobile-cards">
            {rows.map((customer) => (
              <li key={customer.customerAccountId}>
                <article>
                  <div className="customer-mobile-head"><CustomerName customer={customer}/><span className="customer-status"><Status value={customer.accountStatus}/></span></div>
                  <span>{customer.phone}</span>
                  <span className="customer-kind"><Status value={customer.kind}/></span>
                  <span className="customer-with-icon"><Icon><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/></Icon><span>{customer.address || '—'}</span></span>
                  <small className="muted">Joined {when(customer.createdAt)}</small>
                </article>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {pagination ? (
        <footer className="customer-pagination">
          <span className="muted" role="status">Showing {first}–{last} of {pagination.total} customers</span>
          <Pager page={pagination.page} totalPages={pagination.totalPages} onPage={(next) => update({ page: String(next) })}/>
        </footer>
      ) : null}
    </div>
  );
}
