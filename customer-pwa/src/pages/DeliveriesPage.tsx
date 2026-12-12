import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { abandonBookingAttempt, bookingAttemptStatus } from '../booking/api';
import { bookingAttemptMemory, browserBookingLock, recoverStoredBooking } from '../booking/flow';
import { bookingSuccessPath } from '../booking/quote';
import { readStoredSession } from '../auth/contracts';
import { useSession } from '../auth/sessionContext';
import { bookingAttemptStorageKey, customerAccountId } from '../privacy/privateCache';
import { useContainedScroll } from '../app/useContainedScroll';
import parcelBox from '../assets/parcel-box.webp';
import { Button } from '../components/Button';
import { AddIcon, ChevronIcon } from '../components/icons';
import { ButtonSpinner } from '../components/ButtonSpinner';
import { pageActionFeedback } from '../components/buttonState';
import { ErrorMessage } from '../components/ErrorMessage';
import { DeliveryCard } from '../deliveries/DeliveryCard';
import {
  ACTIVE_LIST_STATUSES,
  HISTORY_FILTERS,
  historyStatuses,
  type HistoryFilter,
  deliveryContentKind,
  sortDeliveries,
  type DeliveryContentKind,
  type DeliveryGroup,
  type DeliveryListSort,
} from '../deliveries/rules';
import { useDeliveries } from '../deliveries/useDeliveries';
import { DIALOG_CLOSE_MS, motionClass, usePresence } from '../motion/usePresence';

const SORTS: { id: DeliveryListSort; label: string; shortLabel: string }[] = [
  { id: 'oldest', label: 'Date: oldest to newest', shortLabel: 'Date' },
  { id: 'newest', label: 'Date: newest to oldest', shortLabel: 'Date' },
  { id: 'shortest', label: 'Distance: shortest to longest', shortLabel: 'Distance' },
  { id: 'longest', label: 'Distance: longest to shortest', shortLabel: 'Distance' },
  { id: 'lowest', label: 'Price: lowest to highest', shortLabel: 'Price' },
  { id: 'highest', label: 'Price: highest to lowest', shortLabel: 'Price' },
];

const FILTERS: { id: DeliveryContentKind | 'all'; label: string; menu: string }[] = [
  { id: 'all', label: 'All', menu: 'All' },
  { id: 'parcel', label: 'Parcel', menu: 'Parcel' },
  { id: 'document', label: 'Doc', menu: 'Document' },
  { id: 'food', label: 'Food', menu: 'Food' },
];

