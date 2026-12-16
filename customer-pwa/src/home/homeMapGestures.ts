type MapGestureListener = (name: string, handler: () => void) => { remove: () => void };

const navigationKeys = new Set(['+', '=', '-', '_', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);

/** Camera property changes also occur during map initialization and programmatic framing. */
export function bindHomeMapGestures(element: HTMLElement, listen: MapGestureListener, onGesture: () => void, onDrag: () => void) {
  const drag = listen('dragstart', () => {
    onGesture();
    onDrag();
  });
  const doubleClick = listen('dblclick', onGesture);
  const onTouch = (event: TouchEvent) => {
    if (event.touches.length >= 2) onGesture();
  };
  const onKey = (event: KeyboardEvent) => {
    if (navigationKeys.has(event.key)) onGesture();
  };
  const options = { passive: true, capture: true };
  element.addEventListener('wheel', onGesture, options);
  element.addEventListener('touchstart', onTouch, options);
  element.addEventListener('keydown', onKey, true);
  return () => {
    drag.remove();
    doubleClick.remove();
    element.removeEventListener('wheel', onGesture, true);
    element.removeEventListener('touchstart', onTouch, true);
    element.removeEventListener('keydown', onKey, true);
  };
}
