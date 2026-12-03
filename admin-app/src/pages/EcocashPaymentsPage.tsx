import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ListSummary } from '../ListSummary';
import { adminApi } from '../lib/client';
import { label, when } from '../lib/labels';
import type { EcocashPaymentPage } from '../lib/types';
import { ClickableTableRow, Empty, ErrorNote, Loading, Pager, Status, textOf } from '../ui';

const STATUSES = ['PENDING', 'VERIFIED', 'FAILED', 'EXPIRED', 'UNRESOLVED', 'REFUNDED', 'REVERSED'];

export function EcocashPaymentsPage() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? '1') || 1;
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const credit = params.get('credit') ?? '';
  const queue = params.get('queue') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const exception = params.get('exception') ?? '';
  const [search, setSearch] = useState(q);
  const query = new URLSearchParams({ page: String(page), limit: '20' });
  if (q) query.set('q', q);
  if (status) query.set('status', status);
  if (credit) query.set('credit', credit);
  if (queue) query.set('queue', queue);
  if (from) query.set('from', from);
  if (to) query.set('to', to);
  if (exception) query.set('exception', exception);

  useEffect(() => {
    setSearch(q);
  }, [q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      if (next !== q) {
        update({ q: next });
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const payments = useQuery({
    queryKey: ['ecocash-payments', query.toString()],
    queryFn: () => adminApi.request<EcocashPaymentPage>(`/admin/wallet/ecocash-payments?${query.toString()}`),
  });
  const summary = payments.data?.summary;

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
          <p className="eyebrow">Wallet</p>
          <h1>EcoCash payments</h1>
          <p className="muted customers-subtitle">Review EcoCash wallet payments. This page does not charge, credit, refund, or change a balance.</p>
        </div>
      </header>
      <ListSummary title="EcoCash payment statistics" failed={false} metrics={[
        { label: 'Total payments', value: summary?.total, icon: 'wallet', tone: 'total', selected: !credit && !queue && !status, onSelect: () => update({ credit: '', queue: '', status: '' }) },
        { label: 'Credited payments', value: summary?.credited, icon: 'check', tone: 'individual', selected: credit === 'credited', onSelect: () => update({ credit: 'credited', queue: '', status: '' }) },
        { label: 'Pending and unresolved', value: summary?.pendingUnresolved, icon: 'clock', tone: 'recent', selected: queue === 'pending_unresolved', onSelect: () => update({ queue: 'pending_unresolved', credit: '', status: '' }) },
        { label: 'Verified but uncredited', value: summary?.verifiedUncredited, icon: 'alert', tone: 'danger', selected: credit === 'verified_uncredited', onSelect: () => update({ credit: 'verified_uncredited', queue: '', status: '' }) },
      ]} />
      <form className="filters admin-list-filters" onSubmit={(event) => event.preventDefault()}>
        <label>Search
          <input value={search} placeholder="Rider or payment reference" onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label>Payment status
          <select value={status} onChange={(event) => update({ status: event.target.value, queue: '', credit: '' })}>
            <option value="">Any</option>
            {STATUSES.map((item) => <option key={item} value={item}>{label(item)}</option>)}
          </select>
        </label>
        <label>Wallet credit
          <select value={credit} onChange={(event) => update({ credit: event.target.value, queue: '' })}>
            <option value="">Any</option>
            <option value="credited">Credited</option>
            <option value="verified_uncredited">Verified, not credited</option>
            <option value="not_credited">Not credited</option>
            <option value="credited_conflict">Credit conflict</option>
          </select>
        </label>
        <label>From
          <input type="date" value={from} onChange={(event) => update({ from: event.target.value })} />
        </label>
        <label>To
          <input type="date" value={to} onChange={(event) => update({ to: event.target.value })} />
        </label>
        <label>Exceptions
          <select value={exception} onChange={(event) => update({ exception: event.target.value })}>
            <option value="">Any</option>
            <option value="true">Reconciliation exceptions</option>
          </select>
        </label>
      </form>
      {payments.isLoading ? <Loading label="Loading EcoCash payments" /> : null}
      {payments.error ? <ErrorNote>{textOf(payments.error)}</ErrorNote> : null}
      {payments.data && payments.data.data.length === 0 ? <Empty>No EcoCash payments match these filters.</Empty> : null}
      {payments.data && payments.data.data.length > 0 ? (
        <>
          <div className="table-scroll panel admin-list-table-panel">
            <table className="admin-list-table" aria-label="EcoCash payments">
              <thead>
                <tr>
                  <th scope="col">Payment reference</th>
                  <th scope="col">Rider</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Payment status</th>
                  <th scope="col">Wallet credit</th>
                  <th scope="col">Initiated</th>
                </tr>
              </thead>
              <tbody>
                {payments.data.data.map((payment) => (
                  <ClickableTableRow key={payment.paymentId} to={`/wallet/ecocash-payments/${payment.paymentId}`}>
                    <td><Link to={`/wallet/ecocash-payments/${payment.paymentId}`}>{payment.reference ?? 'Payment'}</Link></td>
                    <td>{payment.riderName}</td>
                    <td>{payment.currency} {payment.amount}</td>
                    <td><Status value={payment.status} /></td>
                    <td><Status value={payment.creditStatus} /></td>
                    <td>{when(payment.createdAt)}</td>
                  </ClickableTableRow>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="cards admin-list-mobile">
            {payments.data.data.map((payment) => (
              <li key={payment.paymentId}>
                <article>
                  <Link to={`/wallet/ecocash-payments/${payment.paymentId}`}><strong>{payment.reference ?? 'Payment'}</strong></Link>
                  <span>{payment.riderName}</span>
                  <span>{payment.currency} {payment.amount}</span>
                  <Status value={payment.status} />
                  <Status value={payment.creditStatus} />
                </article>
              </li>
            ))}
          </ul>
          <Pager page={payments.data.pagination.page} totalPages={payments.data.pagination.totalPages} onPage={(next) => update({ page: String(next) })} />
        </>
      ) : null}
    </div>
  );
}
