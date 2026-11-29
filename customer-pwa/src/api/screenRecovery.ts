export const FIRST_PAGE_FRESH_MS = 10_000;

export type ReadReason = 'mount' | 'visibility' | 'explicit' | 'recovery';
export type ReadFollowUp = 'recover' | 'idle';

export function shouldFetchFirstPage(input: {
  reason: ReadReason;
  failed: boolean;
  succeededAt: number | null;
  now: number;
  inFlight: boolean;
  freshMs?: number;
}): boolean {
  if (input.inFlight) return false;
  if (input.reason === 'recovery') return input.failed;
  if (input.reason === 'mount' || input.reason === 'explicit') return true;
  if (input.failed || input.succeededAt === null) return true;
  return input.now - input.succeededAt >= (input.freshMs ?? FIRST_PAGE_FRESH_MS);
}

export function shouldStartDeliveryPoll(hidden: boolean, inFlight: boolean): boolean {
  return !hidden && !inFlight;
}

export function deferredRecovery(followUp: ReadFollowUp, mounted: boolean, online: boolean): boolean {
  return followUp === 'recover' && mounted && online;
}

export function readCancellation(callerAborted: boolean, timedOut: boolean): 'discarded' | 'timeout' | null {
  if (callerAborted) return 'discarded';
  if (timedOut) return 'timeout';
  return null;
}

export function deliveryPollOutcome(input: {
  current: boolean;
  discarded: boolean;
  ok: boolean;
  hasDelivery: boolean;
}): 'apply' | 'keep' | 'show-error' {
  if (!input.current || input.discarded) return 'keep';
  if (input.ok) return 'apply';
  return input.hasDelivery ? 'keep' : 'show-error';
}

export class RecoverableRead {
  private inFlight = false;
  private failed = false;
  private succeededAt: number | null = null;
  private flight = 0;
  private flightReason: ReadReason | null = null;
  private deferredRecovery = false;
  private controller: AbortController | null = null;

  get busy(): boolean {
    return this.inFlight;
  }

  start(reason: ReadReason, now = Date.now()): { signal: AbortSignal; flight: number } | null {
    if (this.inFlight) {
      if (reason === 'recovery' && this.flightReason !== 'recovery') this.deferredRecovery = true;
      return null;
    }
    if (!shouldFetchFirstPage({
      reason,
      failed: this.failed,
      succeededAt: this.succeededAt,
      now,
      inFlight: this.inFlight,
    })) return null;
    this.flight += 1;
    this.flightReason = reason;
    this.deferredRecovery = false;
    this.inFlight = true;
    this.controller?.abort();
    this.controller = new AbortController();
    return { signal: this.controller.signal, flight: this.flight };
  }

  finish(flight: number, result: 'ok' | 'error' | 'discarded', now = Date.now()): ReadFollowUp {
    if (flight !== this.flight || !this.inFlight) return 'idle';
    this.inFlight = false;
    const deferred = this.deferredRecovery;
    this.deferredRecovery = false;
    if (result === 'discarded') return 'idle';
    if (result === 'ok') {
      this.failed = false;
      this.succeededAt = now;
      return 'idle';
    }
    this.failed = true;
    this.succeededAt = null;
    return deferred ? 'recover' : 'idle';
  }

  cancel(): void {
    this.flight += 1;
    this.inFlight = false;
    this.deferredRecovery = false;
    this.flightReason = null;
    this.controller?.abort();
    this.controller = null;
  }
}

export class DeliveryPoll {
  private inFlight = false;
  private generation = 0;
  private controller: AbortController | null = null;

  start(hidden: boolean): { signal: AbortSignal; generation: number } | null {
    if (!shouldStartDeliveryPoll(hidden, this.inFlight)) return null;
    this.inFlight = true;
    this.generation += 1;
    this.controller = new AbortController();
    return { signal: this.controller.signal, generation: this.generation };
  }

  applies(generation: number): boolean {
    return generation === this.generation;
  }

  settle(generation: number): void {
    if (generation !== this.generation) return;
    this.inFlight = false;
    this.controller = null;
  }

  stop(): void {
    this.generation += 1;
    this.inFlight = false;
    this.controller?.abort();
    this.controller = null;
  }
}
