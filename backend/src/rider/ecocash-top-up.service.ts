import { Injectable } from '@nestjs/common';
import type { RiderContext } from '../auth/rider-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EcocashPaymentProvider } from './ecocash-client.js';
import { ecocashAutoCreditEnabled } from './ecocash-config.js';
import type { EcocashAttemptView } from './ecocash-attempt-history.js';
import { initiateEcocashTopUp, lookupEcocashTopUp, recoverEcocashTopUp, type EcocashTopUpView, type PrismaClientLike } from './ecocash-top-up.js';

@Injectable()
export class EcocashTopUpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ecocash: EcocashPaymentProvider,
  ) {}

  initiate(rider: RiderContext, body: unknown, idempotencyKey: string, now = new Date()): Promise<EcocashTopUpView> {
    return initiateEcocashTopUp(this.prisma as unknown as PrismaClientLike, this.ecocash, rider, body, idempotencyKey, now);
  }

  recover(rider: RiderContext, body: unknown, idempotencyKey: string): Promise<EcocashAttemptView> {
    return recoverEcocashTopUp(this.prisma as unknown as PrismaClientLike, rider, body, idempotencyKey);
  }

  lookup(rider: RiderContext, paymentId: string, now = new Date()): Promise<EcocashTopUpView> {
    return lookupEcocashTopUp(this.prisma as unknown as PrismaClientLike, this.ecocash, rider, paymentId, now, {
      credit: ecocashAutoCreditEnabled(),
    });
  }
}
