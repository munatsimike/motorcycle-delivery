import { Component, lazy, Suspense, useRef, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { ErrorMessage } from '../components/ErrorMessage';
import { Loading } from '../components/Loading';
import { chunkFailureAction, isChunkLoadError, resolvedLazyPage, type PageLoader } from './lazyRoute';
import { ScreenErrorBoundary } from './screenError';

function RouteLoading() {
  return <Loading label="Loading" />;
}

function ChunkRecovery() {
  return (
    <div className="centered-loading">
      <ErrorMessage>This screen could not be loaded. Check your connection and try again.</ErrorMessage>
      <Button type="button" variant="secondary" size="compact" onClick={() => window.location.reload()}>Try again</Button>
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
