import { describe, expect, it } from 'vitest';
import { DispatchWorker } from './dispatch.worker.js';

describe('DispatchWorker', () => {
  it('expires marketplace searches and does not run V1 recovery, rounds, or retries', async () => {
    const calls: string[] = [];
    const worker = new DispatchWorker({
      async processCreatedRecovery() {
        calls.push('recovery');
        return true;
      },
      async processDueRound() {
        calls.push('round');
        return true;
      },
      async processAutoRetry() {
        calls.push('retry');
        return true;
      },
      async processV2SearchExpiry() {
        calls.push('expiry');
      },
      async processDispatchScan() {
        calls.push('scan');
      },
    } as never, {
      addInterval() {},
      deleteInterval() {},
      doesExist() {
        return false;
      },
    } as never);

    await worker.run(new Date('2026-10-30T00:00:00.000Z'));

    expect(calls).toEqual(['expiry', 'scan']);
  });

  it('does not start a second scan while the first pass is still running', async () => {
    let scans = 0;
    let release = () => {};
    const worker = new DispatchWorker({
      async processV2SearchExpiry() {},
      processDispatchScan() {
        scans += 1;
        return new Promise<number>((resolve) => {
          release = () => resolve(0);
        });
      },
    } as never, {
      addInterval() {},
      deleteInterval() {},
      doesExist() {
        return false;
      },
    } as never);
    const first = worker.run(new Date('2026-10-30T00:00:00.000Z'));
    await Promise.resolve();
    await worker.run(new Date('2026-10-30T00:00:01.000Z'));
    expect(scans).toBe(1);
    release();
    await first;
  });
});
