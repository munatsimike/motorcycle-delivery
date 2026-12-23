import { DetailField, DetailFields } from '../DetailFields';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { adminApi, recordTopUp, type TopUpResult } from '../lib/client';
import { formatMotorcycleText } from '../lib/displayText';
import { label, when } from '../lib/labels';
import { deliveryMoney, moneyValue, newTopUpKey, type TopUpDraft, type TopUpMethod } from '../lib/money';
import type {
  Page,
  RiderActivityRow,
  RiderApprovalAudit,
  RiderDetail,
  RiderLicenceReview,
  RiderMotorcycleReview,
  RiderWalletSummary,
  WalletPaymentException,
  WalletTransaction,
  WalletTransactionPage,
} from '../lib/types';
import { ClickableTableRow, Dialog, Empty, ErrorNote, Loading, Pager, Status, SuccessNote, textOf } from '../ui';

const RIDER_TABS = [
  ['profile', 'Profile'],
  ['account', 'Account'],
  ['wallet', 'Wallet'],
  ['deliveries', 'Deliveries'],
  ['motorcycles', 'Motorcycles'],
] as const;
type RiderTab = (typeof RIDER_TABS)[number][0];

type Confirm =
  | { kind: 'licence-verify'; licenceNumber: string; licenceClass: string }
  | { kind: 'licence-reject'; reason: string }
  | { kind: 'reactivate' }
  | { kind: 'suspend' }
  | { kind: 'motorcycle'; id: string; decision: 'VERIFY' | 'REJECT' | 'REVOKE'; label: string }
  | null;

