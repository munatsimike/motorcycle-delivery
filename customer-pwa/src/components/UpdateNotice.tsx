import { useEffect, useRef, useState } from 'react';
import { subscribeToAppUpdate } from '../pwa';
import { criticalMutationActive } from '../app/criticalMutation';
import { bannerRefresh } from '../pwa/updateRecovery';
import { ButtonSpinner } from './ButtonSpinner';

export function UpdateNotice() {
  const [reload, setReload] = useState<(() => void) | null>(null);
  const [processing, setProcessing] = useState(false);
  const processingRef = useRef(false);

  function handleRefresh() {
    const decision = bannerRefresh({ busy: processingRef.current, updateAvailable: reload !== null, mutationActive: criticalMutationActive() });
    if (decision.effect !== 'activate' || !reload) return;
    processingRef.current = true;
    setProcessing(true);
    reload();
  }

  useEffect(() => {
    return subscribeToAppUpdate((next) => {
      processingRef.current = false;
      setProcessing(false);
      setReload(() => next);
    });
  }, []);

  if (!reload) {
    return null;
  }

  return (
    <div className="banner banner-update-host">
      <div className="banner-update" role="status">
        <span className="update-notice-copy"><strong>Update available</strong><span>A new version of Riders is ready.</span></span>
        <button
          type="button"
          className="banner-update-refresh"
          onClick={handleRefresh}
          disabled={processing}
          aria-busy={processing}
          aria-label={processing ? 'Refreshing...' : undefined}
        >
          <span className="update-refresh-label">Refresh</span>
          {processing ? (
            <span className="update-refresh-spinner" aria-hidden="true"><ButtonSpinner /></span>
          ) : null}
        </button>
      </div>
    </div>
  );
}
