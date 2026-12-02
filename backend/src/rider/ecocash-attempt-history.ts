import { ConflictException } from '@nestjs/common';
import { Prisma, WalletPaymentStatus } from '../generated/prisma/client.js';
import { encodeListCursor } from '../common/list-cursor.js';
import { orderedPageRows, type ExactPageKey } from '../common/exact-page.js';
import { ECOCASH_PROVIDER } from './ecocash-config.js';
import { readTransactionPage } from './wallet-history.js';

export const ECOCASH_ATTEMPT_STATES = [
  'pending',
  'failed',
  'verified_awaiting_credit',
  'credited',
  'credited_conflict',
] as const;

export type EcocashAttemptState = (typeof ECOCASH_ATTEMPT_STATES)[number];

export type EcocashAttemptView = {
  paymentId: string;
  state: EcocashAttemptState;
  amount: string;
  currency: 'USD' | 'ZWG';
  createdAt: string;
  referenceCode: string | null;
};

export type EcocashAttemptPage = {
  attempts: EcocashAttemptView[];
  nextCursor: string | null;
};

type AttemptDb = {
  $queryRaw: Prisma.TransactionClient['$queryRaw'];
  walletPayment: {
    findMany: Prisma.TransactionClient['walletPayment']['findMany'];
  };
};

type AttemptRow = {
  id: string;
  status: WalletPaymentStatus;
  amount: string | { toFixed(digits: number): string };
  currency: 'USD' | 'ZWG';
  referenceCode: string | null;
  entry: { id: string } | null;
};

const MONEY = /^-?\d{1,10}\.\d{2}$/;

// A stored reversal does not remove the ledger row. The display names that
// conflict instead of calling the attempt failed or credited.
export function ecocashAttemptState(status: WalletPaymentStatus, hasCredit: boolean): EcocashAttemptState {
  if (hasCredit && status !== WalletPaymentStatus.VERIFIED) return 'credited_conflict';
  if (hasCredit) return 'credited';
  if (status === WalletPaymentStatus.VERIFIED) return 'verified_awaiting_credit';
  if (
    status === WalletPaymentStatus.FAILED
    || status === WalletPaymentStatus.REFUNDED
    || status === WalletPaymentStatus.REVERSED
  ) {
    return 'failed';
  }
  return 'pending';
}

export function ecocashAttemptAmount(value: string | { toFixed(digits: number): string }): string {
  const text = typeof value === 'string' ? value : value.toFixed(2);
  if (!MONEY.test(text)) {
    throw new ConflictException('Wallet top-up amount is invalid');
  }
  return text;
}

export async function readEcocashAttempts(
  db: AttemptDb,
  riderProfileId: string,
  query: unknown,
): Promise<EcocashAttemptPage> {
  const page = readTransactionPage(query);
  const keys = await attemptPageKeys(db, riderProfileId, page.limit, page.cursor);
  const visibleKeys = keys.slice(0, page.limit);
  const rows = visibleKeys.length === 0
    ? []
    : await db.walletPayment.findMany({
        where: {
          id: { in: visibleKeys.map((key) => key.id) },
          method: 'GATEWAY',
          provider: ECOCASH_PROVIDER,
          riderWallet: { riderProfileId },
        },
        select: {
          id: true,
          status: true,
          amount: true,
          currency: true,
          referenceCode: true,
          entry: { select: { id: true } },
        },
      });
  const visible = orderedPageRows(visibleKeys, rows as AttemptRow[]);
  const createdAt = new Map(visibleKeys.map((key) => [key.id, key.at]));
  const last = visibleKeys[visibleKeys.length - 1];
  return {
    attempts: visible.map((row) => toAttempt(row, createdAt.get(row.id) ?? '')),
    nextCursor: keys.length > page.limit && last ? encodeListCursor(last.at, last.id) : null,
  };
}

function toAttempt(row: AttemptRow, createdAt: string): EcocashAttemptView {
  return {
    paymentId: row.id,
    state: ecocashAttemptState(row.status, row.entry !== null),
    amount: ecocashAttemptAmount(row.amount),
    currency: row.currency === 'ZWG' ? 'ZWG' : 'USD',
    createdAt,
    referenceCode: row.referenceCode,
  };
}

function attemptPageKeys(
  db: Pick<AttemptDb, '$queryRaw'>,
  riderProfileId: string,
  limit: number,
  cursor: { at: Date; id: string; exact?: string } | null,
): Promise<ExactPageKey[]> {
  const boundary = cursor
    ? Prisma.sql`AND (p.created_at, p.id) < (${cursor.exact ?? cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
    : Prisma.empty;
  return db.$queryRaw<ExactPageKey[]>(Prisma.sql`
    SELECT p.id::text AS id, to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
    FROM wallet_payments p
    INNER JOIN rider_wallets w ON w.id = p.rider_wallet_id
    WHERE w.rider_profile_id = ${riderProfileId}::uuid
      AND p.method = 'GATEWAY'::wallet_payment_method
      AND p.provider = ${ECOCASH_PROVIDER}
      ${boundary}
    ORDER BY p.created_at DESC, p.id DESC
    LIMIT ${limit + 1}
  `);
}
