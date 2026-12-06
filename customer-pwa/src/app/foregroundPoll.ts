import { customerBackgroundAllowed, subscribeBackgroundAccess } from './mobileAccess.ts';

export const HOME_REFRESH_MS = 20_000;
export const OFFER_NEARBY_POLL_MS = 20_000;

export type PollClock = {
  setInterval: (callback: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
};

export type PollListener = 'visibility' | 'online';

/**
 * Runs one recurring poll while the document is visible.
 * Hiding clears that timer and leaves an in-flight read alone.
 * Showing refreshes once and starts the interval from that moment.
 * Coming online refreshes only while visible and does not add a second timer.
 */
export function browserPollEvents(target: PollListener, listener: () => void): () => void {
  const type = target === 'visibility' ? 'visibilitychange' : 'online';
  const node = target === 'visibility' ? document : window;
  node.addEventListener(type, listener);
  return () => node.removeEventListener(type, listener);
}

export function attachForegroundPoll(input: {
  intervalMs: number;
  refresh: () => void;
  visible: () => boolean;
  clock: PollClock;
  listen: (target: PollListener, listener: () => void) => () => void;
}): () => void {
  let timer: number | null = null;
  let stopped = false;

  const disarm = () => {
    if (timer === null) return;
    input.clock.clearInterval(timer);
    timer = null;
  };

  const arm = (restart: boolean) => {
    if (timer !== null && !restart) return;
    disarm();
    timer = input.clock.setInterval(() => {
      if (stopped || !input.visible() || !customerBackgroundAllowed()) return;
      input.refresh();
    }, input.intervalMs);
  };

  const apply = (signal: 'visible' | 'hidden' | 'online') => {
    if (stopped) return;
    const visible = signal === 'hidden' ? false : input.visible() && customerBackgroundAllowed();
    if (!visible) {
      disarm();
      return;
    }
    if (signal === 'online' && timer !== null) {
      input.refresh();
      return;
    }
    input.refresh();
    arm(signal !== 'online');
  };

  if (input.visible() && customerBackgroundAllowed()) {
    input.refresh();
    arm(true);
  }

  const stopVisibility = input.listen('visibility', () => {
    apply(input.visible() ? 'visible' : 'hidden');
  });
  const stopOnline = input.listen('online', () => {
    apply('online');
  });
  const stopAccess = subscribeBackgroundAccess(() => {
    apply(input.visible() && customerBackgroundAllowed() ? 'visible' : 'hidden');
  });

  return () => {
    stopped = true;
    disarm();
    stopVisibility();
    stopOnline();
    stopAccess();
  };
}
