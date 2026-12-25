import { BadRequestException } from '@nestjs/common';
import { Currency } from '../generated/prisma/client.js';
import { formatCents } from '../delivery/money.js';
import { reservationPortions } from './promotional-credit.js';
import { signedCentsFromDecimal } from './wallet-money.js';

export const EARNINGS_TIMEZONE = 'Africa/Harare';
export const EARNINGS_PAYMENT_NOTE =
  'Customers pay riders directly. This total is not a confirmed receipt.';

const PERIODS = ['today', 'week', 'month'] as const;
export type EarningsPeriod = (typeof PERIODS)[number];

type Money = string | { toFixed(digits: number): string } | null | undefined;

export type EarningsReservation = {
  status: string;
  amount: Money;
  promotionalAmount?: Money;
  walletAmount?: Money;
  currency: Currency | string;
  sourceCurrency?: Currency | string | null;
  sourceAmount?: Money;
};

export type EarningsAssignment = {
  riderProfileId: string;
  status: string;
  completedAt: Date | null;
  acceptedBidAmount: Money;
  acceptedCommissionAmount: Money;
  acceptedPlatformFee: Money;
  delivery: {
    status: string;
    currency: Currency | string;
    price: Money;
  };
  reservation?: EarningsReservation | null;
};

export type EarningsCurrencyTotal = {
  currency: 'USD' | 'ZWG';
  completedDeliveries: number;
  gross: string;
  platformFees: string;
  promotionalCredits: string;
  effectivePlatformCharges: string;
  net: string;
};

export type EarningsReport = {
  timezone: typeof EARNINGS_TIMEZONE;
  period: EarningsPeriod;
  from: string;
  to: string;
  currencies: EarningsCurrencyTotal[];
  paymentVerified: false;
  paymentNote: typeof EARNINGS_PAYMENT_NOTE;
};

export function readEarningsPeriod(value: unknown): EarningsPeriod {
  if (value === undefined || value === null || value === '') {
    return 'today';
  }
  if (typeof value === 'string' && (PERIODS as readonly string[]).includes(value)) {
    return value as EarningsPeriod;
  }
  throw new BadRequestException('Enter today, week, or month');
}

export function readEarningsCurrency(value: unknown): 'USD' | 'ZWG' | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (value === 'USD' || value === 'ZWG') {
    return value;
  }
  throw new BadRequestException('Enter USD or ZWG');
}

export function earningsWindow(period: EarningsPeriod, now: Date): { from: Date; to: Date } {
  const local = harareDate(now);
  if (period === 'today') {
    const tomorrow = addDays(local, 1);
    return { from: harareMidnight(local.year, local.month, local.day), to: harareMidnight(tomorrow.year, tomorrow.month, tomorrow.day) };
  }
  if (period === 'week') {
    const mondayOffset = (local.weekday + 6) % 7;
    const monday = addDays(local, -mondayOffset);
    const nextMonday = addDays(monday, 7);
    return {
      from: harareMidnight(monday.year, monday.month, monday.day),
      to: harareMidnight(nextMonday.year, nextMonday.month, nextMonday.day),
    };
  }
  const nextMonth = local.month === 12
    ? { year: local.year + 1, month: 1, day: 1 }
    : { year: local.year, month: local.month + 1, day: 1 };
  return {
    from: harareMidnight(local.year, local.month, 1),
    to: harareMidnight(nextMonth.year, nextMonth.month, nextMonth.day),
  };
}

export function assignmentEarnings(row: EarningsAssignment, riderProfileId: string): {
  currency: 'USD' | 'ZWG';
  grossCents: number;
  feeCents: number;
  promoCents: number;
} | null {
  if (
    row.riderProfileId !== riderProfileId
    || row.status !== 'COMPLETED'
    || row.delivery.status !== 'DELIVERED'
    || row.completedAt == null
  ) {
    return null;
  }
  const currency = row.delivery.currency === Currency.ZWG || row.delivery.currency === 'ZWG' ? 'ZWG' : 'USD';
  const grossCents = moneyCents(row.acceptedBidAmount ?? row.delivery.price);
  const feeCents = moneyCents(row.acceptedCommissionAmount ?? row.acceptedPlatformFee);
  if (grossCents == null || feeCents == null || feeCents > grossCents) {
    return null;
  }
  return {
    currency,
    grossCents,
    feeCents,
    promoCents: promotionalCreditCents(feeCents, currency, row.reservation ?? null),
  };
}