export function DeliveriesPage() {
  const navigate = useNavigate();
  const { accessToken } = useSession();
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [checkingRecovery, setCheckingRecovery] = useState(false);
  const [group, setGroup] = useState<DeliveryGroup>('active');
  const [contentKind, setContentKind] = useState<DeliveryContentKind | null>(null);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [sort, setSort] = useState<DeliveryListSort>('newest');
  const [sheet, setSheet] = useState<'filter' | 'sort' | null>(null);
  const sheetSnapshot = useRef(sheet);
  if (sheet) sheetSnapshot.current = sheet;
  const shownSheet = sheet ?? sheetSnapshot.current;
  const sheetMotion = usePresence(sheet !== null, DIALOG_CLOSE_MS);
  const active = useDeliveries(ACTIVE_LIST_STATUSES);
  const history = useDeliveries(historyStatuses(historyFilter), { enabled: group === 'history' });
  const selected = group === 'active' ? active : history;
  const activeContent = group === 'active' ? contentKind : null;
  const visible = activeContent
    ? selected.deliveries.filter((delivery) => deliveryContentKind(delivery.parcelDescription) === activeContent)
    : selected.deliveries;
  const ordered = sortDeliveries(visible, sort);
  const selectedSort = SORTS.find((item) => item.id === sort) ?? SORTS[1];
  const selectedFilter = group === 'history'
    ? HISTORY_FILTERS.find((item) => item.id === historyFilter) ?? HISTORY_FILTERS[0]
    : FILTERS.find((item) => item.id === (contentKind ?? 'all')) ?? FILTERS[0];
  const emptyTitle = group === 'history' && historyFilter !== 'all'
    ? `No ${selectedFilter.menu.toLowerCase()} deliveries`
    : activeContent === 'food'
    ? 'No food deliveries'
    : activeContent === 'document'
      ? 'No documents'
      : activeContent === 'parcel'
        ? 'No parcels'
        : group === 'active'
          ? 'No active deliveries'
          : 'No past deliveries';
  const emptyBody = group === 'history' && historyFilter !== 'all'
    ? 'No deliveries with this status.'
    : activeContent && selected.deliveries.length > 0
    ? 'No deliveries match this filter.'
    : 'Your deliveries will appear here after you book.';
  const filterButton = (
    <button type="button" className="deliveries-tool" aria-label={`Filter deliveries, ${selectedFilter.menu}`} onClick={() => setSheet('filter')}>
      <FilterIcon />
      <span>{selectedFilter.menu}</span>
      <ChevronDownIcon />
    </button>
  );
  const pull = useRef({ y: 0, top: 0 });
  const [fabCompact, setFabCompact] = useState(false);
  const [listRetrying, setListRetrying] = useState(false);
  const scrollRef = useContainedScroll<HTMLDivElement>();

  async function checkBookingRecovery() {
    const token = await accessToken();
    const accountId = token ? customerAccountId(token) : null;
    if (!token || !accountId) return;
    setCheckingRecovery(true);
    try {
      const recovery = await recoverStoredBooking({
        accountId,
        storage: localStorage,
        lock: browserBookingLock(),
        memory: bookingAttemptMemory,
        storageKey: bookingAttemptStorageKey(accountId),
        activeAccount: () => customerAccountId(readStoredSession(localStorage)?.accessToken),
        lookup: (key) => bookingAttemptStatus(token, key),
        abandon: (key) => abandonBookingAttempt(token, key),
      });
      if (recovery.action === 'open') {
        navigate(bookingSuccessPath(recovery.deliveryId));
        return;
      }
      setRecoveryMessage(recovery.action === 'none' ? null : recovery.message);
    } finally {
      setCheckingRecovery(false);
    }
  }

  useEffect(() => {
    void checkBookingRecovery();
  }, []);

  useEffect(() => {
    if (group === 'history') scrollRef.current?.scrollTo({ top: 0 });
  }, [group, historyFilter, scrollRef]);

  useEffect(() => {
    if (listRetrying && !selected.isLoading) setListRetrying(false);
  }, [listRetrying, selected.isLoading]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return undefined;
    let last = node.scrollTop;
    const onScroll = () => {
      const next = node.scrollTop;
      if (next <= 8 || next < last - 4) setFabCompact(false);
      else if (next > last + 4) setFabCompact(true);
      last = next;
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, [scrollRef, ordered.length]);

  return (
    <div className="deliveries">
      <div className="deliveries-header">
        <div className="deliveries-switch" role="tablist" aria-label="Delivery groups">
          {(['active', 'history'] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={group === id} className={group === id ? 'is-selected' : undefined} onClick={() => setGroup(id)}>
              {id === 'active' ? 'Active' : 'History'}
            </button>
          ))}
        </div>
        <div className="deliveries-tools">
          {group === 'history' ? filterButton : null}
          <button type="button" className="deliveries-tool" aria-label={`Sort deliveries, ${selectedSort.label}`} onClick={() => setSheet('sort')}>
            <SortIcon />
            <span>{selectedSort.shortLabel}</span>
            <ChevronDownIcon />
          </button>
          {group === 'active' ? filterButton : null}
        </div>
      </div>
      <div
        ref={scrollRef}
        className="deliveries-scroll"
        onTouchStart={(event) => {
          const scroller = event.currentTarget;
          pull.current = { y: event.touches[0]?.clientY ?? 0, top: scroller.scrollTop };
        }}
        onTouchEnd={(event) => {
          const dy = (event.changedTouches[0]?.clientY ?? 0) - pull.current.y;
          if (pull.current.top <= 0 && dy > 72 && !selected.isRefreshing) selected.refresh();
        }}
      >
        {selected.offlineNote ? <p className="deliveries-saved message message-info" role="status">{selected.offlineNote}</p> : null}
        {recoveryMessage ? (
          <div className="deliveries-recovery">
            <ErrorMessage>{recoveryMessage}</ErrorMessage>
            <Button type="button" variant="secondary" disabled={checkingRecovery} onClick={() => { void checkBookingRecovery(); }}>
              {checkingRecovery ? 'Checking booking' : 'Check booking status'}
            </Button>
          </div>
        ) : null}
        {selected.error ? (
          <div className="deliveries-error">
            <ErrorMessage>{selected.error}</ErrorMessage>
            <Button type="button" variant="secondary" size="compact" disabled={listRetrying} onClick={() => { if (listRetrying) return; setListRetrying(true); selected.reload(); }}>{listRetrying ? <><ButtonSpinner />{pageActionFeedback('retry', true)?.label}</> : 'Try again'}</Button>
          </div>
        ) : null}
        {!selected.error && !(selected.isLoading && selected.deliveries.length === 0) && ordered.length === 0 ? (
          <div className="deliveries-empty">
            <img src={parcelBox} alt="" />
            <h1>{emptyTitle}</h1>
            <p>{emptyBody}</p>
          </div>
        ) : null}
        <div className="deliveries-list">
          {ordered.map((delivery) => (
            <DeliveryCard key={delivery.id} delivery={delivery} cached={Boolean(selected.offlineNote)} />
          ))}
        </div>
        {selected.hasMore ? (
          <Button type="button" variant="secondary" size="compact" className="deliveries-more" disabled={selected.isLoading || selected.isLoadingMore} onClick={selected.loadMore}>
            {selected.isLoadingMore ? <><ButtonSpinner />{pageActionFeedback('loadMore', true)?.label}</> : 'Load more'}
          </Button>
        ) : null}
      </div>
      <Link className={fabCompact ? 'deliveries-fab is-compact' : 'deliveries-fab'} to="/book" aria-label="Send a parcel">
        <AddIcon />
        <span>Send</span>
      </Link>
      {sheetMotion.mounted && shownSheet ? (
        <div className={motionClass('deliveries-sheet-backdrop', 'sheet', sheetMotion.visible)} onClick={() => setSheet(null)}>
          <div className="deliveries-sheet" role="dialog" aria-label={shownSheet === 'filter' ? 'Filter' : 'Sort by'} onClick={(event) => event.stopPropagation()}>
            <h2>{shownSheet === 'filter' ? 'Filter' : 'Sort by'}</h2>
            <div role="radiogroup">
              {shownSheet === 'filter' ? group === 'history' ? HISTORY_FILTERS.map((item) => (
                <button key={item.id} type="button" role="radio" aria-checked={item.id === historyFilter} className={item.id === historyFilter ? 'is-selected' : undefined} onClick={() => {
                  setHistoryFilter(item.id);
                  setSheet(null);
                }}>
                  <span>{item.menu}</span>
                  <span className="deliveries-radio" />
                </button>
              )) : FILTERS.map((item) => {
                const selectedItem = item.id === 'all' ? contentKind === null : item.id === contentKind;
                return (
                  <button key={item.id} type="button" role="radio" aria-checked={selectedItem} className={selectedItem ? 'is-selected' : undefined} onClick={() => {
                    setContentKind(item.id === 'all' || selectedItem ? null : item.id);
                    setSheet(null);
                  }}>
                    <span>{item.menu}</span>
                    <span className="deliveries-radio" />
                  </button>
                );
              }) : SORTS.map((item) => (
                <button key={item.id} type="button" role="radio" aria-checked={item.id === sort} className={item.id === sort ? 'is-selected' : undefined} onClick={() => {
                  setSort(item.id);
                  setSheet(null);
                }}>
                  <span>{item.label}</span>
                  <span className="deliveries-radio" />
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FilterIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 13h12v-2H6v2Zm-2-4h16V7H4v2Zm4 8h8v-2H8v2Z" />
    </svg>
  );
}

function SortIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3ZM9 3 5 7h3v7h2V7h3L9 3Z" />
    </svg>
  );
}

function ChevronDownIcon() {
  return <ChevronIcon className="deliveries-chevron" size={18} />;
}
