import { useCallback, useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client';
import { RecoverableRead, deferredRecovery, type ReadFollowUp, type ReadReason } from '../api/screenRecovery';
import { useSession } from '../auth/sessionContext';
import {
  customerAccountId,
  deliveryResultCurrent,
  readActiveDeliveryCache,
  writeActiveDeliveryCache,
} from '../privacy/privateCache';
import { deliveryErrorMessage, deliveryFailure, listDeliveries } from './api';
import {
  ACTIVE_LIST_STATUSES,
  appendDeliveries,
  replaceDeliveries,
  savedDeliveryMessage,
  type CustomerDelivery,
  type DeliveryStatus,
} from './rules';

export function useDeliveries(statuses: readonly DeliveryStatus[], options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const loadOnce = options !== undefined;
  const { accessToken, session } = useSession();
  const accountId = customerAccountId(session?.accessToken);
  const accountRef = useRef(accountId);
  accountRef.current = accountId;
  const [deliveries, setDeliveries] = useState<CustomerDelivery[]>([]);
  const [page, setPage] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offlineNote, setOfflineNote] = useState<string | null>(null);
  const request = useRef(0);
  const screen = useRef(new RecoverableRead());
  const moreAbort = useRef<AbortController | null>(null);
  const fetchedKey = useRef<string | null>(null);
  const statusKey = statuses.join(',');
  const caches = sameStatuses(statuses, ACTIVE_LIST_STATUSES);

  const seenKey = `${accountId ?? ''}|${statusKey}`;
  const [queryGeneration, setQueryGeneration] = useState(seenKey);
  if (queryGeneration !== seenKey) {
    setQueryGeneration(seenKey);
    setDeliveries([]);
    setPage(0);
    setTotalPages(0);
    setOfflineNote(null);
    setError(null);
    setIsLoading(true);
    setIsRefreshing(false);
    setIsLoadingMore(false);
    request.current += 1;
    moreAbort.current?.abort();
    fetchedKey.current = null;
    screen.current.cancel();
    screen.current = new RecoverableRead();
  }

  const load = useCallback((nextPage: number, reason: ReadReason = 'mount', presentation: 'loading' | 'refresh' = 'loading') => {
    const recovery = screen.current;
    let signal: AbortSignal | undefined;
    let flight = 0;
    if (nextPage === 1) {
      const started = recovery.start(reason);
      if (!started) return;
      signal = started.signal;
      flight = started.flight;
      moreAbort.current?.abort();
    } else if (recovery.busy) {
      return;
    } else {
      moreAbort.current?.abort();
      moreAbort.current = new AbortController();
      signal = moreAbort.current.signal;
    }
    const current = request.current + 1;
    request.current = current;
    const startedAccount = accountRef.current;
    if (nextPage > 1) setIsLoadingMore(true);
    else if (presentation === 'refresh' || reason === 'recovery') setIsRefreshing(true);
    else setIsLoading(true);
    const requested = statusKey.split(',') as DeliveryStatus[];
    void (async () => {
      let followUp: ReadFollowUp = 'idle';
      const finish = (result: 'ok' | 'error' | 'discarded') => {
        if (nextPage === 1) followUp = recovery.finish(flight, result);
      };
      let account: string | null = startedAccount;
      try {
        const token = await accessToken();
        account = customerAccountId(token);
        if (signal?.aborted || !deliveryResultCurrent(current, request.current, startedAccount, accountRef.current) || account !== startedAccount) {
          finish('discarded');
          return;
        }
        if (!token || !account) {
          setDeliveries([]);
          setError('Could not load deliveries. Try again.');
          setOfflineNote(null);
          finish('error');
          return;
        }
        if (nextPage === 1 && caches) {
          const saved = readActiveDeliveryCache(sessionStorage, account);
          if (saved && deliveryResultCurrent(current, request.current, account, accountRef.current)) {
            setDeliveries(saved.deliveries);
            setOfflineNote(null);
          }
        }
        const loaded = await listDeliveries(token, nextPage, requested, signal);
        if (signal?.aborted || !deliveryResultCurrent(current, request.current, account, accountRef.current)) {
          finish('discarded');
          return;
        }
        if (nextPage === 1 && caches) writeActiveDeliveryCache(sessionStorage, account, loaded.deliveries, new Date().toISOString());
        setOfflineNote(null);
        setError(null);
        setDeliveries((existing) => nextPage === 1 ? replaceDeliveries(loaded.deliveries) : appendDeliveries(existing, loaded.deliveries));
        setPage(loaded.page);
        setTotalPages(loaded.totalPages);
        if (nextPage === 1 && loadOnce) fetchedKey.current = seenKey;
        finish('ok');
      } catch (caught) {
        if (signal?.aborted || isDiscardedRequest(caught) || !deliveryResultCurrent(current, request.current, account, accountRef.current)) {
          finish('discarded');
          return;
        }
        finish('error');
        if (deliveryFailure(caught) === 'authentication') {
          setOfflineNote(null);
          setError(deliveryErrorMessage(caught, 'Sign in again.'));
          return;
        }
        if (nextPage === 1 && caches) {
          const saved = readActiveDeliveryCache(sessionStorage, account);
          if (saved && saved.deliveries.length > 0) {
            setDeliveries(saved.deliveries);
            setOfflineNote(savedDeliveryMessage(saved.savedAt));
            setError(null);
            setPage(0);
            setTotalPages(0);
            return;
          }
        }
        if (nextPage === 1) {
          setDeliveries([]);
          setPage(0);
          setTotalPages(0);
        }
        setError(deliveryErrorMessage(caught, 'Could not load deliveries. Try again.'));
      } finally {
        if (request.current === current) {
          setIsLoading(false);
          setIsLoadingMore(false);
          setIsRefreshing(false);
        }
        if (deferredRecovery(followUp, request.current === current, navigator.onLine)) load(1, 'recovery');
      }
    })();
  }, [accessToken, caches, loadOnce, seenKey, statusKey]);

  useEffect(() => {
    if (!enabled) return undefined;
    const recovery = screen.current;
    const seen = loadOnce && fetchedKey.current === seenKey;
    if (!seen) {
      load(1, 'mount');
    } else {
      setIsLoading(false);
      setIsRefreshing(false);
      setIsLoadingMore(false);
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') load(1, 'visibility');
    };
    const onOnline = () => load(1, 'recovery');
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      request.current += 1;
      recovery.cancel();
      moreAbort.current?.abort();
    };
  }, [enabled, load, loadOnce, seenKey, statusKey]);

  const hasMore = page > 0 && page < totalPages;
  return {
    deliveries,
    isLoading,
    isRefreshing,
    isLoadingMore,
    error,
    offlineNote,
    hasMore,
    refresh: () => load(1, 'explicit', 'refresh'),
    reload: () => load(1, 'explicit'),
    loadMore: () => {
      if (!hasMore || isLoading || isLoadingMore) return;
      load(page + 1);
    },
  };
}

function sameStatuses(left: readonly DeliveryStatus[], right: readonly DeliveryStatus[]): boolean {
  return left.length === right.length && left.every((status, index) => status === right[index]);
}
