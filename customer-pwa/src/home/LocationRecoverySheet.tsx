import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { DIALOG_CLOSE_MS, motionClass, usePresence } from '../motion/usePresence';
import { locationRecoveryMessage, type LocationRecoveryGuide } from './locationNotice';

export function LocationRecoverySheet({ guide, onDismiss }: {
  guide: LocationRecoveryGuide | null;
  onDismiss: () => void;
}) {
  const motion = usePresence(guide !== null, DIALOG_CLOSE_MS);
  const lastGuide = useRef<LocationRecoveryGuide>('permissions');
  if (guide) lastGuide.current = guide;
  if (!motion.mounted) return null;
  const { heading, message } = locationRecoveryMessage(lastGuide.current);
  // The animated route has a transformed, clipped container; mount above it.
  return createPortal(
    <div className={motionClass('profile-sheet-backdrop', 'sheet', motion.visible)} onClick={onDismiss}>
      <div className="profile-appearance profile-guide" role="dialog" aria-modal="true" aria-labelledby="location-guide-title" aria-describedby="location-guide-message" onClick={(event) => event.stopPropagation()}>
        <h2 id="location-guide-title">{heading}</h2>
        <p id="location-guide-message">{message}</p>
        <Button type="button" onClick={onDismiss}>Got it</Button>
      </div>
    </div>,
    document.body,
  );
}
