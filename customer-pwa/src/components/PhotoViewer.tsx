import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { clampPhotoTransform, initialPhotoTransform, maxPhotoScale, photoDistance, photoMidpoint, zoomPhoto, type PhotoPoint, type PhotoTransform } from '../deliveries/photoZoom.ts';

// The caller owns the authenticated blob URL; this viewer never fetches or stores it.
export function PhotoViewer({ src, name, onClose, onError }: { src: string; name: string; onClose: () => void; onError: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [transform, setTransform] = useState(initialPhotoTransform);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const closeTimer = useRef<number | null>(null);
  const current = useRef(initialPhotoTransform);
  const pointers = useRef(new Map<number, PhotoPoint>());
  const tap = useRef<{ point: PhotoPoint; time: number } | null>(null);
  const start = useRef<PhotoPoint | null>(null);
  const moved = useRef(false);

  function bounds() {
    return { width: stage.current?.clientWidth ?? 0, height: stage.current?.clientHeight ?? 0,
      imageWidth: image.current?.offsetWidth ?? 0, imageHeight: image.current?.offsetHeight ?? 0 };
  }
  function update(value: PhotoTransform) {
    current.current = value;
    setTransform(value);
  }
  function local(point: PhotoPoint): PhotoPoint {
    const rect = stage.current?.getBoundingClientRect();
    return rect ? { x: point.x - rect.left - rect.width / 2, y: point.y - rect.top - rect.height / 2 } : point;
  }
  function zoom(scale: number, point: PhotoPoint = { x: 0, y: 0 }) {
    update(zoomPhoto(current.current, scale, point, point, bounds()));
  }
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    closeButton.current?.focus();
    const resize = () => update(clampPhotoTransform(current.current, bounds()));
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
      if (element.open) element.close();
    };
  }, []);

  function finishClose() {
    if (closeTimer.current === null) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    onClose();
  }
  function requestClose() {
    if (closingRef.current) return;
    closingRef.current = true;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onClose();
      return;
    }
    setClosing(true);
    // Fallback in case an animation-end event is suppressed (e.g. background tab).
    closeTimer.current = window.setTimeout(finishClose, 240);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (closingRef.current || event.button !== 0 || pointers.current.size >= 2) return;
    const point = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point);
    if (pointers.current.size === 1) {
      start.current = point;
      moved.current = false;
    } else {
      moved.current = true;
      tap.current = null;
    }
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (closingRef.current) return;
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const point = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, point);
    if (other) {
      const distance = photoDistance(previous, other);
      if (distance > 0) {
        update(zoomPhoto(current.current, current.current.scale * photoDistance(point, other) / distance,
          local(photoMidpoint(previous, other)), local(photoMidpoint(point, other)), bounds()));
      }
    } else {
      if (start.current && photoDistance(start.current, point) > 8) moved.current = true;
      if (current.current.scale > 1 && moved.current) {
        update(clampPhotoTransform({ ...current.current, x: current.current.x + point.x - previous.x, y: current.current.y + point.y - previous.y }, bounds()));
      }
    }
  }
  function pointerEnd(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size !== 0) return;
    if (closingRef.current || cancelled || moved.current) { tap.current = null; return; }
    const point = { x: event.clientX, y: event.clientY };
    const time = performance.now();
    if (tap.current && time - tap.current.time < 320 && photoDistance(point, tap.current.point) < 30) {
      zoom(current.current.scale > 1 ? 1 : 2, local(point));
      tap.current = null;
    } else tap.current = { point, time };
  }

  return createPortal(
    <dialog ref={dialog} className={`rider-photo-viewer${closing ? ' is-closing' : ''}`} aria-label={`${name} profile photo`}
      onCancel={(event) => { event.preventDefault(); requestClose(); }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === 'rider-photo-viewer-exit') finishClose();
      }}>
      <div className="rider-photo-viewer-layout">
        <header className="rider-photo-viewer-header">
          <h2>Rider photo</h2>
          <button ref={closeButton} type="button" className="rider-photo-viewer-control" aria-label="Close rider photo" onClick={requestClose}>
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div ref={stage} className="rider-photo-viewer-stage" onPointerDown={pointerDown} onPointerMove={pointerMove}
          onPointerUp={(event) => pointerEnd(event)} onPointerCancel={(event) => pointerEnd(event, true)} onLostPointerCapture={(event) => pointerEnd(event, true)}>
          <img ref={image} src={src} alt={`${name} profile photo`} draggable={false} onError={onError}
            style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }} />
        </div>
        <footer className="rider-photo-viewer-footer">
          <p>Pinch or double-tap to zoom</p>
          <div className="rider-photo-viewer-tools">
            <button type="button" className="rider-photo-viewer-control" aria-label="Zoom out" disabled={closing || transform.scale <= 1} onClick={() => zoom(current.current.scale / 1.5)}>−</button>
            <button type="button" className="rider-photo-viewer-reset" disabled={closing} onClick={() => zoom(1)}>Reset</button>
            <button type="button" className="rider-photo-viewer-control" aria-label="Zoom in" disabled={closing || transform.scale >= maxPhotoScale} onClick={() => zoom(current.current.scale * 1.5)}>+</button>
          </div>
        </footer>
      </div>
    </dialog>, document.body,
  );
}
