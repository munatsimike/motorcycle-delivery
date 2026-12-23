import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DISPATCH_POLL_MS } from '../delivery/dispatch.constants.js';
import { RiderReviewAlertSender } from './rider-review-alert.sender.js';

@Injectable()
export class RiderReviewAlertWorker implements OnModuleInit, OnModuleDestroy {
  private readonly intervalName = 'rider-review-alerts';
  private readonly logger = new Logger(RiderReviewAlertWorker.name);
  private running = false;

  constructor(
    private readonly alerts: RiderReviewAlertSender,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onModuleInit(): void {
    const timer = setInterval(() => {
      void this.run();
    }, DISPATCH_POLL_MS);
    timer.unref();
    this.scheduler.addInterval(this.intervalName, timer);
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', this.intervalName)) {
      this.scheduler.deleteInterval(this.intervalName);
    }
  }

  async run(now = new Date()): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.alerts.drain(now);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      this.logger.error(`Rider review alert worker failed: ${name}`);
    } finally {
      this.running = false;
    }
  }
}
