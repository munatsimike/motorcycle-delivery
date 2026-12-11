import type { OverlayConstructor } from '../home/homeMarkerOverlay';
import {
  nextSearchPulseClock,
  SEARCH_PULSE_GROWTH_METRES,
  SEARCH_PULSE_MIN_RADIUS_METRES,
  searchPulseProgress,
  searchPulseRings,
  searchRingColor,
  type SearchPulseClock,
} from './searchPulse';

const METRES_PER_DEGREE_LATITUDE = 111_320;
const MAX_RADIUS_METRES = SEARCH_PULSE_MIN_RADIUS_METRES + SEARCH_PULSE_GROWTH_METRES;

type LatLng = { lat: number; lng: number };
type Projection = {
  fromLatLngToDivPixel: (point: LatLng) => { x: number; y: number } | null;
};
type PulseOverlay = {
  onAdd: () => void;
  draw: () => void;
  onRemove: () => void;
  setMap: (map: object | null) => void;
  getPanes: () => { overlayLayer?: HTMLElement } | null;
  getProjection: () => Projection | null;
};

export function searchPulseEdge(center: LatLng, metres: number): LatLng {
  return { lat: center.lat + metres / METRES_PER_DEGREE_LATITUDE, lng: center.lng };
}

export function searchPulsePixelRadius(center: { x: number; y: number }, edge: { x: number; y: number }): number {
  return Math.hypot(edge.x - center.x, edge.y - center.y);
}

/** Draws the search rings on one canvas. Map polls can call sync without recreating it or restarting the sweep. */
export function createSearchPulseOverlay(OverlayView: OverlayConstructor, map: object) {
  const overlay = new OverlayView() as PulseOverlay;
  const canvas = document.createElement('canvas');
  canvas.className = 'search-pulse-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  let center: LatLng | null = null;
  let destroyed = false;
  let frame = 0;
  let clock: SearchPulseClock = { running: false, startedAt: 0, elapsed: 0 };
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function reduced(): boolean {
    return motion.matches;
  }

  function paint() {
    const projection = overlay.getProjection();
    if (!projection || !center || destroyed) return;
    const origin = projection.fromLatLngToDivPixel(center);
    const edge = projection.fromLatLngToDivPixel(searchPulseEdge(center, MAX_RADIUS_METRES));
    if (!origin || !edge) return;
    const radiusPx = searchPulsePixelRadius(origin, edge);
    const size = Math.max(2, Math.ceil(radiusPx * 2 + 4));
    const dpr = window.devicePixelRatio || 1;
    const bitmap = Math.ceil(size * dpr);
    if (canvas.width !== bitmap || canvas.height !== bitmap) {
      canvas.width = bitmap;
      canvas.height = bitmap;
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
    }
    canvas.style.left = `${origin.x - size / 2}px`;
    canvas.style.top = `${origin.y - size / 2}px`;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, size, size);
    const now = performance.now();
    const startedAt = clock.running ? clock.startedAt : now - clock.elapsed;
    const progress = searchPulseProgress(startedAt, now);
    const metresToPixels = radiusPx / MAX_RADIUS_METRES;
    for (const ring of searchPulseRings(progress, reduced())) {
      const radius = ring.radius * metresToPixels;
      context.beginPath();
      context.arc(size / 2, size / 2, Math.max(0, radius), 0, Math.PI * 2);
      context.fillStyle = searchRingColor(ring.opacity);
      context.fill();
      context.lineWidth = 2;
      context.strokeStyle = searchRingColor(ring.opacity, 1.7);
      context.stroke();
    }
  }

  function stopFrame() {
    if (frame === 0) return;
    window.cancelAnimationFrame(frame);
    frame = 0;
  }

  function tick() {
    frame = 0;
    if (destroyed || !clock.running) return;
    if (reduced() || document.visibilityState === 'hidden') {
      clock = nextSearchPulseClock(clock, performance.now(), 'pause');
      paint();
      return;
    }
    paint();
    frame = window.requestAnimationFrame(tick);
  }

  function run() {
    clock = nextSearchPulseClock(clock, performance.now(), 'run');
    if (frame === 0) frame = window.requestAnimationFrame(tick);
    paint();
  }

  overlay.onAdd = () => {
    const pane = overlay.getPanes()?.overlayLayer;
    if (!pane || destroyed) return;
    pane.append(canvas);
    OverlayView.preventMapHitsAndGesturesFrom(canvas);
  };
  overlay.draw = () => paint();
  overlay.onRemove = () => canvas.remove();
  overlay.setMap(map);

  const onMotion = () => {
    if (!center || destroyed) return;
    if (reduced()) {
      clock = nextSearchPulseClock(clock, performance.now(), 'pause');
      stopFrame();
      paint();
      return;
    }
    if (document.visibilityState === 'hidden') return;
    run();
  };
  motion.addEventListener('change', onMotion);

  return {
    sync(input: { center: LatLng; hidden: boolean }) {
      center = input.center;
      if (destroyed) return;
      if (input.hidden || reduced()) {
        clock = nextSearchPulseClock(clock, performance.now(), 'pause');
        stopFrame();
        paint();
        return;
      }
      run();
    },
    pause() {
      clock = nextSearchPulseClock(clock, performance.now(), 'pause');
      stopFrame();
    },
    destroy() {
      destroyed = true;
      center = null;
      clock = nextSearchPulseClock(clock, performance.now(), 'stop');
      stopFrame();
      motion.removeEventListener('change', onMotion);
      overlay.setMap(null);
      overlay.onRemove();
    },
  };
}
