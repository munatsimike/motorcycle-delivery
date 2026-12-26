import { BadRequestException } from '@nestjs/common';
import { Currency } from '../generated/prisma/client.js';
import { formatCents } from '../delivery/money.js';
import { reservationPortions } from './promotional-credit.js';
import { signedCentsFromDecimal } from './wallet-money.js';

export const EARNINGS_TIMEZONE = 'Africa/Harare';
export const EARNINGS_PAYMENT_NOTE =
  'Customers pay riders directly. This total is not a confirmed receipt.';

const PERIODS = ['today', 'week', 'month', 'year', 'custom'] as const;
export type EarningsPeriod = (typeof PERIODS)[number];
export type EarningsGrain = 'hour' | 'day' | 'month';
export type EarningsCustomRange = { from: string; to: string };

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
  series: EarningsSeriesPoint[];
};

export type EarningsSeriesPoint = {
  start: string;
  label: string;
  net: string;
  completedDeliveries: number;
};

export type EarningsReport = {
  timezone: typeof EARNINGS_TIMEZONE;
  period: EarningsPeriod;
  grain: EarningsGrain;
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
  throw new BadRequestException('Enter today, week, month, year, or custom');
}

export function readEarningsCustomRange(period: EarningsPeriod, from: unknown, to: unknown): EarningsCustomRange | undefined {
  if (period !== 'custom') {
    return undefined;
  }
  const start = readHarareDate(from);
  const end = readHarareDate(to);
  if (!start || !end) {
    throw new BadRequestException('Enter a custom range with from and to dates');
  }
  if (start > end) {
    throw new BadRequestException('The custom range start must be on or before the end');
  }
  return { from: start, to: end };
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

export function earningsWindow(
  period: EarningsPeriod,
  now: Date,
  custom?: EarningsCustomRange,
): { from: Date; to: Date } {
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
  if (period === 'year') {
    return {
      from: harareMidnight(local.year, 1, 1),
      to: harareMidnight(local.year + 1, 1, 1),
    };
  }
  if (period === 'custom') {
    if (!custom) {
      throw new BadRequestException('Enter a custom range with from and to dates');
    }
    const start = parseHarareDate(custom.from);
    const end = parseHarareDate(custom.to);
    const spanDays = Math.round((Date.UTC(end.year, end.month - 1, end.day) - Date.UTC(start.year, start.month - 1, start.day)) / 86_400_000) + 1;
    if (spanDays > 366) {
      throw new BadRequestException('Choose a custom range of 366 days or fewer');
    }
    const next = addDays(end, 1);
    return {
      from: harareMidnight(start.year, start.month, start.day),
      to: harareMidnight(next.year, next.month, next.day),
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

export function earningsGrain(period: EarningsPeriod, window: { from: Date; to: Date }): EarningsGrain {
  if (period === 'today') {
    return 'hour';
  }
  if (period === 'week' || period === 'month') {
    return 'day';
  }
  if (period === 'year') {
    return 'month';
  }
  const days = Math.round((window.to.getTime() - window.from.getTime()) / 86_400_000);
  if (days <= 1) {
    return 'hour';
  }
  if (days <= 62) {
    return 'day';
  }
  return 'month';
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
  custom?: EarningsCustomRange,
): EarningsReport {
  const window = earningsWindow(period, now, custom);
  const grain = earningsGrain(period, window);
  const totals = {
    USD: emptyTotal('USD'),
    ZWG: emptyTotal('ZWG'),
  };
  const series = {
    USD: emptySeries(window, grain, period, now),
    ZWG: emptySeries(window, grain, period, now),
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
    const point = series[earned.currency].get(bucketStart(row.completedAt, grain).toISOString());
    if (point) {
      point.completedDeliveries += 1;
      point.netCents += earned.grossCents - Math.max(0, earned.feeCents - earned.promoCents);
    }
  }
  const currencies = (currency ? [currency] : ['USD', 'ZWG'] as const).map((code) => formatTotal(totals[code], series[code]));
  return {
    timezone: EARNINGS_TIMEZONE,
    period,
    grain,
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

function formatTotal(
  total: ReturnType<typeof emptyTotal>,
  series: Map<string, { start: Date; label: string; netCents: number; completedDeliveries: number }>,
): EarningsCurrencyTotal {
  const effective = Math.max(0, total.feeCents - total.promoCents);
  return {
    currency: total.currency,
    completedDeliveries: total.completedDeliveries,
    gross: formatCents(total.grossCents),
    platformFees: formatCents(total.feeCents),
    promotionalCredits: formatCents(total.promoCents),
    effectivePlatformCharges: formatCents(effective),
    net: formatCents(total.grossCents - effective),
    series: [...series.values()].map((point) => ({
      start: point.start.toISOString(),
      label: point.label,
      net: formatCents(point.netCents),
      completedDeliveries: point.completedDeliveries,
    })),
  };
}

function emptySeries(
  window: { from: Date; to: Date },
  grain: EarningsGrain,
  period: EarningsPeriod,
  now: Date,
) {
  const points = new Map<string, { start: Date; label: string; netCents: number; completedDeliveries: number }>();
  const last = now < window.to ? now : new Date(window.to.getTime() - 1);
  let cursor = bucketStart(window.from, grain);
  while (cursor <= last && cursor < window.to) {
    points.set(cursor.toISOString(), {
      start: cursor,
      label: bucketLabel(cursor, grain, period),
      netCents: 0,
      completedDeliveries: 0,
    });
    cursor = nextBucket(cursor, grain);
  }
  return points;
}

function bucketStart(at: Date, grain: EarningsGrain): Date {
  const local = harareDate(at);
  if (grain === 'month') {
    return harareMidnight(local.year, local.month, 1);
  }
  if (grain === 'day') {
    return harareMidnight(local.year, local.month, local.day);
  }
  return new Date(harareMidnight(local.year, local.month, local.day).getTime() + harareHour(at) * 3_600_000);
}

function nextBucket(start: Date, grain: EarningsGrain): Date {
  if (grain === 'hour') {
    return new Date(start.getTime() + 3_600_000);
  }
  const local = harareDate(start);
  if (grain === 'day') {
    const next = addDays(local, 1);
    return harareMidnight(next.year, next.month, next.day);
  }
  const next = local.month === 12
    ? { year: local.year + 1, month: 1, day: 1 }
    : { year: local.year, month: local.month + 1, day: 1 };
  return harareMidnight(next.year, next.month, 1);
}

function bucketLabel(start: Date, grain: EarningsGrain, period: EarningsPeriod): string {
  const local = harareDate(start);
  if (grain === 'hour') {
    return String(harareHour(start)).padStart(2, '0');
  }
  if (grain === 'month') {
    return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][local.month - 1] ?? String(local.month);
  }
  if (period === 'week') {
    return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][local.weekday - 1] ?? String(local.day);
  }
  return String(local.day);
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

function readHarareDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const parsed = parseHarareDate(value);
  const stamp = `${parsed.year}-${String(parsed.month).padStart(2, '0')}-${String(parsed.day).padStart(2, '0')}`;
  return stamp === value ? value : null;
}

function parseHarareDate(value: string): { year: number; month: number; day: number } {
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) {
    throw new BadRequestException('Enter a custom range with from and to dates');
  }
  return { year, month, day };
}

function harareHour(at: Date): number {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: EARNINGS_TIMEZONE,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return Number(hour);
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
