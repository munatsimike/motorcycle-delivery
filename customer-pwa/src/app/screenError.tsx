import { Component, useState, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { ErrorMessage } from '../components/ErrorMessage';
import { SCREEN_RECOVERY_MESSAGE, recoveryFor, redactLogArgument, safeDiagnostic } from './screenRecovery';

const nativeConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  nativeConsoleError(...args.map(redactLogArgument));
};

function ScreenRecovery({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="centered-loading">
      <div className="message-with-action">
      <ErrorMessage>{SCREEN_RECOVERY_MESSAGE}</ErrorMessage>
      <Button type="button" variant="secondary" size="compact" onClick={onRetry}>Try again</Button>
      </div>
    </div>
  );
}

type BoundaryProps = { children: ReactNode; onRecover: () => void };
type BoundaryState = { error: unknown };

class RenderErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string }): void {
    const where = info.componentStack?.split('\n').slice(0, 4).join(' ').replace(/\s+/g, ' ').trim();
    console.error('Customer screen failed', safeDiagnostic(error), where || undefined);
  }

  render(): ReactNode {
    if (recoveryFor(this.state.error).action === 'none') return this.props.children;
    return <ScreenRecovery onRetry={this.props.onRecover} />;
  }
}

export function ScreenErrorBoundary({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <RenderErrorBoundary key={attempt} onRecover={() => setAttempt((current) => current + 1)}>
      {children}
    </RenderErrorBoundary>
  );
}
