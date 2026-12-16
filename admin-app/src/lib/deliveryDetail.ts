import { formatMotorcycleText } from './displayText';
import type { AdminAcceptance, DeliveryDetail } from './types';

const ACTIVE_DELIVERY = new Set([
  'ASSIGNED',
  'RIDER_ASSIGNED',
  'COLLECTING',
  'COLLECTED',
  'OUT_FOR_DELIVERY',
  'ARRIVED_AT_PICKUP',
  'PICKED_UP',
  'IN_TRANSIT',
  'ARRIVED_AT_DROPOFF',
]);

type Assignment = DeliveryDetail['assignments'][number];

export function assignedRider(delivery: DeliveryDetail): Assignment | null {
  const assignments = delivery.assignments ?? [];
  const withStatus = (status: string) => assignments.find((assignment) => assignment.status === status) ?? null;
  if (delivery.status === 'DELIVERED') return withStatus('COMPLETED') ?? withStatus('ACCEPTED');
  if (ACTIVE_DELIVERY.has(delivery.status)) return withStatus('ACCEPTED');
  if (delivery.status === 'CANCELLED') {
    const acceptedIds = new Set(delivery.acceptances.map((acceptance) => acceptance.assignmentId));
    return assignments.find((assignment) => assignment.status === 'RELEASED' && acceptedIds.has(assignment.id))
      ?? assignments.find((assignment) => assignment.status === 'RELEASED' && assignment.motorcycleId)
      ?? null;
  }
  return null;
}

export function motorcycleLabel(assignment: Assignment | null): string | null {
  const motorcycle = assignment?.motorcycle;
  if (!motorcycle) return null;
  const name = [formatMotorcycleText(motorcycle.make), formatMotorcycleText(motorcycle.model)].filter(Boolean).join(' ');
  const label = [name, motorcycle.registrationNumber, formatMotorcycleText(motorcycle.colour)].filter(Boolean).join(' · ');
  return label || null;
}

export function agreedBidAmount(delivery: DeliveryDetail): string | null {
  const current = delivery.activeAssignment
    ? delivery.acceptances.find((acceptance) => acceptance.assignmentId === delivery.activeAssignment?.id)
    : undefined;
  return current?.bidAmount ?? null;
}

export function commissionPercent(basisPoints: number | null): string {
  if (basisPoints === null) return 'Rate not recorded';
  const whole = Math.trunc(basisPoints / 100);
  const fraction = Math.abs(basisPoints % 100);
  return `${whole}.${String(fraction).padStart(2, '0')}%`;
}

export function commissionStateLabel(state: AdminAcceptance['commissionState']): string {
  if (state === 'RESERVED') return 'Reserved at acceptance';
  if (state === 'CAPTURED') return 'Captured after delivery';
  if (state === 'RELEASED') return 'Released after cancellation';
  if (state === 'NOT_RESERVED') return 'No commission was reserved';
  return 'Commission reservation is not recorded';
}

export function commissionStateTime(acceptance: AdminAcceptance): string | null {
  const reservation = acceptance.reservation;
  if (!reservation) return null;
  if (acceptance.commissionState === 'CAPTURED') return reservation.capturedAt;
  if (acceptance.commissionState === 'RELEASED') return reservation.releasedAt;
  if (acceptance.commissionState === 'RESERVED') return reservation.createdAt;
  return null;
}
