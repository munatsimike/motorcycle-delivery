import { HOME_MOTORCYCLE_WIDTH, canExpandHomeGroup, groupHomeMarkers, pickupEtaLabel, type HomeMarkerGroup } from './homeMarkers.ts';
import type { MapPoint } from './camera.ts';
import type { NearbyMarker } from './nearby.ts';

type LatLng = { lat: number; lng: number };
type Overlay = {
  onAdd: () => void;
  draw: () => void;
  onRemove: () => void;
  setMap: (map: object | null) => void;
  getPanes: () => { overlayMouseTarget: HTMLElement } | null;
  getProjection: () => { fromLatLngToDivPixel: (point: LatLng) => { x: number; y: number } | null } | null;
};
export type OverlayConstructor = {
  new (): Overlay;
  preventMapHitsAndGesturesFrom: (element: HTMLElement) => void;
};
type MarkerMap = { setCenter: (point: LatLng) => void; setZoom: (zoom: number) => void; getZoom: () => number | undefined };
type Entry = {
  button: HTMLButtonElement;
  badge: HTMLSpanElement;
  tag: HTMLSpanElement;
  group: HomeMarkerGroup;
};

/** A single map overlay reuses marker nodes across polls and recalculates groups on map draws. */
export function createHomeMarkerOverlay(OverlayView: OverlayConstructor, map: MarkerMap, motorcycleUrl: (id: string) => string) {
  const overlay = new OverlayView();
  const entries = new Map<string, Entry>();
  let root: HTMLDivElement | null = null;
  let points: readonly NearbyMarker[] = [];
  let customer: MapPoint | null = null;
  let selected: string | null = null;
  let destroyed = false;
  let lastZoomAttempt: { id: string; zoom: number } | null = null;

  function canExpand(group: HomeMarkerGroup, zoom: number) {
    return canExpandHomeGroup(group, zoom)
      && !(lastZoomAttempt?.id === group.anchor.point.id && lastZoomAttempt.zoom === zoom);
  }

  function draw() {
    const projection = root && overlay.getProjection();
    if (!projection || !root || destroyed) return;
    if (lastZoomAttempt && map.getZoom() !== lastZoomAttempt.zoom) lastZoomAttempt = null;
    const now = new Date();
    const groups = groupHomeMarkers(points.flatMap((point) => {
      const pixel = projection.fromLatLngToDivPixel({ lat: point.latitude, lng: point.longitude });
      return pixel ? [{ point, x: pixel.x, y: pixel.y }] : [];
    }), now);
    if (selected && !groups.some((group) => group.members.some(({ point }) => point.id === selected))) selected = null;
    const nearest = groups[0]?.anchor.point.id;
    const seen = new Set<string>();
    for (const group of groups) {
      const { anchor, members } = group;
      const id = anchor.point.id;
      seen.add(id);
      let entry = entries.get(id);
      if (!entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'home-bike-marker';
        button.style.width = button.style.height = `${HOME_MOTORCYCLE_WIDTH}px`;
        const image = document.createElement('img');
        image.src = motorcycleUrl(id);
        image.alt = '';
        image.draggable = false;
        const badge = document.createElement('span');
        badge.className = 'home-bike-count';
        const tag = document.createElement('span');
        tag.className = 'home-bike-tag';
        button.append(image, badge, tag);
        OverlayView.preventMapHitsAndGesturesFrom(button);
        entry = { button, badge, tag, group };
        const current = entry;
        button.addEventListener('click', () => {
          const { anchor: target } = current.group;
          const zoom = map.getZoom() ?? 14;
          if (canExpand(current.group, zoom)) {
            lastZoomAttempt = { id: target.point.id, zoom };
            selected = null;
            map.setCenter({ lat: target.point.latitude, lng: target.point.longitude });
            map.setZoom(Math.min(20, zoom + 2));
            draw();
            return;
          }
          selected = selected === target.point.id ? null : target.point.id;
          draw();
        });
        root.append(button);
        entries.set(id, entry);
      }
      entry.group = group;
      const clustered = members.length > 1;
      const expandable = canExpand(group, map.getZoom() ?? 14);
      const active = selected !== null && members.some(({ point }) => point.id === selected);
      const eta = pickupEtaLabel(customer, anchor.point, now);
      const showDefault = selected === null && id === nearest && eta !== null;
      const availability = clustered ? `${members.length} available` : 'Available';
      const detail = active ? [availability, eta && (clustered ? `Nearest: ${eta}` : eta)].filter(Boolean).join(' · ') : '';
      const text = detail || (showDefault ? (clustered ? `Nearest: ${eta}` : eta) : '');
      entry.button.style.left = `${anchor.x}px`;
      entry.button.style.top = `${anchor.y}px`;
      entry.button.style.zIndex = active || showDefault ? '2' : '1';
      entry.button.classList.toggle('is-cluster', clustered);
      entry.button.setAttribute('aria-label', [availability, clustered && eta ? `Nearest: ${eta}` : eta, expandable ? 'Zoom in' : 'View details'].filter(Boolean).join(', '));
      if (!expandable) entry.button.setAttribute('aria-expanded', String(active));
      else entry.button.removeAttribute('aria-expanded');
      entry.badge.hidden = !clustered;
      entry.badge.textContent = clustered ? String(members.length) : '';
      entry.tag.hidden = !text;
      if (entry.tag.textContent !== text) entry.tag.textContent = text;
    }
    for (const [id, entry] of entries) {
      if (seen.has(id)) continue;
      entry.button.remove();
      entries.delete(id);
    }
  }

  overlay.onAdd = () => {
    const pane = overlay.getPanes()?.overlayMouseTarget;
    if (!pane || destroyed) return;
    root = document.createElement('div');
    root.className = 'home-bike-layer';
    pane.append(root);
  };
  overlay.draw = draw;
  overlay.onRemove = () => {
    root?.remove();
    root = null;
    entries.clear();
  };
  overlay.setMap(map);
  return {
    update(next: readonly NearbyMarker[], location: MapPoint | null) {
      points = next;
      customer = location;
      draw();
    },
    closeDetails() {
      if (selected === null) return;
      selected = null;
      draw();
    },
    destroy() {
      destroyed = true;
      overlay.setMap(null);
      overlay.onRemove();
      points = [];
      customer = null;
    },
  };
}
