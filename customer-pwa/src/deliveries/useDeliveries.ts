import { useCallback, useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client';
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
  const fetchedKey = useRef<string | null>(null);
  const statusKey = statuses.join(',');
  const caches = sameStatuses(statuses, ACTIVE_LIST_STATUSES);

  const [accountGeneration, setAccountGeneration] = useState(accountId);
  if (accountGeneration !== accountId) {
    setAccountGeneration(accountId);
    setDeliveries([]);
    setPage(0);
    setTotalPages(0);
    setOfflineNote(null);
    setError(null);
    request.current += 1;
    fetchedKey.current = null;
  }

  const load = useCallback((nextPage: number, refresh = false) => {
    const current = request.current + 1;
    request.current = current;
    const startedAccount = accountRef.current;
    if (refresh) setIsRefreshing(true);
    else if (nextPage === 1) setIsLoading(true);
    else setIsLoadingMore(true);
    const requested = statusKey.split(',') as DeliveryStatus[];
    void (async () => {
      let account: string | null = startedAccount;
      try {
        const token = await accessToken();
        account = customerAccountId(token);
        if (!deliveryResultCurrent(current, request.current, startedAccount, accountRef.current) || account !== startedAccount) {
          return;
        }
        if (!token || !account) {
          setDeliveries([]);
          setError('Deliveries are unavailable.');
          setOfflineNote(null);
          return;
        }
        if (nextPage === 1 && caches) {
          const saved = readActiveDeliveryCache(sessionStorage, account);
          if (saved && deliveryResultCurrent(current, request.current, account, accountRef.current)) {
            setDeliveries(saved.deliveries);
            setOfflineNote(null);
          }
        }
        const loaded = await listDeliveries(token, nextPage, requested);
        if (!deliveryResultCurrent(current, request.current, account, accountRef.current)) return;
        if (nextPage === 1 && caches) writeActiveDeliveryCache(sessionStorage, account, loaded.deliveries, new Date().toISOString());
        setOfflineNote(null);
        setError(null);
        setDeliveries((existing) => nextPage === 1 ? replaceDeliveries(loaded.deliveries) : appendDeliveries(existing, loaded.deliveries));
        setPage(loaded.page);
        setTotalPages(loaded.totalPages);
      } catch (caught) {
        if (isDiscardedRequest(caught)) return;
        if (!deliveryResultCurrent(current, request.current, account, accountRef.current)) return;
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
        setError(deliveryErrorMessage(caught, 'Deliveries are unavailable.'));
      } finally {
        if (request.current === current) {
          setIsLoading(false);
          setIsLoadingMore(false);
          setIsRefreshing(false);
        }
      }
    })();
  }, [accessToken, caches, statusKey]);

  const seenKey = `${accountId ?? ''}|${statusKey}`;

  useEffect(() => {
    if (!enabled) return undefined;
    const seen = loadOnce && fetchedKey.current === seenKey;
    if (!seen) {
      if (loadOnce) fetchedKey.current = seenKey;
      load(1);
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') load(1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (!loadOnce || seen) request.current += 1;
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
    refresh: () => load(1, true),
    reload: () => load(1),
    loadMore: () => {
      if (!hasMore || isLoading || isLoadingMore) return;
      load(page + 1);
    },
  };
}

function sameStatuses(left: readonly DeliveryStatus[], right: readonly DeliveryStatus[]): boolean {
  return left.length === right.length && left.every((status, index) => status === right[index]);
}
