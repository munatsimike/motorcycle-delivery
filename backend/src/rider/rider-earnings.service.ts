import { Injectable } from '@nestjs/common';
import { AssignmentStatus, DeliveryStatus, WalletFeeReservationStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  earningsWindow,
  readEarningsCurrency,
  readEarningsCustomRange,
  readEarningsPeriod,
  summarizeEarnings,
  type EarningsAssignment,
} from './rider-earnings.js';

@Injectable()
export class RiderEarningsService {
  constructor(private readonly prisma: PrismaService) {}

  async read(riderProfileId: string, query: unknown, now = new Date()) {
    const record = query && typeof query === 'object' ? query as Record<string, unknown> : {};
    const period = readEarningsPeriod(record.period);
    const currency = readEarningsCurrency(record.currency);
    const custom = readEarningsCustomRange(period, record.from, record.to);
    const window = earningsWindow(period, now, custom);
    const rows = await this.prisma.deliveryAssignment.findMany({
      where: {
        riderProfileId,
        status: AssignmentStatus.COMPLETED,
        completedAt: { gte: window.from, lt: window.to },
        delivery: { status: DeliveryStatus.DELIVERED },
      },
      select: {
        id: true,
        riderProfileId: true,
        status: true,
        completedAt: true,
        acceptedBidAmount: true,
        acceptedCommissionAmount: true,
        acceptedPlatformFee: true,
        delivery: { select: { status: true, currency: true, price: true } },
      },
    });
    const reservations = rows.length === 0
      ? []
      : await this.prisma.walletFeeReservation.findMany({
        where: {
          assignmentId: { in: rows.map((row) => row.id) },
          status: WalletFeeReservationStatus.CAPTURED,
          riderWallet: { riderProfileId },
        },
        select: {
          assignmentId: true,
          status: true,
          amount: true,
          promotionalAmount: true,
          walletAmount: true,
          currency: true,
          sourceCurrency: true,
          sourceAmount: true,
        },
      });
    const byAssignment = new Map(reservations.flatMap((row) => (
      row.assignmentId ? [[row.assignmentId, row] as const] : []
    )));
    const assignments: EarningsAssignment[] = rows.map((row) => ({
      ...row,
      reservation: byAssignment.get(row.id) ?? null,
    }));
    return summarizeEarnings(riderProfileId, assignments, period, now, currency, custom);
  }
}