export function RiderPage() {
  const { riderProfileId = '' } = useParams();
  const queryClient = useQueryClient();
  const rider = useQuery({
    queryKey: ['rider', riderProfileId],
    queryFn: () => adminApi.request<RiderDetail>(`/admin/riders/${riderProfileId}`),
  });
  const [tab, setTab] = useState<RiderTab>('profile');
  const [walletCurrency, setWalletCurrency] = useState<'USD' | 'ZWG'>('USD');
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [licenceNumber, setLicenceNumber] = useState('');
  const [licenceClass, setLicenceClass] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<TopUpMethod>('CASH');
  const [reference, setReference] = useState('');
  const [receipt, setReceipt] = useState('');
  const [received, setReceived] = useState(false);
  const [topUp, setTopUp] = useState<TopUpDraft | null>(null);
  const [topUpResult, setTopUpResult] = useState<TopUpResult | null>(null);
  const [limitAmount, setLimitAmount] = useState('');
  const [limitDraft, setLimitDraft] = useState<{ borrowingLimit: string | null } | null>(null);
  const [activityPage, setActivityPage] = useState(1);
  const [reviewPage, setReviewPage] = useState(1);
  const [approvalPage, setApprovalPage] = useState(1);
  const [motorcycleReviewPage, setMotorcycleReviewPage] = useState(1);
  const [ledgerCursors, setLedgerCursors] = useState<Array<string | null>>([null]);
  const [zigCursors, setZigCursors] = useState<Array<string | null>>([null]);
  const ledgerCursor = ledgerCursors[ledgerCursors.length - 1] ?? null;
  const zigCursor = zigCursors[zigCursors.length - 1] ?? null;
  const wallet = useQuery({
    queryKey: ['rider-wallet', riderProfileId],
    queryFn: () => adminApi.request<RiderWalletSummary>(`/admin/riders/${riderProfileId}/wallet`),
    enabled: riderProfileId.length > 0,
  });
  const ledgerQuery = ledgerCursor ? `?limit=20&cursor=${encodeURIComponent(ledgerCursor)}` : '?limit=20';
  const ledger = useQuery({
    queryKey: ['rider-wallet-ledger', riderProfileId, ledgerCursor],
    queryFn: () => adminApi.request<WalletTransactionPage>(`/admin/riders/${riderProfileId}/wallet/transactions${ledgerQuery}`),
    enabled: riderProfileId.length > 0 && wallet.isSuccess,
  });
  const zigQuery = zigCursor
    ? `?limit=20&currency=ZWG&cursor=${encodeURIComponent(zigCursor)}`
    : '?limit=20&currency=ZWG';
  const zigLedger = useQuery({
    queryKey: ['rider-wallet-ledger', riderProfileId, 'ZWG', zigCursor],
    queryFn: () => adminApi.request<WalletTransactionPage>(`/admin/riders/${riderProfileId}/wallet/transactions${zigQuery}`),
    enabled: riderProfileId.length > 0 && wallet.isSuccess,
  });
  const exceptions = useQuery({
    queryKey: ['rider-wallet-exceptions', riderProfileId],
    queryFn: () => adminApi.request<{ data: WalletPaymentException[] }>(`/admin/riders/${riderProfileId}/wallet/payment-exceptions`),
    enabled: riderProfileId.length > 0,
  });
  const activity = useQuery({
    queryKey: ['rider-activity', riderProfileId, activityPage],
    queryFn: () => adminApi.request<Page<RiderActivityRow>>(`/admin/riders/${riderProfileId}/activity?page=${activityPage}&limit=20`),
    enabled: riderProfileId.length > 0,
  });
  const reviews = useQuery({
    queryKey: ['rider-licence-reviews', riderProfileId, reviewPage],
    queryFn: () => adminApi.request<Page<RiderLicenceReview>>(`/admin/riders/${riderProfileId}/licence-reviews?page=${reviewPage}&limit=20`),
    enabled: riderProfileId.length > 0,
  });
  const approvalAudits = useQuery({
    queryKey: ['rider-approval-audits', riderProfileId, approvalPage],
    queryFn: () => adminApi.request<Page<RiderApprovalAudit>>(`/admin/riders/${riderProfileId}/approval-audits?page=${approvalPage}&limit=20`),
    enabled: riderProfileId.length > 0,
  });
  const motorcycleReviews = useQuery({
    queryKey: ['rider-motorcycle-reviews', riderProfileId, motorcycleReviewPage],
    queryFn: () => adminApi.request<Page<RiderMotorcycleReview>>(`/admin/riders/${riderProfileId}/motorcycle-reviews?page=${motorcycleReviewPage}&limit=20`),
    enabled: riderProfileId.length > 0,
  });

  const action = useMutation({
    mutationFn: async (next: Exclude<Confirm, null>) => {
      if (next.kind === 'licence-verify' || next.kind === 'licence-reject') {
        const imageId = rider.data?.licenceImage?.id;
        if (!imageId) {
          throw new Error('No stored licence image is waiting for review.');
        }
        const body = next.kind === 'licence-verify'
          ? { decision: 'VERIFY', licenceImageId: imageId, licenceNumber: next.licenceNumber, licenceClass: next.licenceClass }
          : { decision: 'REJECT', licenceImageId: imageId, rejectionReason: next.reason };
        return adminApi.request(`/admin/riders/${riderProfileId}/licence-verification`, { method: 'POST', body });
      }
      if (next.kind === 'reactivate' || next.kind === 'suspend') {
        return adminApi.request(`/admin/riders/${riderProfileId}/approval`, {
          method: 'POST',
          body: { decision: next.kind === 'reactivate' ? 'REACTIVATE' : 'SUSPEND' },
        });
      }
      return adminApi.request(`/admin/motorcycles/${next.id}/verification`, {
        method: 'POST',
        body: { decision: next.decision },
      });
    },
    onSuccess: async () => {
      setSuccess('Saved.');
      setConfirm(null);
      await queryClient.invalidateQueries({ queryKey: ['rider', riderProfileId] });
    },
  });

  const limit = useMutation({
    mutationFn: (body: { borrowingLimit: string | null }) => adminApi.request<RiderWalletSummary>(`/admin/riders/${riderProfileId}/wallet/negative-limit`, {
      method: 'PUT',
      body,
    }),
    onSuccess: async (result) => {
      setLimitDraft(null);
      setLimitAmount('');
      setSuccess('Negative wallet limit saved.');
      queryClient.setQueryData(['rider-wallet', riderProfileId], (current: RiderWalletSummary | undefined) => ({
        ...result,
        zig: result.zig ?? current?.zig,
      }));
    },
  });

  const payment = useMutation({
    mutationFn: (draft: TopUpDraft) => recordTopUp(riderProfileId, draft),
    onSuccess: (result) => {
      setTopUp(null);
      setReceived(false);
      setTopUpResult(result);
      setSuccess(result.replayed ? 'This payment was already recorded.' : 'Top-up recorded.');
    },
  });

  if (rider.isLoading) return <Loading label="Loading the rider" />;
  if (rider.error) return <ErrorNote>{textOf(rider.error)}</ErrorNote>;
  if (!rider.data) return <ErrorNote>Rider not found.</ErrorNote>;
  const person = rider.data;
  const canReviewLicence = person.verificationStatus === 'PENDING' && person.licenceImage;

  return (
    <div className="stack rider-detail-page">
      <div className="page-head">
        <div>
          <p className="eyebrow">Rider</p>
          <div className="rider-title-row">
            <h1>{person.fullName}</h1>
            <span className={`pill${person.availability === 'AVAILABLE' ? ' good' : ''}`}>
              {person.availability === 'AVAILABLE' ? 'Available' : 'Not available'}
            </span>
          </div>
          <p className="muted">{person.phone}{person.email ? ` · ${person.email}` : ''}</p>
        </div>
      </div>
      {success ? <SuccessNote>{success}</SuccessNote> : null}
      {formError || action.error ? <ErrorNote>{formError ?? textOf(action.error)}</ErrorNote> : null}
      <div className="settings-tabs" role="tablist" aria-label="Rider details">
        {RIDER_TABS.map(([id, title], index) => (
          <button
            key={id}
            id={`rider-tab-${id}`}
            className="settings-tab"
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`rider-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === 'ArrowRight') next = (index + 1) % RIDER_TABS.length;
              else if (event.key === 'ArrowLeft') next = (index + RIDER_TABS.length - 1) % RIDER_TABS.length;
              else if (event.key === 'Home') next = 0;
              else if (event.key === 'End') next = RIDER_TABS.length - 1;
              else return;
              event.preventDefault();
              const nextId = RIDER_TABS[next][0];
              setTab(nextId);
              document.getElementById(`rider-tab-${nextId}`)?.focus();
            }}
          >
            {title}
          </button>
        ))}
      </div>
      <div className="stack" role="tabpanel" id="rider-panel-profile" aria-labelledby="rider-tab-profile" hidden={tab !== 'profile'} tabIndex={0}>
        <section className="panel">
          <div className="rider-title-row">
            <h2>Driving licence</h2>
            <Status value={person.verificationStatus} />
          </div>
          {person.licenceNumber || person.verifiedAt ? (
            <DetailFields>
              {person.licenceNumber ? <>
                <DetailField label="Licence number">{person.licenceNumber}</DetailField>
                <DetailField label="Licence class">{person.licenceClass ?? '—'}</DetailField>
              </> : null}
              {person.verifiedAt ? <DetailField label="Verified at">{when(person.verifiedAt)}</DetailField> : null}
            </DetailFields>
          ) : null}
          {!person.licenceNumber ? <p className="muted">No verified licence number is on file.</p> : null}
          <LicenceImage riderProfileId={person.riderProfileId} imageId={person.licenceImage?.id ?? null} />
          {canReviewLicence ? (
            <div className="stack">
              <label>Licence number
                <input value={licenceNumber} onChange={(event) => setLicenceNumber(event.target.value)} />
              </label>
              <label>Licence class
                <input value={licenceClass} onChange={(event) => setLicenceClass(event.target.value)} />
              </label>
              <label>Rejection reason
                <textarea value={reason} onChange={(event) => setReason(event.target.value)} />
              </label>
              <div className="actions">
                <button className="button" type="button" onClick={() => {
                  setFormError(null);
                  if (!licenceNumber.trim() || !licenceClass.trim()) {
                    setFormError('Enter the licence number and class.');
                    return;
                  }
                  setConfirm({ kind: 'licence-verify', licenceNumber: licenceNumber.trim(), licenceClass: licenceClass.trim() });
                }}>Verify licence</button>
                <button className="button-danger" type="button" onClick={() => {
                  setFormError(null);
                  if (!reason.trim()) {
                    setFormError('Enter the reason for rejecting the licence.');
                    return;
                  }
                  setConfirm({ kind: 'licence-reject', reason: reason.trim() });
                }}>Reject licence</button>
              </div>
            </div>
          ) : <p className="note">Licence review is available when a stored image is pending.</p>}
        </section>
        <HistoryPanel
          title="Licence verification history"
          note="Decisions already recorded for this rider. Licence images stay on the review form above and are not duplicated here."
          loading={reviews.isLoading}
          error={reviews.error}
          empty={reviews.data?.data.length === 0}
          emptyText="No licence verification decisions are recorded."
          pagination={reviews.data?.pagination}
          onPage={setReviewPage}
        >
          {reviews.data && reviews.data.data.length > 0 ? (
            <table>
              <thead>
                <tr><th>When</th><th>Decision</th><th>Administrator</th></tr>
              </thead>
              <tbody>
                {reviews.data.data.map((row) => (
                  <tr key={row.id}>
                    <td>{when(row.createdAt)}</td>
                    <td><Status value={row.decision === 'VERIFY' ? 'VERIFIED' : row.decision === 'REJECT' ? 'REJECTED' : row.decision} /></td>
                    <td>{row.reviewerName?.trim() || 'Name unavailable'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </HistoryPanel>
      </div>
      <div className="stack" role="tabpanel" id="rider-panel-account" aria-labelledby="rider-tab-account" hidden={tab !== 'account'} tabIndex={0}>
        <section className="panel">
          <h2>Account status</h2>
          <DetailFields>
            <DetailField label="Account approval"><Status value={person.approvalStatus === 'REJECTED' ? 'NOT_APPROVED' : person.approvalStatus} /></DetailField>
            <DetailField label="Driving licence"><Status value={person.verificationStatus} /></DetailField>
            <DetailField label="Availability"><Status value={person.availability} /></DetailField>
            <DetailField label="Account"><Status value={person.accountStatus} /></DetailField>
          </DetailFields>
        </section>
        <section className="panel">
          <h2>Account access</h2>
          <p className="muted">The account is approved when the driving licence and a motorcycle are both approved. A rejection leaves the account not approved. Suspension and reactivation stay separate from those reviews.</p>
          <div className="actions">
            {person.approvalStatus === 'SUSPENDED' ? (
              <button className="button" type="button" onClick={() => setConfirm({ kind: 'reactivate' })}>Reactivate rider</button>
            ) : null}
            {person.approvalStatus === 'APPROVED' ? (
              <button className="button-danger" type="button" onClick={() => setConfirm({ kind: 'suspend' })}>Suspend rider</button>
            ) : null}
          </div>
        </section>
        <HistoryPanel
          title="Approval history"
          note="Approval, suspension, reactivation, and later account-status changes for this rider. Passwords and session tokens are not stored."
          loading={approvalAudits.isLoading}
          error={approvalAudits.error}
          empty={approvalAudits.data?.data.length === 0}
          emptyText="No approval decisions are recorded."
          pagination={approvalAudits.data?.pagination}
          onPage={setApprovalPage}
        >
          {approvalAudits.data && approvalAudits.data.data.length > 0 ? (
            <table>
              <thead>
                <tr><th>When</th><th>Action</th><th>Actor</th><th>From</th><th>To</th></tr>
              </thead>
              <tbody>
                {approvalAudits.data.data.map((row) => (
                  <tr key={row.id}>
                    <td>{when(row.createdAt)}</td>
                    <td><Status value={row.action} /></td>
                    <td>{row.actorName?.trim() || 'Name unavailable'}</td>
                    <td>{label(row.previousApprovalStatus)}</td>
                    <td>{label(row.newApprovalStatus)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </HistoryPanel>
      </div>
      <div className="stack" role="tabpanel" id="rider-panel-wallet" aria-labelledby="rider-tab-wallet" hidden={tab !== 'wallet'} tabIndex={0}>
        <section className="panel">
          <div className="wallet-section-head">
            <h2>{walletCurrency === 'USD' ? 'Negative wallet limit' : 'ZiG wallet'}</h2>
            <div className="wallet-currency-switch" role="radiogroup" aria-label="Wallet currency">
              <label>
                <input type="radio" name="rider-wallet-currency" checked={walletCurrency === 'USD'} onChange={() => { setWalletCurrency('USD'); setFormError(null); }} />
                <span>USD</span>
              </label>
              <label>
                <input type="radio" name="rider-wallet-currency" checked={walletCurrency === 'ZWG'} onChange={() => { setWalletCurrency('ZWG'); setFormError(null); }} />
                <span>ZiG</span>
              </label>
            </div>
          </div>
          {walletCurrency === 'USD' ? <p className="muted">Platform fees can be deducted while the balance is below zero. Saving a limit does not change the wallet balance or open reservations.</p> : null}
          {wallet.isLoading ? <Loading label="Loading the wallet" /> : null}
          {wallet.error ? <ErrorNote>{textOf(wallet.error)}</ErrorNote> : null}
          {wallet.data ? (
            <div className="stack">
              <p className={wallet.data.newDeliveriesRestricted ? 'error' : 'note'} role="status">
                {wallet.data.newDeliveriesRestricted
                  ? 'Restricted from accepting new deliveries. The server reports the restriction and does not store a separate reason.'
                  : 'Not restricted from accepting new deliveries.'}
              </p>
              {walletCurrency === 'USD' ? (
                <DetailFields>
                  <DetailField label="Balance" valueClassName={wallet.data.balance.trim().startsWith('-') ? 'error' : undefined}>{wallet.data.currency} {wallet.data.balance}</DetailField>
                  <DetailField label="Negative borrowing limit">{wallet.data.currency} {wallet.data.borrowingLimit}</DetailField>
                  <DetailField label="Limit source">{limitSource(wallet.data.borrowingLimitSource)}</DetailField>
                  <DetailField label="Reserved fees">{wallet.data.currency} {wallet.data.reservedFees}</DetailField>
                  <DetailField label="Available capacity">{wallet.data.currency} {wallet.data.availableCapacity}</DetailField>
                  <DetailField label="Promotional credit">{wallet.data.currency} {wallet.data.promotionalBalance}</DetailField>
                  <DetailField label="Available promotional credit">{wallet.data.currency} {wallet.data.availablePromotionalCredit}</DetailField>
                </DetailFields>
              ) : (
                <DetailFields>
                  <DetailField label="Prepaid balance">ZiG {wallet.data.zig?.balance ?? '0.00'}</DetailField>
                  <DetailField label="Promotional credit">ZiG {wallet.data.zig?.promotionalBalance ?? '0.00'}</DetailField>
                  <DetailField label="Reserved fees">ZiG {wallet.data.zig?.reservedFees ?? '0.00'}</DetailField>
                  <DetailField label="Available capacity">ZiG {wallet.data.zig?.availableCapacity ?? '0.00'}</DetailField>
                </DetailFields>
              )}
              {walletCurrency === 'USD' ? (<>
                <label>Custom limit (USD)
                  <input value={limitAmount} onChange={(event) => setLimitAmount(event.target.value)} placeholder="1.00" />
                </label>
                <div className="actions wallet-actions">
                  <button className="button-secondary" type="button" disabled={limit.isPending || wallet.data.borrowingLimitSource !== 'OVERRIDE'} onClick={() => {
                    setFormError(null);
                    setLimitDraft({ borrowingLimit: null });
                  }}>Use the global default</button>
                  <button className="button" type="button" disabled={limit.isPending} onClick={() => {
                    setFormError(null);
                    const parsed = moneyValue(limitAmount, true);
                    if (!parsed) {
                      setFormError('Enter the limit with up to two decimal places. Zero is allowed.');
                      return;
                    }
                    setLimitDraft({ borrowingLimit: parsed });
                  }}>Review custom limit</button>
                </div>
              </>) : null}
            </div>
          ) : null}
        </section>
        {walletCurrency === 'USD' ? (<>
          <section className="panel">
            <h2>Manual top-up</h2>
            <p className="muted">Record a payment already received outside the app. This page does not calculate the wallet balance.</p>
            <label>Amount (USD)
              <input value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="10.00" />
            </label>
            <label>Method
              <select value={method} onChange={(event) => setMethod(event.target.value as TopUpMethod)}>
                <option value="CASH">Cash</option>
                <option value="ECOCASH">EcoCash</option>
              </select>
            </label>
            {method === 'CASH' ? (
              <label>Cash receipt
                <input value={receipt} onChange={(event) => setReceipt(event.target.value)} />
              </label>
            ) : (
              <label>EcoCash reference
                <input value={reference} onChange={(event) => setReference(event.target.value)} />
              </label>
            )}
            <div className="actions wallet-actions">
              <button className="button" type="button" disabled={payment.isPending} onClick={() => {
                setFormError(null);
                const parsed = moneyValue(amount, false);
                if (!parsed) {
                  setFormError('Enter an amount greater than zero with up to two decimal places.');
                  return;
                }
                if (method === 'ECOCASH' && !reference.trim()) {
                  setFormError('Enter the EcoCash reference.');
                  return;
                }
                setTopUp({
                  idempotencyKey: newTopUpKey(),
                  amount: parsed,
                  method,
                  externalReceiptNumber: method === 'CASH' && receipt.trim() ? receipt.trim() : null,
                  ecocashReference: method === 'ECOCASH' ? reference.trim() : null,
                });
                setReceived(false);
              }}>Review top-up</button>
            </div>
            {topUpResult ? <p className="note">Recorded {topUpResult.currency} {topUpResult.amount}. Server balance {topUpResult.currency} {topUpResult.balance}.</p> : null}
          </section>
          <section className="panel">
            <h2>USD wallet history</h2>
            <p className="note">Ledger entries are read only. Amounts stay as the wallet recorded them.</p>
            {ledger.isLoading ? <Loading label="Loading wallet history" /> : null}
            {ledger.error ? <ErrorNote>{textOf(ledger.error)}</ErrorNote> : null}
            {ledger.data && ledger.data.transactions.length === 0 ? <Empty>No wallet entries are recorded.</Empty> : null}
            {ledger.data && ledger.data.transactions.length > 0 ? (
              <>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Amount</th>
                        <th>Currency</th>
                        <th>When</th>
                        <th>Administrator</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.data.transactions.map((entry) => (
                        <tr key={entry.id}>
                          <td>{label(entry.type)}</td>
                          <td>{entry.amount}</td>
                          <td>{entry.currency}</td>
                          <td>{when(entry.createdAt)}</td>
                          <td>{ledgerActor(entry)}</td>
                          <td>{ledgerReference(entry)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pager wallet-actions">
                  <button className="button-secondary" type="button" disabled={ledgerCursors.length <= 1} onClick={() => setLedgerCursors((current) => current.slice(0, -1))}>Previous</button>
                  <span>Page {ledgerCursors.length}</span>
                  <button className="button-secondary" type="button" disabled={!ledger.data.nextCursor} onClick={() => {
                    const next = ledger.data?.nextCursor;
                    if (next) setLedgerCursors((current) => [...current, next]);
                  }}>Next</button>
                </div>
              </>
            ) : null}
          </section>
        </>) : (
          <section className="panel">
            <h2>ZiG wallet history</h2>
            <p className="note">ZiG entries stay separate from the USD ledger.</p>
            {zigLedger.isLoading ? <Loading label="Loading ZiG wallet history" /> : null}
            {zigLedger.error ? <ErrorNote>{textOf(zigLedger.error)}</ErrorNote> : null}
            {zigLedger.data && zigLedger.data.transactions.length === 0 ? <Empty>No ZiG wallet entries are recorded.</Empty> : null}
            {zigLedger.data && zigLedger.data.transactions.length > 0 ? (
              <>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr><th>Type</th><th>Amount</th><th>Currency</th><th>When</th><th>Administrator</th><th>Reference</th></tr>
                    </thead>
                    <tbody>
                      {zigLedger.data.transactions.map((entry) => (
                        <tr key={entry.id}>
                          <td>{label(entry.type)}</td>
                          <td>{entry.amount}</td>
                          <td>{entry.currency}</td>
                          <td>{when(entry.createdAt)}</td>
                          <td>{ledgerActor(entry)}</td>
                          <td>{ledgerReference(entry)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pager wallet-actions">
                  <button className="button-secondary" type="button" disabled={zigCursors.length <= 1} onClick={() => setZigCursors((current) => current.slice(0, -1))}>Previous ZiG</button>
                  <span>ZiG page {zigCursors.length}</span>
                  <button className="button-secondary" type="button" disabled={!zigLedger.data.nextCursor} onClick={() => {
                    const next = zigLedger.data?.nextCursor;
                    if (next) setZigCursors((current) => [...current, next]);
                  }}>Next ZiG</button>
                </div>
              </>
            ) : null}
          </section>
        )}
        <section className="panel">
          <h2>Payment exceptions</h2>
          <p className="note">These records are read only. Opening them does not change a wallet balance.</p>
          {exceptions.isLoading ? <Loading label="Loading payment exceptions" /> : null}
          {exceptions.error ? <ErrorNote>{textOf(exceptions.error)}</ErrorNote> : null}
          {exceptions.data && exceptions.data.data.length === 0 ? <Empty>No payment exceptions are recorded.</Empty> : null}
          {exceptions.data && exceptions.data.data.length > 0 ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr><th>Rider</th><th>Reference</th><th>Currency</th><th>Amount</th><th>Code</th><th>USD balance</th><th>When</th></tr>
                </thead>
                <tbody>
                  {exceptions.data.data.map((row) => (
                    <tr key={row.id}>
                      <td>{row.riderName ?? row.riderProfileId}</td>
                      <td>{row.paymentReference}</td>
                      <td>{row.currency}</td>
                      <td>{row.amount}</td>
                      <td>{row.code}</td>
                      <td>{row.usdBalance}</td>
                      <td>{when(row.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      </div>
      <div className="stack" role="tabpanel" id="rider-panel-deliveries" aria-labelledby="rider-tab-deliveries" hidden={tab !== 'deliveries'} tabIndex={0}>
        <HistoryPanel
          title="Delivery and assignment history"
          note="Accepted offers and later assignment states from existing delivery records. This page does not change delivery status."
          loading={activity.isLoading}
          error={activity.error}
          empty={activity.data?.data.length === 0}
          emptyText="No deliveries or offers are recorded for this rider."
          pagination={activity.data?.pagination}
          onPage={setActivityPage}
        >
          {activity.data && activity.data.data.length > 0 ? (
            <table>
              <thead>
                <tr><th>When</th><th>Delivery</th><th>Assignment</th><th>Route</th><th>Accepted bid</th></tr>
              </thead>
              <tbody>
                {activity.data.data.map((row) => (
                  <ClickableTableRow key={row.assignmentId} to={`/deliveries/${row.deliveryId}`}>
                    <td>{when(row.createdAt)}</td>
                    <td><Link to={`/deliveries/${row.deliveryId}`}>{label(row.deliveryStatus)}</Link></td>
                    <td><Status value={row.assignmentStatus} /></td>
                    <td>{row.pickupAddress} → {row.dropoffAddress}</td>
                    <td>{row.acceptedBidAmount ? deliveryMoney(row.currency, row.acceptedBidAmount) : '—'}</td>
                  </ClickableTableRow>
                ))}
              </tbody>
            </table>
          ) : null}
        </HistoryPanel>
      </div>
      <div className="stack" role="tabpanel" id="rider-panel-motorcycles" aria-labelledby="rider-tab-motorcycles" hidden={tab !== 'motorcycles'} tabIndex={0}>
        <section className="panel">
          <h2>Motorcycles</h2>
          <p className="muted">Motorcycle documents and photographs are not stored. Review uses the registration, make, model, and colour.</p>
          {person.motorcycles.length === 0 ? <p className="note">No motorcycles are registered.</p> : (
            <ul className="cards" style={{ display: 'grid' }}>
              {person.motorcycles.map((bike) => (
                <li key={bike.id}><article>
                  <div className="rider-title-row">
                    <strong>{bike.registrationNumber}</strong>
                    {bike.isActive ? <Status value="ACTIVE" /> : null}
                  </div>
                  <DetailFields>
                    <DetailField label="Make">{formatMotorcycleText(bike.make)}</DetailField>
                    <DetailField label="Model">{formatMotorcycleText(bike.model)}</DetailField>
                    <DetailField label="Colour">{formatMotorcycleText(bike.colour)}</DetailField>
                  </DetailFields>
                  <div className="actions">
                    {bike.verificationStatus === 'PENDING' ? (
                      <>
                        <button className="button" type="button" onClick={() => setConfirm({ kind: 'motorcycle', id: bike.id, decision: 'VERIFY', label: bike.registrationNumber })}>Verify</button>
                        <button className="button-danger" type="button" onClick={() => setConfirm({ kind: 'motorcycle', id: bike.id, decision: 'REJECT', label: bike.registrationNumber })}>Reject</button>
                      </>
                    ) : null}
                    {bike.verificationStatus === 'VERIFIED' ? (
                      <button className="button-danger" type="button" onClick={() => setConfirm({ kind: 'motorcycle', id: bike.id, decision: 'REVOKE', label: bike.registrationNumber })}>Revoke</button>
                    ) : null}
                  </div>
                </article></li>
              ))}
            </ul>
          )}
        </section>
        <HistoryPanel
          title="Motorcycle verification history"
          note="Verify, reject, and revoke decisions stay here after a rider edits a rejected motorcycle. Documents and photographs are not stored."
          loading={motorcycleReviews.isLoading}
          error={motorcycleReviews.error}
          empty={motorcycleReviews.data?.data.length === 0}
          emptyText="No motorcycle verification decisions are recorded."
          pagination={motorcycleReviews.data?.pagination}
          onPage={setMotorcycleReviewPage}
        >
          {motorcycleReviews.data && motorcycleReviews.data.data.length > 0 ? (
            <table>
              <thead>
                <tr><th>When</th><th>Motorcycle</th><th>Decision</th><th>Administrator</th><th>From</th><th>To</th></tr>
              </thead>
              <tbody>
                {motorcycleReviews.data.data.map((row) => (
                  <tr key={row.id}>
                    <td>{when(row.createdAt)}</td>
                    <td>{row.registrationNumber}</td>
                    <td><Status value={row.decision === 'VERIFY' ? 'VERIFIED' : row.decision === 'REJECT' ? 'REJECTED' : row.decision === 'REVOKE' ? 'REVOKED' : row.decision} /></td>
                    <td>{row.reviewerName?.trim() || 'Name unavailable'}</td>
                    <td>{label(row.previousVerificationStatus)}</td>
                    <td>{label(row.newVerificationStatus)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </HistoryPanel>
      </div>
      {confirm ? (
        <Dialog
          title={confirm.kind === 'suspend' || confirm.kind === 'licence-reject' || (confirm.kind === 'motorcycle' && confirm.decision !== 'VERIFY') ? 'Confirm this decision' : 'Confirm'}
          danger={confirm.kind === 'suspend' || confirm.kind === 'licence-reject' || (confirm.kind === 'motorcycle' && confirm.decision !== 'VERIFY')}
          busy={action.isPending}
          confirmLabel="Confirm"
          onClose={() => { if (!action.isPending) setConfirm(null); }}
          onConfirm={() => action.mutate(confirm)}
        >
          <p>{confirmText(confirm, person.fullName)}</p>
          {action.error ? <ErrorNote>{textOf(action.error)}</ErrorNote> : null}
        </Dialog>
      ) : null}
      {limitDraft ? (
        <Dialog
          title="Save negative wallet limit"
          busy={limit.isPending}
          confirmLabel="Save limit"
          onClose={() => { if (!limit.isPending) setLimitDraft(null); }}
          onConfirm={() => limit.mutate(limitDraft)}
        >
          <p>
            {limitDraft.borrowingLimit === null
              ? `Use the global default for this rider. The balance stays ${wallet.data?.currency ?? 'USD'} ${wallet.data?.balance ?? ''}.`
              : `Set this rider's negative wallet limit to USD ${limitDraft.borrowingLimit}. The balance stays ${wallet.data?.currency ?? 'USD'} ${wallet.data?.balance ?? ''}.`}
          </p>
          {limit.error ? <ErrorNote>{textOf(limit.error)}</ErrorNote> : null}
        </Dialog>
      ) : null}
      {topUp ? (
        <Dialog
          title="Confirm top-up"
          busy={payment.isPending}
          confirmDisabled={!received}
          confirmLabel={payment.error ? 'Try the same payment again' : 'Record payment'}
          onClose={() => { if (!payment.isPending) setTopUp(null); }}
          onConfirm={() => payment.mutate(topUp)}
        >
          <DetailFields>
            <DetailField label="Rider">{person.fullName}</DetailField>
            <DetailField label="Phone">{person.phone}</DetailField>
            <DetailField label="Amount">USD {topUp.amount}</DetailField>
            <DetailField label="Method">{label(topUp.method)}</DetailField>
            {topUp.ecocashReference ? <DetailField label="EcoCash reference">{topUp.ecocashReference}</DetailField> : null}
            {topUp.externalReceiptNumber ? <DetailField label="Cash receipt">{topUp.externalReceiptNumber}</DetailField> : null}
          </DetailFields>
          <label className="check">
            <input type="checkbox" checked={received} onChange={(event) => setReceived(event.target.checked)} />
            <span>I confirm this payment was received.</span>
          </label>
          {payment.error ? <ErrorNote>{textOf(payment.error)} The same payment can be tried again without creating a second credit.</ErrorNote> : null}
          {payment.error ? (
            <button className="button-secondary" type="button" onClick={() => { setTopUp(null); payment.reset(); }}>
              This is a different payment
            </button>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}

function HistoryPanel({
  title,
  note,
  loading,
  error,
  empty,
  emptyText,
  pagination,
  onPage,
  children,
}: {
  title: string;
  note: string;
  loading: boolean;
  error: unknown;
  empty?: boolean;
  emptyText: string;
  pagination?: { page: number; totalPages: number };
  onPage: (page: number) => void;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      <p className="muted">{note}</p>
      {loading ? <Loading label={`Loading ${title.toLowerCase()}`} /> : null}
      {error ? <ErrorNote>{textOf(error)}</ErrorNote> : null}
      {empty ? <Empty>{emptyText}</Empty> : null}
      {children ? <div className="table-scroll">{children}</div> : null}
      {pagination && pagination.totalPages > 1 ? (
        <Pager page={pagination.page} totalPages={pagination.totalPages} onPage={onPage} />
      ) : null}
    </section>
  );
}

function ledgerActor(entry: WalletTransaction): string {
  if (entry.actorType === 'SYSTEM') return 'System';
  return entry.actorName?.trim() || entry.confirmedByName?.trim() || 'Name unavailable';
}

function ledgerReference(entry: WalletTransaction): string {
  const parts: string[] = [];
  if (entry.reason) parts.push(entry.reason);
  if (entry.payment?.ecocashReference) parts.push(`EcoCash ${entry.payment.ecocashReference}`);
  if (entry.payment?.externalReceiptNumber) parts.push(`Receipt ${entry.payment.externalReceiptNumber}`);
  if (entry.payment?.internalReceiptId) parts.push(`Receipt ${entry.payment.internalReceiptId}`);
  if (entry.payment && parts.length === 0) parts.push(label(entry.payment.method));
  return parts.join(' · ') || '—';
}

function limitSource(source: string): string {
  return source === 'OVERRIDE' ? 'Account-specific limit' : 'Standard limit';
}

function confirmText(confirm: Exclude<Confirm, null>, name: string): string {
  if (confirm.kind === 'reactivate') return `Reactivate ${name}? The account status will follow the current licence and motorcycle results.`;
  if (confirm.kind === 'suspend') return `Suspend ${name}? The server will refuse this during an accepted delivery.`;
  if (confirm.kind === 'licence-verify') return `Verify licence ${confirm.licenceNumber}, class ${confirm.licenceClass}?`;
  if (confirm.kind === 'licence-reject') return `Reject the licence? Reason: ${confirm.reason}`;
  return `${label(confirm.decision)} motorcycle ${confirm.label}?`;
}

function LicenceImage({ riderProfileId, imageId }: { riderProfileId: string; imageId: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!imageId) return;
    let url: string | null = null;
    let live = true;
    adminApi.requestBlob(`/admin/riders/${riderProfileId}/licence-image`).then((blob) => {
      if (!live) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    }).catch((caught: unknown) => {
      if (live) setError(textOf(caught));
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [imageId, riderProfileId]);
  if (!imageId) return null;
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!src) return <Loading label="Loading the licence image" />;
  return <img className="licence-image" src={src} alt="Driving licence submitted by the rider" />;
}
