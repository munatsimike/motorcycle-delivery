export function LocationNotice({ onEnable, onDismiss }: { onEnable: () => void; onDismiss: () => void }) {
  return (
    <div className="location-notice" role="status" aria-live="polite">
      <h2>Location is off</h2>
      <p>Enable location to see riders near you.</p>
      <div className="location-notice-actions">
        <button type="button" className="location-notice-enable" onClick={onEnable}>Enable location</button>
        <button type="button" className="location-notice-dismiss" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}
