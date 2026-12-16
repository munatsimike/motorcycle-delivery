import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { ErrorMessage } from '../components/ErrorMessage';
import { Loading } from '../components/Loading';
import { activateWaitingUpdate, chunkUpdateAvailable } from '../pwa/updateActivation';
import { activationFailed, chunkRecoveryOffer, controlArrived, initialUpdateSession, pressRecovery } from '../pwa/updateRecovery';
import { criticalMutationActive } from './criticalMutation';
import { chunkFailureAction, isChunkLoadError, lazyScreenKey, resolvedLazyPage, type PageLoader } from './lazyRoute';
import { ScreenErrorBoundary } from './screenError';

function RouteLoading() {
  return <Loading label="Loading" />;
}

function ChunkRecovery() {
  const session = useRef(initialUpdateSession({ updateAvailable: false, online: navigator.onLine }));
  const [offer, setOffer] = useState<'reload' | 'update'>('reload');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void chunkUpdateAvailable().then((available) => {
      if (!active) return;
      session.current = { ...session.current, updateAvailable: available, online: navigator.onLine };
      setOffer(chunkRecoveryOffer(available));
    });
    return () => {
      active = false;
    };
  }, []);

  async function onPress() {
    const decision = pressRecovery(session.current, criticalMutationActive());
    session.current = decision.session;
    if (decision.effect === 'reload') {
      window.location.reload();
      return;
    }
    if (decision.effect !== 'activate') return;
    setBusy(true);
    const result = await activateWaitingUpdate();
    if (result === 'reloading') {
      session.current = controlArrived(session.current).session;
      return;
    }
    session.current = activationFailed(session.current);
    setBusy(false);
    setFailed(true);
  }

  const message = failed
    ? 'Could not install the update. Check your connection.'
    : offer === 'update'
      ? 'Could not load this screen. A new version is ready.'
      : 'Could not load this screen. Check your connection.';

  return (
    <div className="centered-loading">
      <div className="message-with-action">
      <ErrorMessage>{message}</ErrorMessage>
      <Button type="button" variant="secondary" size="compact" onClick={() => void onPress()} disabled={busy || failed}>
        {offer === 'update' && !failed ? 'Update' : 'Try again'}
      </Button>
      </div>
    </div>
  );
}

type BoundaryProps = { children: ReactNode; onFail: (error: unknown) => void };
type BoundaryState = { error: unknown };

class ChunkErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error };
  }

  componentDidCatch(error: unknown): void {
    this.props.onFail(error);
  }

  render(): ReactNode {
    if (this.state.error && !isChunkLoadError(this.state.error)) throw this.state.error;
    if (this.state.error) return <RouteLoading />;
    return this.props.children;
  }
}

export function LazyScreen({ load }: { load: PageLoader }) {
  return <LazyScreenAttempt key={lazyScreenKey(load)} load={load} />;
}

function LazyScreenAttempt({ load }: { load: PageLoader }) {
  const [attempt, setAttempt] = useState(0);
  const [recovery, setRecovery] = useState(false);
  const handledAttempt = useRef(-1);
  const pages = useRef(new Map<number, LazyExoticComponent<ComponentType>>());
  const ready = resolvedLazyPage(load);
  if (ready) {
    const Page = ready;
    return <Page />;
  }
  let Page = pages.current.get(attempt);
  if (!Page) {
    Page = lazy(load);
    pages.current.set(attempt, Page);
  }

  if (recovery) return <ChunkRecovery />;

  return (
    <ScreenErrorBoundary>
      <ChunkErrorBoundary
        key={attempt}
        onFail={(error) => {
          if (!isChunkLoadError(error) || handledAttempt.current === attempt) return;
          handledAttempt.current = attempt;
          if (chunkFailureAction(attempt) === 'retry') {
            setAttempt((current) => current + 1);
            return;
          }
          setRecovery(true);
        }}
      >
        <Suspense fallback={<RouteLoading />}>
          <Page />
        </Suspense>
      </ChunkErrorBoundary>
    </ScreenErrorBoundary>
  );
}