export function summarizeEarnings(
  riderProfileId: string,
  rows: EarningsAssignment[],
  period: EarningsPeriod,
  now: Date,
  currency: 'USD' | 'ZWG' | null,
): EarningsReport {
  const window = earningsWindow(period, now);
  const totals = {
    USD: emptyTotal('USD'),
    ZWG: emptyTotal('ZWG'),
  };
  for (const row of rows) {
    if (!row.completedAt || row.completedAt < window.from || row.completedAt >= window.to) {
      continue;
    }
    const earned = assignmentEarnings(row, riderProfileId);
    if (!earned) {
      continue;
    }
    const bucket = totals[earned.currency];
    bucket.completedDeliveries += 1;
    bucket.grossCents += earned.grossCents;
    bucket.feeCents += earned.feeCents;
    bucket.promoCents += earned.promoCents;
  }
  const currencies = (currency ? [currency] : ['USD', 'ZWG'] as const).map((code) => formatTotal(totals[code]));
  return {
    timezone: EARNINGS_TIMEZONE,
    period,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    currencies,
    paymentVerified: false,
    paymentNote: EARNINGS_PAYMENT_NOTE,
  };
}

function promotionalCreditCents(
  feeCents: number,
  deliveryCurrency: 'USD' | 'ZWG',
  reservation: EarningsReservation | null,
): number {
  if (feeCents === 0 || !reservation || reservation.status !== 'CAPTURED') {
    return 0;
  }
  const portions = reservationPortions({
    amount: reservation.amount ?? '0.00',
    promotionalAmount: reservation.promotionalAmount,
    walletAmount: reservation.walletAmount,
  });
  if (portions.promo <= 0) {
    return 0;
  }
  if (reservation.sourceAmount != null) {
    const sourceCurrency = reservation.sourceCurrency === 'ZWG' ? 'ZWG' : 'USD';
    const sourceCents = moneyCents(reservation.sourceAmount);
    if (sourceCurrency !== deliveryCurrency || sourceCents !== feeCents || portions.total <= 0) {
      return 0;
    }
    if (portions.promo >= portions.total) {
      return feeCents;
    }
    return allocatePromo(feeCents, portions.promo, portions.total);
  }
  const payingCurrency = reservation.currency === 'ZWG' ? 'ZWG' : 'USD';
  if (payingCurrency !== deliveryCurrency) {
    return 0;
  }
  return Math.min(feeCents, portions.promo);
}

function allocatePromo(feeCents: number, promoPaying: number, payingTotal: number): number {
  const scaled = feeCents * promoPaying;
  const cents = Math.floor(scaled / payingTotal);
  const remainder = scaled % payingTotal;
  return remainder * 2 >= payingTotal ? cents + 1 : cents;
}

function emptyTotal(currency: 'USD' | 'ZWG') {
  return { currency, completedDeliveries: 0, grossCents: 0, feeCents: 0, promoCents: 0 };
}

function formatTotal(total: ReturnType<typeof emptyTotal>): EarningsCurrencyTotal {
  const effective = Math.max(0, total.feeCents - total.promoCents);
  return {
    currency: total.currency,
    completedDeliveries: total.completedDeliveries,
    gross: formatCents(total.grossCents),
    platformFees: formatCents(total.feeCents),
    promotionalCredits: formatCents(total.promoCents),
    effectivePlatformCharges: formatCents(effective),
    net: formatCents(total.grossCents - effective),
  };
}

function moneyCents(value: Money): number | null {
  if (value == null) {
    return null;
  }
  try {
    const cents = signedCentsFromDecimal(value);
    return cents >= 0 ? cents : null;
  } catch {
    return null;
  }
}

function harareDate(at: Date): { year: number; month: number; day: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: EARNINGS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(at);
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[part(parts, 'weekday')];
  const year = Number(part(parts, 'year'));
  const month = Number(part(parts, 'month'));
  const day = Number(part(parts, 'day'));
  if (!weekday || !year || !month || !day) {
    throw new BadRequestException('The earnings period could not be calculated');
  }
  return { year, month, day, weekday };
}

function harareMidnight(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day, -2, 0, 0, 0));
}

function addDays(
  local: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((entry) => entry.type === type)?.value ?? '';
}
