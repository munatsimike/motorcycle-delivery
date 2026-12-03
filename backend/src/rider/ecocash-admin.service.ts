import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, WalletPaymentStatus } from '../generated/prisma/client.js';
import { adminPage, readAdminPage } from '../http/admin-query.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatSignedCents, signedCentsFromDecimal } from './wallet-money.js';

const PARKED_LOOKUP_AT = new Date('9999-01-01T00:00:00.000Z');
const PAYMENT_STATUSES = new Set<string>(Object.values(WalletPaymentStatus));
const CREDIT_FILTERS = new Set(['credited', 'verified_uncredited', 'not_credited', 'credited_conflict']);

const paymentSelect = {
  id: true,
  status: true,
  amount: true,
  currency: true,
  referenceCode: true,
  clientCorrelator: true,
  providerTransactionId: true,
  ecocashReference: true,
  payerMsisdn: true,
  lastProviderResponseCode: true,
  chargeAttemptedAt: true,
  verifiedAt: true,
  nextLookupAt: true,
  createdAt: true,
  riderWallet: {
    select: {
      riderProfileId: true,
      riderProfile: { select: { user: { select: { fullName: true, phone: true } } } },
    },
  },
  entry: { select: { id: true, amount: true, currency: true, idempotencyKey: true, createdAt: true } },
  exception: { select: { code: true, usdBalance: true, createdAt: true } },
} satisfies Prisma.WalletPaymentSelect;

type PaymentRow = Prisma.WalletPaymentGetPayload<{ select: typeof paymentSelect }>;

export type EcocashCreditState = 'credited' | 'verified_uncredited' | 'not_credited' | 'credited_conflict';

export function ecocashCreditState(status: WalletPaymentStatus, credited: boolean): EcocashCreditState {
  if (credited && status !== 'VERIFIED') {
    return 'credited_conflict';
  }
  if (credited) {
    return 'credited';
  }
  if (status === 'VERIFIED') {
    return 'verified_uncredited';
  }
  return 'not_credited';
}

export function scheduledEcocashLookup(nextLookupAt: Date | null): string | null {
  if (!nextLookupAt || nextLookupAt >= PARKED_LOOKUP_AT) {
    return null;
  }
  return nextLookupAt.toISOString();
}

