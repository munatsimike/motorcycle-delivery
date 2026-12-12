import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useLocation } from 'react-router-dom';
import {
  toastDuration,
  toastActionForPath,
  SUCCESS_TOAST_MOTION_MS,
  currentSuccessToast,
  dismissSuccessToast,
  subscribeSuccessToast,
  type SuccessToastEvent,
} from './successToast';

export function SuccessToastHost() {
  const toast = useSyncExternalStore(subscribeSuccessToast, currentSuccessToast, () => null);
  const [rendered, setRendered] = useState<SuccessToastEvent | null>(null);
  const [leaving, setLeaving] = useState(false);
  const shown = useRef<SuccessToastEvent | null>(null);
  const bannerOffset = useBannerOffset();
  const { pathname } = useLocation();

  useEffect(() => {
    if (toast) {
      shown.current = toast;
      setRendered(toast);
      setLeaving(false);
      return;
    }
    if (shown.current) setLeaving(true);
  }, [toast]);

  useEffect(() => {
    if (!toast) return undefined;
    const id = toast.id;
    const timer = window.setTimeout(() => dismissSuccessToast(id), toastDuration(toast));
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!leaving) return undefined;
    const timer = window.setTimeout(() => {
      shown.current = null;
      setRendered(null);
      setLeaving(false);
    }, SUCCESS_TOAST_MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  if (!rendered) return null;

  const isPush = rendered.kind === 'push';
  const action = toastActionForPath(rendered, pathname);

  return (
    <div
      className={leaving ? 'success-toast-host is-leaving' : 'success-toast-host is-visible'}
      style={{ '--success-toast-banner-offset': `${bannerOffset}px` } as CSSProperties}
    >
      <div className={isPush ? "success-toast push-notice-toast" : "success-toast"} role="status" aria-live="polite">
        <span className="success-toast-mark" aria-hidden="true">
          {isPush ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg> : <svg viewBox="0 0 24 24"><path d="M21 7 9 19l-5.5-5.5 1.41-1.41L9 16.17 19.59 5.59 21 7Z" fill="currentColor" /></svg>}
        </span>
        <p>
          {rendered.title ? <strong>{rendered.title}</strong> : null}
          {rendered.title ? ' ' : null}
          {rendered.message}
          {action ? <> <a href={action.href} onClick={() => dismissSuccessToast(rendered.id)}>{isPush ? 'View delivery' : action.label}</a></> : null}
        </p>
        {isPush ? <button type="button" className="push-notice-close" aria-label="Dismiss notification" onClick={() => dismissSuccessToast(rendered.id)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg></button> : null}
      </div>
    </div>
  );
}

function useBannerOffset() {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    function measure() {
      const banners = [...document.querySelectorAll('.banner')];
      const fixedHeight = banners.reduce((sum, node) => sum + (node instanceof HTMLElement && node.classList.contains('banner-update-host') ? node.offsetHeight : 0), 0);
      const flowHeight = banners.reduce((sum, node) => sum + (node instanceof HTMLElement && !node.classList.contains('banner-update-host') ? node.offsetHeight : 0), 0);
      setOffset(fixedHeight + Math.max(0, flowHeight - window.scrollY));
    }
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, []);
  return offset;
}
