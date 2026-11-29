export type Removable = { remove: () => void };
export type Detachable = { setMap: (map: null) => void };

export type MapSession = {
  listeners: Removable[];
  markers: Detachable[];
  overlays: Detachable[];
  map: object | null;
};

export function emptyMapSession(): MapSession {
  return { listeners: [], markers: [], overlays: [], map: null };
}

/** A closed dialog or a missing element must not create a map after its loader resolves. */
export function shouldStartMap(closed: boolean, hasElement: boolean): boolean {
  return !closed && hasElement;
}

export function releaseMapSession(
  session: MapSession,
  clearInstanceListeners: ((instance: object) => void) | null,
): void {
  for (const listener of session.listeners) listener.remove();
  session.listeners.length = 0;
  for (const marker of session.markers) {
    if (clearInstanceListeners) clearInstanceListeners(marker);
    marker.setMap(null);
  }
  session.markers.length = 0;
  for (const overlay of session.overlays) overlay.setMap(null);
  session.overlays.length = 0;
  if (session.map && clearInstanceListeners) clearInstanceListeners(session.map);
  session.map = null;
}

export function releaseMarkerMap(markers: Map<string, Detachable>): void {
  for (const marker of markers.values()) marker.setMap(null);
  markers.clear();
}
