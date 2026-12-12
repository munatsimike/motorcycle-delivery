import { useLayoutEffect, useState } from 'react';

/** Close duration. The overlay stays mounted until this elapses so the exit can finish. */
export const DIALOG_CLOSE_MS = 250;

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function usePresence(open: boolean, closeMs = DIALOG_CLOSE_MS) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);

  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      if (prefersReducedMotion()) {
        setVisible(true);
        return;
      }
      const frame = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(frame);
    }
    setVisible(false);
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), closeMs);
    return () => window.clearTimeout(timer);
  }, [closeMs, open]);

  return { mounted, visible };
}

export function motionClass(base: string, kind: 'sheet' | 'dialog', visible: boolean) {
  return `${base} motion-${kind}${visible ? ' is-open' : ''}`;
}
