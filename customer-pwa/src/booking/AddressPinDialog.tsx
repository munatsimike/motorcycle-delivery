import { useEffect, useRef, useState } from 'react';
import { HARARE } from '../home/camera';
import { emptyMapSession, releaseMapSession, shouldStartMap } from '../home/mapCleanup';
import { loadGoogleMaps } from '../home/googleMap';
import { mapsBrowserKey } from '../config/env';

type Pin = { latitude: string; longitude: string };

function currentMapCenter(): Promise<{ lat: number; lng: number }> {
  const fallback = { lat: HARARE.latitude, lng: HARARE.longitude };
  if (!navigator.geolocation) return Promise.resolve(fallback);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const latitude = position.coords.latitude;
        const longitude = position.coords.longitude;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
          resolve(fallback);
          return;
        }
        resolve({ lat: latitude, lng: longitude });
      },
      () => resolve(fallback),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 },
    );
  });
}

export function AddressPinDialog({
  address,
  onCancel,
  onConfirm,
}: {
  address: string;
  onCancel: () => void;
  onConfirm: (point: Pin) => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const [moved, setMoved] = useState(false);
  const [point, setPoint] = useState<Pin | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelRef.current();
    };
    window.addEventListener('keydown', closeOnEscape);
    let closed = false;
    let mapsApi: PinMaps | null = null;
    const session = emptyMapSession();
    void Promise.all([loadGoogleMaps(mapsBrowserKey()), currentMapCenter()]).then(([, center]) => {
      if (!shouldStartMap(closed, node.current !== null) || !node.current) return;
      const maps = (window as Window & { google?: { maps?: PinMaps } }).google?.maps;
      if (!maps) {
        setMapError('The map is unavailable. Try again when the map loads.');
        return;
      }
      mapsApi = maps;
      const map = new maps.Map(node.current, {
        center,
        zoom: 13,
        clickableIcons: false,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
      });
      session.map = map;
      const marker = new maps.Marker({ map, position: center, draggable: true });
      session.markers.push(marker);
      const remember = () => {
        const position = marker.getPosition();
        if (!position || closed) return;
        setMoved(true);
        setPoint({ latitude: position.lat().toFixed(7), longitude: position.lng().toFixed(7) });
      };
      session.listeners.push(maps.event.addListener(marker, 'dragend', remember));
      session.listeners.push(maps.event.addListener(map, 'click', (event) => {
        if (!event?.latLng || closed) return;
        marker.setPosition({ lat: event.latLng.lat(), lng: event.latLng.lng() });
        remember();
      }));
    }).catch(() => {
      if (!closed) setMapError('The map is unavailable. Try again when the map loads.');
    });
    return () => {
      closed = true;
      window.removeEventListener('keydown', closeOnEscape);
      releaseMapSession(session, mapsApi ? (instance) => mapsApi?.event.clearInstanceListeners(instance) : null);
    };
  }, []);

  return (
    <div className="confirm-dialog-backdrop" onClick={onCancel}>
      <div className="confirm-dialog address-pin-dialog" role="dialog" aria-modal="true" aria-labelledby="address-pin-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="address-pin-title">Confirm the location</h2>
        <p>Drag the pin to {address}. The typed address stays as you entered it.</p>
        <div ref={node} className="address-pin-map" />
        {mapError ? <p className="error" role="alert">{mapError}</p> : null}
        <div className="confirm-dialog-actions">
          <button type="button" className="confirm-keep confirm-dismiss" onClick={onCancel}>Cancel</button>
          <button type="button" className="confirm-accept" disabled={!moved || !point} onClick={() => { if (point) onConfirm(point); }}>Use this pin</button>
        </div>
      </div>
    </div>
  );
}

type PinMaps = {
  Map: new (element: HTMLElement, options: Record<string, unknown>) => object;
  Marker: new (options: Record<string, unknown>) => {
    setMap: (map: object | null) => void;
    setPosition: (position: { lat: number; lng: number }) => void;
    getPosition: () => { lat: () => number; lng: () => number } | null;
  };
  event: {
    addListener: (instance: object, name: string, handler: (event?: { latLng?: { lat: () => number; lng: () => number } | null }) => void) => { remove: () => void };
    clearInstanceListeners: (instance: object) => void;
  };
};
