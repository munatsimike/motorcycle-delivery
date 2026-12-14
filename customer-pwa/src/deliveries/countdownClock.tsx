import { useEffect, useState } from 'react';
import { countdownSecondsUntil, millisecondsUntilCountdownChange, offerResponseLabel } from './offerResponse';

export function OfferResponseCountdown({ deadline }: { deadline: number }) {
  const seconds = useCountdownSeconds(deadline);
  if (seconds <= 0) return null;
  return (
    <div className={`offer-response-timer offer-decision-countdown${seconds <= 60 ? ' is-urgent' : ''}`}>
      <span style={{ color: 'var(--text-secondary)', fontSize: '14px', fontWeight: 500 }}>Choose a rider</span>
      <strong role="timer" aria-label="Time remaining">{offerResponseLabel(seconds)}</strong>
    </div>
  );
}

export function SearchCountdown({ deadline }: { deadline: number }) {
  const seconds = useCountdownSeconds(deadline);
  if (seconds <= 0) return null;
  return (
    <span className="offer-search-countdown">
      <span style={{ color: 'var(--text-secondary)', fontSize: '14px', fontWeight: 500, marginRight: 6 }}>Search time</span>
      <span role="timer" aria-label="Rider search time remaining">{offerResponseLabel(seconds)}</span>
    </span>
  );
}

export function CooldownCountdown({ deadline }: { deadline: number }) {
  const seconds = useCountdownSeconds(deadline);
  if (seconds <= 0) return null;
  return (
    <div className="offer-response-timer" style={{ justifyContent: 'flex-end', gap: 6 }}>
      <span>You can search again in</span>
      <strong role="timer">{offerResponseLabel(seconds)}</strong>
    </div>
  );
}

function useCountdownSeconds(deadline: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      window.clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const delay = millisecondsUntilCountdownChange(deadline, current);
      if (delay == null) return;
      timer = window.setTimeout(tick, delay);
    };
    tick();
    const resume = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [deadline]);
  return countdownSecondsUntil(deadline, now);
}