@Injectable()
export class EcocashAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: Record<string, unknown>) {
    const page = readAdminPage(query.page, 1, 1, 10_000);
    const limit = readAdminPage(query.limit, 20, 1, 100);
    const where = paymentWhere(query);
    const [total, credited, pendingUnresolved, verifiedUncredited, rows] = await Promise.all([
      this.prisma.walletPayment.count({ where }),
      this.prisma.walletPayment.count({ where: { AND: [where, { status: 'VERIFIED', entry: { isNot: null } }] } }),
      this.prisma.walletPayment.count({ where: { AND: [where, { status: { in: ['PENDING', 'UNRESOLVED'] } }] } }),
      this.prisma.walletPayment.count({ where: { AND: [where, { status: 'VERIFIED', entry: { is: null } }] } }),
      this.prisma.walletPayment.findMany({
        where,
        select: paymentSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      data: rows.map(presentPayment),
      pagination: adminPage(page, limit, total),
      summary: { total, credited, pendingUnresolved, verifiedUncredited },
    };
  }

  async get(paymentId: string) {
    const row = await this.prisma.walletPayment.findFirst({
      where: { id: paymentId, method: 'GATEWAY', provider: 'ECOCASH' },
      select: paymentSelect,
    });
    if (!row) {
      throw new NotFoundException('EcoCash payment was not found');
    }
    return presentPayment(row);
  }
}

function paymentWhere(query: Record<string, unknown>): Prisma.WalletPaymentWhereInput {
  const clauses: Prisma.WalletPaymentWhereInput[] = [{ method: 'GATEWAY', provider: 'ECOCASH' }];
  const status = optionalEnum(query.status, PAYMENT_STATUSES, 'Invalid payment status');
  if (status) {
    clauses.push({ status: status as WalletPaymentStatus });
  }
  if (query.queue === 'pending_unresolved') {
    clauses.push({ status: { in: ['PENDING', 'UNRESOLVED'] } });
  } else if (query.queue !== undefined && query.queue !== '') {
    throw new BadRequestException('Invalid payment queue');
  }
  const credit = optionalEnum(query.credit, CREDIT_FILTERS, 'Invalid credit status');
  if (credit === 'credited') {
    clauses.push({ status: 'VERIFIED', entry: { isNot: null } });
  } else if (credit === 'verified_uncredited') {
    clauses.push({ status: 'VERIFIED', entry: { is: null } });
  } else if (credit === 'not_credited') {
    clauses.push({ entry: { is: null }, status: { not: 'VERIFIED' } });
  } else if (credit === 'credited_conflict') {
    clauses.push({ entry: { isNot: null }, status: { not: 'VERIFIED' } });
  }
  const from = optionalDate(query.from, false, 'Invalid start date');
  const to = optionalDate(query.to, true, 'Invalid end date');
  if (from || to) {
    clauses.push({ createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } });
  }
  if (query.exception === 'true') {
    clauses.push({
      OR: [
        { exception: { isNot: null } },
        { lastProviderResponseCode: { in: ['AMOUNT_CURRENCY_UNVERIFIED', 'LOOKUP_AGE_EXCEEDED'] } },
      ],
    });
  }
  const search = typeof query.q === 'string' ? query.q.trim() : '';
  if (search.length > 80) {
    throw new BadRequestException('Search is too long');
  }
  if (search) {
    const match = { contains: search, mode: 'insensitive' as const };
    clauses.push({
      OR: [
        { referenceCode: match },
        { clientCorrelator: match },
        { providerTransactionId: match },
        { ecocashReference: match },
        { riderWallet: { riderProfile: { user: { fullName: match } } } },
        { riderWallet: { riderProfile: { user: { phone: match } } } },
      ],
    });
  }
  return { AND: clauses };
}

function presentPayment(row: PaymentRow) {
  const creditStatus = ecocashCreditState(row.status, row.entry !== null);
  const scheduled = scheduledEcocashLookup(row.nextLookupAt);
  return {
    paymentId: row.id,
    reference: row.referenceCode ?? row.clientCorrelator ?? row.providerTransactionId,
    referenceCode: row.referenceCode,
    clientCorrelator: row.clientCorrelator,
    providerTransactionId: row.providerTransactionId,
    ecocashReference: row.ecocashReference,
    riderProfileId: row.riderWallet.riderProfileId,
    riderName: row.riderWallet.riderProfile.user.fullName,
    riderPhone: row.riderWallet.riderProfile.user.phone,
    payerMsisdn: row.payerMsisdn,
    amount: formatSignedCents(signedCentsFromDecimal(row.amount)),
    currency: row.currency,
    status: row.status,
    creditStatus,
    providerVerified: row.status === 'VERIFIED',
    walletCredited: creditStatus === 'credited',
    createdAt: row.createdAt.toISOString(),
    chargeAttemptedAt: row.chargeAttemptedAt?.toISOString() ?? null,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastLookupAt: null,
    nextScheduledLookup: scheduled,
    lookupParked: row.nextLookupAt !== null && scheduled === null,
    lastProviderResponseCode: row.lastProviderResponseCode,
    exception: row.exception ? {
      code: row.exception.code,
      reason: exceptionReason(row.exception.code),
      usdBalance: formatSignedCents(signedCentsFromDecimal(row.exception.usdBalance)),
      createdAt: row.exception.createdAt.toISOString(),
    } : row.lastProviderResponseCode === 'AMOUNT_CURRENCY_UNVERIFIED' ? {
      code: row.lastProviderResponseCode,
      reason: exceptionReason(row.lastProviderResponseCode),
      usdBalance: null,
      createdAt: null,
    } : null,
    ledger: row.entry ? {
      transactionId: row.entry.id,
      reference: row.entry.idempotencyKey,
      amount: formatSignedCents(signedCentsFromDecimal(row.entry.amount)),
      currency: row.entry.currency,
      creditedAt: row.entry.createdAt.toISOString(),
    } : null,
    reconciliation: reconciliation(row, scheduled),
  };
}

function reconciliation(row: PaymentRow, scheduled: string | null) {
  const events = [
    { label: 'Payment initiated', at: (row.chargeAttemptedAt ?? row.createdAt).toISOString() },
    row.verifiedAt ? { label: 'Provider verified the payment', at: row.verifiedAt.toISOString() } : null,
    row.entry ? { label: 'Wallet credited', at: row.entry.createdAt.toISOString() } : null,
    row.exception ? { label: 'Reconciliation exception recorded', at: row.exception.createdAt.toISOString() } : null,
  ].filter((event): event is { label: string; at: string } => event !== null);
  return { events, nextScheduledLookup: scheduled };
}

function exceptionReason(code: string): string {
  if (code === 'LOOKUP_AGE_EXCEEDED') {
    return 'Automatic lookup stopped after the maximum lookup age. The payment was not marked failed.';
  }
  if (code === 'USD_DEBT_AFTER_ZWG_PAYMENT') {
    return 'A ZiG wallet credit was recorded while the USD wallet was in debt.';
  }
  if (code === 'AMOUNT_CURRENCY_UNVERIFIED') {
    return 'The provider did not confirm the amount and currency, so the wallet was not credited.';
  }
  return 'A reconciliation exception is recorded for this payment.';
}

function optionalEnum(value: unknown, allowed: Set<string>, message: string): string | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new BadRequestException(message);
  }
  return value;
}

function optionalDate(value: unknown, endOfDay: boolean, message: string): Date | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/.test(value)) {
    throw new BadRequestException(message);
  }
  const parsed = new Date(value.length === 10 ? `${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(message);
  }
  return parsed;
}
