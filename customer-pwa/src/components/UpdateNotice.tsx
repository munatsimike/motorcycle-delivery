import { useEffect, useRef, useState } from 'react';
import { subscribeToAppUpdate } from '../pwa';
import { criticalMutationActive } from '../app/criticalMutation';
import { bannerRefresh } from '../pwa/updateRecovery';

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
      <span className="update-notice-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 7v5h-5M4 17v-5h5M5 8a8 8 0 0 1 13-2l2 6M4 12l2 6a8 8 0 0 0 13-2"/></svg></span>
      <span className="update-notice-copy"><strong>Update available</strong><span>A new version of Riders is ready.</span></span>
      <button type="button" className="banner-update-refresh" onClick={handleRefresh} disabled={processing}>
        Refresh
      </button>
      </div>
    </div>
  );
}
