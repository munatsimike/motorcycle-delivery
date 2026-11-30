let depth = 0;

export function criticalMutationActive(): boolean {
  return depth > 0;
}

/** Holds update activation until this booking, cancellation, or acceptance settles. */
export function beginCriticalMutation(): () => void {
  depth += 1;
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    depth = Math.max(0, depth - 1);
  };
}
