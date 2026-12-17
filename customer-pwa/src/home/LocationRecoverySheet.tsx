import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { DIALOG_CLOSE_MS, motionClass, usePresence } from '../motion/usePresence';
import { locationRecoverySteps, type LocationRecoveryGuide } from './locationNotice';

export function LocationRecoverySheet({ guide, onDismiss }: {
  guide: LocationRecoveryGuide | null;
  onDismiss: () => void;
}) {
  const motion = usePresence(guide !== null, DIALOG_CLOSE_MS);
  const lastGuide = useRef<LocationRecoveryGuide>('permissions');
  if (guide) lastGuide.current = guide;
  if (!motion.mounted) return null;
  const kind = lastGuide.current;
  const heading = kind === 'services' ? 'Location is off' : kind === 'unavailable' ? 'Location unavailable' : 'Enable location';
  const steps = locationRecoverySteps(kind, navigator.userAgent, window.location.hostname);
  // The animated route has a transformed, clipped container; mount above it.
  return createPortal(
    <div className={motionClass('profile-sheet-backdrop', 'sheet', motion.visible)} onClick={onDismiss}>
      <div className="profile-appearance profile-guide" role="dialog" aria-modal="true" aria-labelledby="location-guide-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="location-guide-title">{heading}</h2>
        <ol className="profile-guide-steps">
          {steps.map((step) => <li key={step}>{step}</li>)}
        </ol>
        <Button type="button" onClick={onDismiss}>Got it</Button>
      </div>
    </div>,
    document.body,
  );
}
