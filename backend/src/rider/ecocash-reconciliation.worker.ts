import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { EcocashPaymentProvider } from './ecocash-client.js';
import { ECOCASH_RECONCILE_INTERVAL_MS, ecocashAutoCreditEnabled, ecocashReconciliationEnabled } from './ecocash-config.js';
import { reconcileUncreditedEcocashCredits, type EcocashCreditClient } from './ecocash-credit.js';
import { reconcileEcocashTopUps, type PrismaClientLike } from './ecocash-top-up.js';

@Injectable()
export class EcocashReconciliationWorker implements OnModuleInit, OnModuleDestroy {
  private readonly intervalName = 'ecocash-reconciliation';
  private readonly logger = new Logger(EcocashReconciliationWorker.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: EcocashPaymentProvider,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onModuleInit(): void {
    const timer = setInterval(() => {
      void this.run();
    }, ECOCASH_RECONCILE_INTERVAL_MS);
    timer.unref();
    this.scheduler.addInterval(this.intervalName, timer);
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', this.intervalName)) {
      this.scheduler.deleteInterval(this.intervalName);
    }
  }

  async run(now = new Date()): Promise<number> {
    const lookupEnabled = ecocashReconciliationEnabled();
    const creditEnabled = ecocashAutoCreditEnabled();
    if (!lookupEnabled && !creditEnabled) {
      return 0;
    }
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      let processed = 0;
      if (lookupEnabled) {
        try {
          processed += await reconcileEcocashTopUps(this.prisma as unknown as PrismaClientLike, this.provider, now);
        } catch (error) {
          this.logger.warn(`EcoCash reconciliation skipped: ${errorName(error)}`);
        }
      }
      if (creditEnabled) {
        try {
          processed += await reconcileUncreditedEcocashCredits(
            this.prisma as unknown as EcocashCreditClient,
            this.provider,
            now,
          );
        } catch (error) {
          this.logger.warn(`EcoCash credit reconciliation skipped: ${errorName(error)}`);
        }
      }
      return processed;
    } finally {
      this.running = false;
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'Error';
}
