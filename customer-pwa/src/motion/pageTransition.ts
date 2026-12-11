import { flushSync } from 'react-dom';
import { isChunkLoadError, loaderForPath, prepareLazyPage } from '../app/lazyRoute';
import { authSlideDirection } from '../app/navigation';

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void | Promise<void>) => { finished: Promise<void> };
};

let transitionGeneration = 0;
let shownPath = '';
let shownIndex: number | null = null;

function currentPath() {
  return `${window.location.pathname}${window.location.search}`;
}

function historyIndex(): number | null {
  const state = window.history.state;
  if (state && typeof state === 'object' && 'idx' in state && typeof state.idx === 'number') return state.idx;
  return null;
}

function rememberDestination(destination?: string) {
  if (!destination) {
    shownPath = currentPath();
  } else {
    shownPath = destination.split('#')[0] || destination;
  }
  const index = historyIndex();
  if (index != null) shownIndex = index;
}

function clearPageTransitionClasses() {
  document.documentElement.classList.remove('is-page-transition', 'is-auth-transition', 'is-auth-back');
}

function startDirectionalTransition(direction: 'forward' | 'back' | null, update: () => void | Promise<void>) {
  const viewDocument = document as ViewTransitionDocument;
  const generation = ++transitionGeneration;
  const root = document.documentElement;
  root.classList.toggle('is-auth-transition', direction != null);
  root.classList.toggle('is-auth-back', direction === 'back');
  root.classList.add('is-page-transition');
  let transition: { finished: Promise<void> };
  try {
    transition = viewDocument.startViewTransition!(() => update());
  } catch {
    if (typeof update === 'function') {
      const result = update();
      if (result && typeof (result as Promise<void>).then === 'function') void (result as Promise<void>);
    }
    if (generation === transitionGeneration) clearPageTransitionClasses();
    return;
  }
  transition.finished.finally(() => {
    if (generation !== transitionGeneration) return;
    clearPageTransitionClasses();
  });
}

export function beginPageTransition(update: () => void, destination?: string) {
  const viewDocument = document as ViewTransitionDocument;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || !viewDocument.startViewTransition) {
    update();
    rememberDestination(destination);
    return;
  }
  const from = currentPath();
  const direction = destination ? authSlideDirection(from, destination) : null;
  startDirectionalTransition(direction, () => {
    flushSync(update);
    rememberDestination(destination);
  });
}

function installAuthHistoryTransition() {
  if (typeof window === 'undefined') return;
  const flag = '__ridersAuthPop';
  const browser = window as Window & { [flag]?: boolean };
  if (browser[flag]) return;
  browser[flag] = true;
  shownPath = currentPath();
  shownIndex = historyIndex();
  const navigation = (window as Window & {
    navigation?: {
      addEventListener: (type: 'navigate', listener: (event: {
        navigationType: string;
        destination: { url: string; index: number };
        canIntercept: boolean;
      }) => void) => void;
      currentEntry: { index: number };
    };
  }).navigation;
  if (!navigation) {
    window.addEventListener('popstate', () => {
      const next = currentPath();
      const from = shownPath;
      const nextIndex = historyIndex();
      const flow = authSlideDirection(from, next);
      const direction = shownIndex != null && nextIndex != null
        ? (nextIndex < shownIndex ? 'back' : 'forward')
        : flow;
      shownPath = next;
      shownIndex = nextIndex;
      if (from === next || flow == null || direction == null) return;
      animateHistory(direction);
    });
    return;
  }
  navigation.addEventListener('navigate', (event) => {
    if (event.navigationType !== 'traverse' || !event.canIntercept) return;
    const from = shownPath;
    const url = new URL(event.destination.url);
    const next = `${url.pathname}${url.search}`;
    const flow = authSlideDirection(from, next);
    const direction = event.destination.index < navigation.currentEntry.index ? 'back' : 'forward';
    shownPath = next;
    shownIndex = event.destination.index;
    if (from === next || flow == null) return;
    animateHistory(direction);
  });
}

function animateHistory(direction: 'forward' | 'back') {
  const viewDocument = document as ViewTransitionDocument;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || !viewDocument.startViewTransition) return;
  startDirectionalTransition(direction, () => new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  }));
}

installAuthHistoryTransition();

export async function beginPreparedPageTransition(pathname: string, update: () => void, destination = pathname): Promise<void> {
  const load = loaderForPath(pathname);
  if (!load) {
    beginPageTransition(update, destination);
    return;
  }
  try {
    await prepareLazyPage(load);
    beginPageTransition(update, destination);
  } catch (error) {
    if (!isChunkLoadError(error)) throw error;
    update();
  }
}

export function samePageLink(url: URL): boolean {
  return url.origin === window.location.origin
    && url.pathname === window.location.pathname
    && url.search === window.location.search;
}
