import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { DetailField, DetailFields } from '../DetailFields';
import { adminApi } from '../lib/client';
import { label, when } from '../lib/labels';
import type { EcocashPayment } from '../lib/types';
import { Empty, ErrorNote, Loading, Status, textOf } from '../ui';

export function EcocashPaymentPage() {
  const { paymentId = '' } = useParams();
  const payment = useQuery({
    queryKey: ['ecocash-payment', paymentId],
    queryFn: () => adminApi.request<EcocashPayment>(`/admin/wallet/ecocash-payments/${paymentId}`),
    enabled: paymentId.length > 0,
  });
  const detail = payment.data;

  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow">Wallet</p>
          <h1>EcoCash payment</h1>
          <p className="muted">This record is read only. Verification by EcoCash is separate from a wallet credit.</p>
        </div>
        <Link className="button-secondary" to="/wallet/ecocash-payments">Back to payments</Link>
      </header>
      {payment.isLoading ? <Loading label="Loading the EcoCash payment" /> : null}
      {payment.error ? <ErrorNote>{textOf(payment.error)}</ErrorNote> : null}
      {detail ? (
        <>
          <section className="panel">
            <h2>Payment</h2>
            <DetailFields>
              <DetailField label="Reference">{detail.reference ?? '—'}</DetailField>
              <DetailField label="Rider"><Link to={`/riders/${detail.riderProfileId}`}>{detail.riderName}</Link></DetailField>
              <DetailField label="Payer number">{detail.payerMsisdn ?? '—'}</DetailField>
              <DetailField label="Amount">{detail.currency} {detail.amount}</DetailField>
              <DetailField label="Provider verification"><Status value={detail.status} /></DetailField>
              <DetailField label="Wallet credit"><Status value={detail.creditStatus} /></DetailField>
              <DetailField label="Initiated">{when(detail.chargeAttemptedAt ?? detail.createdAt)}</DetailField>
              <DetailField label="Provider verified">{detail.verifiedAt ? when(detail.verifiedAt) : 'Not verified'}</DetailField>
              <DetailField label="Client correlator">{detail.clientCorrelator ?? '—'}</DetailField>
              <DetailField label="Provider reference">{detail.providerTransactionId ?? detail.ecocashReference ?? '—'}</DetailField>
              <DetailField label="Response code">{detail.lastProviderResponseCode ?? '—'}</DetailField>
            </DetailFields>
          </section>
          <section className="panel">
            <h2>Reconciliation</h2>
            {detail.reconciliation.events.length === 0 ? <Empty>No reconciliation events are recorded.</Empty> : (
              <ol className="stack">
                {detail.reconciliation.events.map((event) => <li key={`${event.label}-${event.at}`}><strong>{event.label}</strong> · {when(event.at)}</li>)}
              </ol>
            )}
            <DetailFields>
              <DetailField label="Last lookup">{detail.lastLookupAt ? when(detail.lastLookupAt) : 'Not recorded'}</DetailField>
              <DetailField label="Next scheduled lookup">{detail.nextScheduledLookup ? when(detail.nextScheduledLookup) : detail.lookupParked ? 'Automatic lookup has stopped' : 'Not scheduled'}</DetailField>
            </DetailFields>
          </section>
          <section className="panel">
            <h2>Exception</h2>
            {detail.exception ? (
              <DetailFields>
                <DetailField label="Code">{label(detail.exception.code)}</DetailField>
                <DetailField label="Reason">{detail.exception.reason}</DetailField>
                <DetailField label="Recorded">{detail.exception.createdAt ? when(detail.exception.createdAt) : '—'}</DetailField>
              </DetailFields>
            ) : <Empty>No reconciliation exception is recorded.</Empty>}
          </section>
          <section className="panel">
            <h2>Wallet credit</h2>
            {detail.providerVerified && !detail.walletCredited ? <p className="note">EcoCash verified this payment. The wallet has not been credited.</p> : null}
            {detail.walletCredited ? <p className="note">The wallet credit succeeded. That is separate from the provider verification above.</p> : null}
            {detail.ledger ? (
              <DetailFields>
                <DetailField label="Ledger transaction">{detail.ledger.transactionId}</DetailField>
                <DetailField label="Ledger reference">{detail.ledger.reference}</DetailField>
                <DetailField label="Credited amount">{detail.ledger.currency} {detail.ledger.amount}</DetailField>
                <DetailField label="Credited">{when(detail.ledger.creditedAt)}</DetailField>
              </DetailFields>
            ) : <Empty>No ledger credit is recorded.</Empty>}
          </section>
        </>
      ) : null}
    </div>
  );
}
