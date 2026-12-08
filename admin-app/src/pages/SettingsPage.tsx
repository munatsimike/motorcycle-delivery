import { DetailField, DetailFields } from '../DetailFields';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../lib/client';
import { when } from '../lib/labels';
import { exchangeRateValue, moneyValue } from '../lib/money';
import type {
  BorrowingLimitAudit,
  ExchangeRate,
  ExchangeRateAudit,
  Page,
  RiderRow,
  V2CommissionAudit,
  V2CommissionRate,
  WalletConfig,
  WalletConfigAudit,
  DispatchConfig,
  DispatchConfigAudit,
} from '../lib/types';
import { dispatchPreviewKilometres, formatDispatchKilometres, wholeDispatchKilometres } from '../lib/dispatch-radius';
import { basisPointsFromCommissionPercentage } from '../lib/v2-commission';
import { ClickableTableRow, Dialog, Empty, ErrorNote, Loading, Pager, SuccessNote, textOf } from '../ui';
import { ClassPricingPanel } from './ClassPricingPanel';

type Draft =
  | { kind: 'wallet'; welcomeBonus: string; defaultBorrowingLimit: string; platformFee: string }
  | { kind: 'dispatch'; currentKilometres: number; proposedKilometres: number; expectedConfigVersion: number }
  | { kind: 'v2-commission'; percentage: string }
  | { kind: 'exchange-rate'; zigPerUsd: string }
  | null;

type SettingsTab = 'wallet' | 'pricing' | 'dispatch' | 'commission' | 'exchange';

const SETTINGS_TABS = [
  ['wallet', 'Wallet'],
  ['pricing', 'Pricing'],
  ['dispatch', 'Dispatch'],
  ['commission', 'Commission'],
  ['exchange', 'Exchange rate'],
] as const;

const DISPATCH_RADIUS_INVALID = 'Enter a maximum pickup radius from 1 to 30 kilometres';

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<SettingsTab>('wallet');
  const [draft, setDraft] = useState<Draft>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (next: Exclude<Draft, null>) => {
      if (next.kind === 'wallet') {
        return adminApi.request('/admin/wallet-config', {
          method: 'PUT',
          body: {
            currency: 'USD',
            welcomeBonus: next.welcomeBonus,
            defaultBorrowingLimit: next.defaultBorrowingLimit,
            platformFee: next.platformFee,
          },
        });
      }
      if (next.kind === 'dispatch') {
        return adminApi.request('/admin/dispatch-config', {
          method: 'PUT',
          body: {
            maximumRadiusKilometres: next.proposedKilometres,
            expectedConfigVersion: next.expectedConfigVersion,
          },
        });
      }
      if (next.kind === 'v2-commission') {
        return adminApi.request('/admin/v2-commission-rate', { method: 'POST', body: { percentage: next.percentage } });
      }
      return adminApi.request('/admin/exchange-rate', { method: 'POST', body: { zigPerUsd: next.zigPerUsd } });
    },
    onSuccess: async () => {
      setDraft(null);
      setSuccess('Saved.');
      await queryClient.invalidateQueries({ queryKey: ['wallet-config'] });
      await queryClient.invalidateQueries({ queryKey: ['dispatch-config'] });
      await queryClient.invalidateQueries({ queryKey: ['dispatch-config-audits'] });
      await queryClient.invalidateQueries({ queryKey: ['v2-commission'] });
      await queryClient.invalidateQueries({ queryKey: ['v2-commission-audits'] });
      await queryClient.invalidateQueries({ queryKey: ['exchange-rate'] });
      await queryClient.invalidateQueries({ queryKey: ['exchange-rate-audits'] });
    },
  });

  return (
    <div className="stack settings-page">
      <header className="settings-heading">
        <p className="eyebrow">Platform</p>
        <h1>Settings</h1>
        <p className="muted">Manage wallet rules, delivery pricing, rider dispatch, commission and exchange rates.</p>
      </header>
      <div className="settings-tabs" role="tablist" aria-label="Settings">
        {SETTINGS_TABS.map(([id, title]) => (
          <button
            key={id}
            id={`settings-tab-${id}`}
            className="settings-tab"
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`settings-panel-${id}`}
            onClick={() => {
              setTab(id);
              setError(null);
              setSuccess(null);
            }}
          >
            {title}
          </button>
        ))}
      </div>
      {success ? <SuccessNote>{success}</SuccessNote> : null}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <div role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`}>
        {tab === 'wallet' ? <WalletSettings setError={setError} setDraft={setDraft} /> : null}
        {tab === 'pricing' ? <PricingSettings /> : null}
        {tab === 'dispatch' ? <DispatchSettings setError={setError} setDraft={setDraft} /> : null}
        {tab === 'commission' ? <CommissionSettings setError={setError} setDraft={setDraft} /> : null}
        {tab === 'exchange' ? <ExchangeSettings setError={setError} setDraft={setDraft} /> : null}
      </div>
      {draft ? (
        <Dialog
          title={draft.kind === 'wallet' ? 'Save wallet settings?' : draft.kind === 'dispatch' ? 'Publish dispatch settings?' : draft.kind === 'v2-commission' ? 'Publish commission rate?' : 'Publish exchange rate?'}
          busy={save.isPending}
          confirmLabel={draft.kind === 'wallet' ? 'Save settings' : draft.kind === 'dispatch' ? 'Publish settings' : 'Publish rate'}
          onClose={() => { if (!save.isPending) { setDraft(null); save.reset(); } }}
          onConfirm={() => { if (!save.isPending) save.mutate(draft); }}
        >
          <DraftSummary draft={draft} />
          {save.error ? <ErrorNote>{textOf(save.error)}</ErrorNote> : null}
        </Dialog>
      ) : null}
    </div>
  );
}

function WalletSettings({ setError, setDraft }: { setError: (value: string | null) => void; setDraft: (value: Draft) => void }) {
  const wallet = useQuery({ queryKey: ['wallet-config'], queryFn: () => adminApi.request<WalletConfig>('/admin/wallet-config') });
  return (
    <div className="stack">
      <section className="panel">
        <h2>Wallet configuration</h2>
        <p className="muted">Set the default wallet amounts for riders. Review the values before saving.</p>
        {wallet.isLoading ? <Loading label="Loading wallet configuration" /> : null}
        {wallet.error ? <ErrorNote>{textOf(wallet.error)}</ErrorNote> : null}
        {wallet.data ? (
          <MoneyForm
            key={wallet.data.configVersion}
            fields={[
              ['welcomeBonus', 'Welcome bonus', wallet.data.welcomeBonus],
              ['defaultBorrowingLimit', 'Default negative wallet limit', wallet.data.defaultBorrowingLimit],
              ['platformFee', 'Platform fee', wallet.data.platformFee],
            ]}
            version={`Version ${wallet.data.configVersion}`}
            onSubmit={(values) => {
              setError(null);
              const welcomeBonus = moneyValue(values.welcomeBonus, true);
              const defaultBorrowingLimit = moneyValue(values.defaultBorrowingLimit, true);
              const platformFee = moneyValue(values.platformFee, true);
              if (!welcomeBonus || !defaultBorrowingLimit || !platformFee) {
                setError('Enter wallet amounts with up to two decimal places. Zero is allowed.');
                return;
              }
              setDraft({ kind: 'wallet', welcomeBonus, defaultBorrowingLimit, platformFee });
            }}
          />
        ) : null}
      </section>
      <WalletConfigHistory />
      <BorrowingLimitHistory />
    </div>
  );
}

function PricingSettings() {
  const [section, setSection] = useState<'express' | 'flexible'>('express');
  return (
    <div className="stack">
      <section className="panel">
        <h2>Delivery pricing</h2>
        <div className="settings-tabs settings-subtabs" role="tablist" aria-label="Pricing sections">
          {([
            ['express', 'Express'],
            ['flexible', 'Flexible'],
          ] as const).map(([id, title]) => (
            <button
              key={id}
              id={`pricing-tab-${id}`}
              className="settings-tab"
              type="button"
              role="tab"
              aria-selected={section === id}
              aria-controls={`pricing-panel-${id}`}
              onClick={() => setSection(id)}
            >
              {title}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="pricing-panel-express" aria-labelledby="pricing-tab-express" hidden={section !== 'express'}>
          <ClassPricingPanel serviceClass="EXPRESS" />
        </div>
        <div role="tabpanel" id="pricing-panel-flexible" aria-labelledby="pricing-tab-flexible" hidden={section !== 'flexible'}>
          <ClassPricingPanel serviceClass="FLEXIBLE" />
        </div>
      </section>
    </div>
  );
}

function DispatchSettings({ setError, setDraft }: { setError: (value: string | null) => void; setDraft: (value: Draft) => void }) {
  const config = useQuery({ queryKey: ['dispatch-config'], queryFn: () => adminApi.request<DispatchConfig>('/admin/dispatch-config') });
  return (
    <div className="stack">
      <section className="panel">
        <h2>Rider dispatch</h2>
        {config.isLoading ? <Loading label="Loading dispatch settings" /> : null}
        {config.error ? <ErrorNote>{textOf(config.error)}</ErrorNote> : null}
        {config.data ? (
          <DispatchForm key={config.data.configVersion} config={config.data} setError={setError} setDraft={setDraft} />
        ) : null}
      </section>
      <DispatchHistory />
    </div>
  );
}

function DispatchForm({
  config,
  setError,
  setDraft,
}: {
  config: DispatchConfig;
  setError: (value: string | null) => void;
  setDraft: (value: Draft) => void;
}) {
  const [kilometres, setKilometres] = useState(String(config.maximumRadiusKilometres));
  const parsed = wholeDispatchKilometres(kilometres);
  const preview = dispatchPreviewKilometres(parsed ?? config.maximumRadiusKilometres);
  return (
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      setError(null);
      const proposed = wholeDispatchKilometres(kilometres);
      if (proposed === null) {
        setError(DISPATCH_RADIUS_INVALID);
        return;
      }
      setDraft({
        kind: 'dispatch',
        currentKilometres: config.maximumRadiusKilometres,
        proposedKilometres: proposed,
        expectedConfigVersion: config.configVersion,
      });
    }}>
      <DetailFields>
        <DetailField label="Version">{config.configVersion}</DetailField>
      </DetailFields>
      <div className="settings-fields settings-fields-single">
        <label>
          Maximum pickup radius (km)
          <input
            name="maximumRadiusKilometres"
            inputMode="numeric"
            value={kilometres}
            onChange={(event) => setKilometres(event.target.value)}
          />
        </label>
      </div>
      <p className="muted">Maximum distance from the pickup location within which riders can receive requests.</p>
      <p className="muted">Progressive search</p>
      <DetailFields>
        <DetailField label="Immediately">{formatDispatchKilometres(preview.immediately)}</DetailField>
        <DetailField label="After 20 seconds">{formatDispatchKilometres(preview.after20Seconds)}</DetailField>
        <DetailField label="After 40 seconds">{formatDispatchKilometres(preview.after40Seconds)}</DetailField>
      </DetailFields>
      <p className="muted">Changes apply to new searches and customer retries.</p>
      <div className="settings-form-actions"><button className="button" type="submit">Review dispatch settings</button></div>
    </form>
  );
}

function DispatchHistory() {
  const [page, setPage] = useState(1);
  const audits = useQuery({
    queryKey: ['dispatch-config-audits', page],
    queryFn: () => adminApi.request<Page<DispatchConfigAudit>>(`/admin/dispatch-config/audits?page=${page}&limit=20`),
  });
  return (
    <section className="panel">
      <h2>Dispatch configuration history</h2>
      {audits.isLoading ? <Loading label="Loading dispatch configuration history" /> : null}
      {audits.error ? <ErrorNote>{textOf(audits.error)}</ErrorNote> : null}
      {audits.data && audits.data.data.length === 0 ? <Empty>No dispatch configuration changes are recorded.</Empty> : null}
      {audits.data && audits.data.data.length > 0 ? (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable settings history">
            <table>
              <thead>
                <tr><th>Version</th><th>Previous radius</th><th>New radius</th><th>Changed by</th><th>Date and time</th></tr>
              </thead>
              <tbody>
                {audits.data.data.map((audit) => (
                  <tr key={audit.id}>
                    <td>{audit.configVersion}</td>
                    <td>{audit.previousMaximumRadiusKilometres === null ? 'None' : formatDispatchKilometres(audit.previousMaximumRadiusKilometres)}</td>
                    <td>{formatDispatchKilometres(audit.newMaximumRadiusKilometres)}</td>
                    <td>{audit.actorType === 'SYSTEM' || !audit.actorId ? 'System' : audit.actorName ?? 'Unavailable'}</td>
                    <td>{when(audit.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {audits.data.pagination.totalPages > 1 ? (
            <Pager page={audits.data.pagination.page} totalPages={audits.data.pagination.totalPages} onPage={setPage} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function CommissionSettings({ setError, setDraft }: { setError: (value: string | null) => void; setDraft: (value: Draft) => void }) {
  const v2Commission = useQuery({ queryKey: ['v2-commission'], queryFn: () => adminApi.request<V2CommissionRate>('/admin/v2-commission-rate') });
  return (
    <div className="stack">
      <section className="panel">
        <h2>V2 commission percentage</h2>
        <p className="muted">One percentage for every Express and Flexible delivery.</p>
        {v2Commission.isLoading ? <Loading label="Loading V2 commission" /> : null}
        {v2Commission.error ? <ErrorNote>{textOf(v2Commission.error)}</ErrorNote> : null}
        {v2Commission.data ? (
          <form key={v2Commission.data.configured ? v2Commission.data.rateVersion : 'unpublished'} className="stack" onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            const data = new FormData(event.currentTarget);
            const percentage = String(data.get('percentage') ?? '');
            const basisPoints = basisPointsFromCommissionPercentage(percentage);
            if (basisPoints === null) {
              setError('Enter a commission percentage from 0 to 100, with at most two decimal places.');
              return;
            }
            setDraft({ kind: 'v2-commission', percentage: percentage.trim().replace(/%$/, '') });
          }}>
            {v2Commission.data.configured ? (
              <DetailFields>
                <DetailField label="Current percentage">{v2Commission.data.percentage}%</DetailField>
                <DetailField label="Version">{v2Commission.data.rateVersion}</DetailField>
              </DetailFields>
            ) : (
              <p>No V2 commission percentage has been published.</p>
            )}
            <div className="settings-fields settings-fields-single">
              <label>Percentage<input name="percentage" inputMode="decimal" defaultValue={v2Commission.data.configured ? v2Commission.data.percentage : ''} /></label>
            </div>
            <div className="settings-form-actions"><button className="button" type="submit">Review commission</button></div>
          </form>
        ) : null}
      </section>
      <V2CommissionHistory />
    </div>
  );
}

function ExchangeSettings({ setError, setDraft }: { setError: (value: string | null) => void; setDraft: (value: Draft) => void }) {
  const exchangeRate = useQuery({ queryKey: ['exchange-rate'], queryFn: () => adminApi.request<ExchangeRate>('/admin/exchange-rate') });
  return (
    <div className="stack">
      <section className="panel">
        <h2>Exchange rate</h2>
        <p className="muted">Internal rate used to suggest a ZiG delivery price. 1 USD converts to this many ZiG. This is not a live market rate and does not change existing deliveries.</p>
        {exchangeRate.isLoading ? <Loading label="Loading exchange rate" /> : null}
        {exchangeRate.error ? <ErrorNote>{textOf(exchangeRate.error)}</ErrorNote> : null}
        {exchangeRate.data ? (
          <form key={exchangeRate.data.rateVersion} className="stack" onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            const zigPerUsd = exchangeRateValue(String(new FormData(event.currentTarget).get('zigPerUsd') ?? ''));
            if (!zigPerUsd) {
              setError('Enter a positive ZiG amount for 1 USD, with at most four decimal places.');
              return;
            }
            setDraft({ kind: 'exchange-rate', zigPerUsd });
          }}>
            <DetailFields>
              <DetailField label="Current rate">1 USD = {exchangeRate.data.zigPerUsd} ZiG</DetailField>
              <DetailField label="Version">{exchangeRate.data.rateVersion}</DetailField>
            </DetailFields>
            <div className="settings-fields settings-fields-single">
              <label>ZiG per 1 USD<input name="zigPerUsd" inputMode="decimal" defaultValue={exchangeRate.data.zigPerUsd} /></label>
            </div>
            <div className="settings-form-actions"><button className="button" type="submit">Review exchange rate</button></div>
          </form>
        ) : null}
      </section>
      <ExchangeRateHistory />
    </div>
  );
}

function WalletConfigHistory() {
  const [page, setPage] = useState(1);
  const audits = useQuery({
    queryKey: ['wallet-config-audits', page],
    queryFn: () => adminApi.request<Page<WalletConfigAudit>>(`/admin/wallet-config/audits?page=${page}&limit=20`),
  });
  return (
    <section className="panel">
      <h2>Wallet configuration history</h2>
      <p className="muted">Read-only welcome bonus, default negative wallet limit, and platform fee changes. This list does not change wallet balances.</p>
      {audits.isLoading ? <Loading label="Loading wallet configuration history" /> : null}
      {audits.error ? <ErrorNote>{textOf(audits.error)}</ErrorNote> : null}
      {audits.data && audits.data.data.length === 0 ? <Empty>No wallet configuration changes are recorded.</Empty> : null}
      {audits.data && audits.data.data.length > 0 ? (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable settings history">
            <table>
              <thead>
                <tr><th>When</th><th>Administrator</th><th>Welcome bonus</th><th>Default limit</th><th>Platform fee</th></tr>
              </thead>
              <tbody>
                {audits.data.data.map((audit) => (
                  <tr key={audit.id}>
                    <td>{when(audit.createdAt)}</td>
                    <td>{audit.actorType === 'SYSTEM' || !audit.actorId ? 'System' : audit.actorName ?? 'Unavailable'}</td>
                    <td>{audit.previousWelcomeBonus ?? 'None'} → {audit.newWelcomeBonus}</td>
                    <td>{audit.previousDefaultBorrowingLimit ?? 'None'} → {audit.newDefaultBorrowingLimit}</td>
                    <td>{audit.previousPlatformFee ?? 'None'} → {audit.newPlatformFee}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {audits.data.pagination.totalPages > 1 ? (
            <Pager page={audits.data.pagination.page} totalPages={audits.data.pagination.totalPages} onPage={setPage} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function BorrowingLimitHistory() {
  const [page, setPage] = useState(1);
  const [riderProfileId, setRiderProfileId] = useState('');
  const query = new URLSearchParams({ page: String(page), limit: '20' });
  if (riderProfileId) query.set('riderProfileId', riderProfileId);
  const audits = useQuery({
    queryKey: ['borrowing-limit-audits', page, riderProfileId],
    queryFn: () => adminApi.request<Page<BorrowingLimitAudit>>(`/admin/wallet-borrowing-limit-audits?${query.toString()}`),
  });
  return (
    <section className="panel">
      <h2>Negative wallet limit history</h2>
      <p className="muted">Read-only changes to rider-specific negative wallet limits. Saving a limit still happens on the rider page.</p>
      <RiderNameSelect onSelect={(riderProfileId) => {
        setPage(1);
        setRiderProfileId(riderProfileId);
      }} />
      {audits.isLoading ? <Loading label="Loading negative wallet limit history" /> : null}
      {audits.error ? <ErrorNote>{textOf(audits.error)}</ErrorNote> : null}
      {audits.data && audits.data.data.length === 0 ? <Empty>No negative wallet limit changes are recorded.</Empty> : null}
      {audits.data && audits.data.data.length > 0 ? (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable settings history">
            <table>
              <thead>
                <tr><th>When</th><th>Rider</th><th>Administrator</th><th>Previous</th><th>New</th></tr>
              </thead>
              <tbody>
                {audits.data.data.map((audit) => (
                  <ClickableTableRow key={audit.id} to={`/riders/${audit.riderProfileId}`}>
                    <td>{when(audit.createdAt)}</td>
                    <td><Link to={`/riders/${audit.riderProfileId}`}>{audit.riderName ?? 'Unavailable'}</Link></td>
                    <td>{audit.actorName ?? 'Unavailable'}</td>
                    <td>{audit.previousOverride ?? 'Default'}</td>
                    <td>{audit.newOverride ?? 'Default'}</td>
                  </ClickableTableRow>
                ))}
              </tbody>
            </table>
          </div>
          {audits.data.pagination.totalPages > 1 ? (
            <Pager page={audits.data.pagination.page} totalPages={audits.data.pagination.totalPages} onPage={setPage} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function RiderNameSelect({ onSelect }: { onSelect: (riderProfileId: string) => void }) {
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [text]);
  const searching = query.length >= 2 && query !== chosen;
  const riders = useQuery({
    queryKey: ['settings-rider-names', query],
    queryFn: () => adminApi.request<Page<RiderRow>>(`/admin/riders?${new URLSearchParams({ name: query, page: '1', limit: '8' })}`),
    enabled: searching,
  });
  const matches = riders.data?.data ?? [];

  function choose(rider: RiderRow) {
    setText(rider.fullName);
    setChosen(rider.fullName);
    setQuery(rider.fullName);
    onSelect(rider.riderProfileId);
  }

  function clear() {
    setText('');
    setChosen('');
    setQuery('');
    onSelect('');
  }

  return (
    <div className="filters">
      <label>Rider
        <input
          value={text}
          placeholder="Search by rider name"
          aria-autocomplete="list"
          aria-expanded={searching}
          onChange={(event) => {
            const next = event.target.value;
            setText(next);
            if (next.trim() !== chosen) onSelect('');
          }}
        />
      </label>
      {chosen ? <button className="button-secondary" type="button" onClick={clear}>Clear</button> : null}
      {searching && riders.isLoading ? <p className="muted">Searching riders</p> : null}
      {searching && riders.error ? <ErrorNote>{textOf(riders.error)}</ErrorNote> : null}
      {searching && riders.data && matches.length === 0 ? <p className="muted">No riders match this name.</p> : null}
      {searching && matches.length > 0 ? (
        <ul role="listbox" aria-label="Matching riders">
          {matches.map((rider) => (
            <li key={rider.riderProfileId}>
              <button type="button" onClick={() => choose(rider)}>{rider.fullName}{rider.phone ? <span className="muted"> · {rider.phone}</span> : null}</button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function V2CommissionHistory() {
  const [page, setPage] = useState(1);
  const audits = useQuery({
    queryKey: ['v2-commission-audits', page],
    queryFn: () => adminApi.request<Page<V2CommissionAudit>>(`/admin/v2-commission-rate/audits?page=${page}&limit=20`),
  });
  return (
    <section className="panel">
      <h2>V2 commission history</h2>
      <p className="muted">Each row shows who published the percentage, the previous version, and the next version.</p>
      {audits.isLoading ? <Loading label="Loading V2 commission history" /> : null}
      {audits.error ? (
        <div className="stack">
          <ErrorNote>{textOf(audits.error)}</ErrorNote>
          <button className="button-secondary" type="button" onClick={() => { void audits.refetch(); }}>Try again</button>
        </div>
      ) : null}
      {audits.data && audits.data.data.length === 0 ? <Empty>No V2 commission changes have been published.</Empty> : null}
      {audits.data && audits.data.data.length > 0 ? (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable settings history">
            <table>
              <thead>
                <tr><th>When</th><th>Actor</th><th>Previous</th><th>Next</th></tr>
              </thead>
              <tbody>
                {audits.data.data.map((audit) => (
                  <tr key={audit.id}>
                    <td>{when(audit.createdAt)}</td>
                    <td>{audit.actorName}</td>
                    <td>{audit.previousPercentage === null ? 'None' : `${audit.previousPercentage}% · version ${audit.previousVersion}`}</td>
                    <td>{audit.nextPercentage}% · version {audit.nextVersion}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {audits.data.pagination.totalPages > 1 ? (
            <Pager page={audits.data.pagination.page} totalPages={audits.data.pagination.totalPages} onPage={setPage} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function MoneyForm({ fields, version, onSubmit }: { fields: Array<[string, string, string]>; version: string; onSubmit: (values: Record<string, string>) => void }) {
  return (
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      onSubmit(Object.fromEntries([...data.entries()].map(([key, value]) => [key, String(value)])));
    }}>
      <p className="muted">{version}. Currency stays USD.</p>
      <div className="settings-fields">
        {fields.map(([name, title, value]) => (
          <label key={name}>{title}<input name={name} inputMode="decimal" defaultValue={value} /></label>
        ))}
      </div>
      <div className="settings-form-actions"><button className="button" type="submit">Review wallet settings</button></div>
    </form>
  );
}

function DraftSummary({ draft }: { draft: Exclude<Draft, null> }) {
  if (draft.kind === 'wallet') {
    return <>
      <p>Review the wallet amounts before saving.</p>
      <DetailFields>
        <DetailField label="Welcome bonus">USD {draft.welcomeBonus}</DetailField>
        <DetailField label="Default negative wallet limit">USD {draft.defaultBorrowingLimit}</DetailField>
        <DetailField label="Platform fee">USD {draft.platformFee}</DetailField>
      </DetailFields>
    </>;
  }
  if (draft.kind === 'dispatch') {
    return <>
      <DetailFields>
        <DetailField label="Current maximum">{formatDispatchKilometres(draft.currentKilometres)}</DetailField>
        <DetailField label="Proposed maximum">{formatDispatchKilometres(draft.proposedKilometres)}</DetailField>
      </DetailFields>
      <p className="muted">Changes apply to new searches and customer retries.</p>
    </>;
  }
  if (draft.kind === 'exchange-rate') {
    return <>
      <DetailFields><DetailField label="New rate">1 USD = {draft.zigPerUsd} ZiG</DetailField></DetailFields>
      <p>Existing deliveries keep the rate already stored on them.</p>
    </>;
  }
  return <>
    <DetailFields><DetailField label="Commission rate">{draft.percentage}%</DetailField></DetailFields>
    <p>Applies to Express and Flexible deliveries.</p>
  </>;
}

function ExchangeRateHistory() {
  const [page, setPage] = useState(1);
  const audits = useQuery({
    queryKey: ['exchange-rate-audits', page],
    queryFn: () => adminApi.request<Page<ExchangeRateAudit>>(`/admin/exchange-rate/audits?page=${page}&limit=20`),
  });
  return (
    <section className="panel">
      <h2>Exchange rate history</h2>
      <p className="muted">Each row is one published internal rate. The opening rate has no administrator.</p>
      {audits.isLoading ? <Loading label="Loading exchange rate history" /> : null}
      {audits.error ? <ErrorNote>{textOf(audits.error)}</ErrorNote> : null}
      {audits.data && audits.data.data.length === 0 ? <Empty>No exchange rate changes are recorded.</Empty> : null}
      {audits.data && audits.data.data.length > 0 ? (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable settings history">
            <table>
              <thead>
                <tr><th>When</th><th>Administrator</th><th>Rate</th></tr>
              </thead>
              <tbody>
                {audits.data.data.map((audit) => (
                  <tr key={audit.id}>
                    <td>{when(audit.createdAt)}</td>
                    <td>{audit.actorName || audit.actorId}</td>
                    <td>{audit.previousZigPerUsd ?? 'None'} → {audit.nextZigPerUsd} ZiG per USD</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {audits.data.pagination.totalPages > 1 ? (
            <Pager page={audits.data.pagination.page} totalPages={audits.data.pagination.totalPages} onPage={setPage} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
