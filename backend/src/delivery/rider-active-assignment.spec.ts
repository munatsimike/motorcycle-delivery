import { mockExactPage } from '../common/exact-page.test-support.js';
import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { encodeListCursor } from '../common/list-cursor.js';
import {
  AssignmentReleaseReason,
  AssignmentStatus,
  CoordinateSource,
  Currency,
  DeliveryStatus,
} from '../generated/prisma/client.js';
import { RiderAccessGuard } from '../auth/rider-access.guard.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DispatchService, type ActiveAssignment } from './dispatch.service.js';
import { PlacesService } from './places.service.js';
import { RiderAssignmentController } from './rider-assignment.controller.js';

const NOW = new Date('2026-10-19T12:00:00.000Z');
const FRESH = new Date('2026-10-18T12:00:00.000Z');
const EXPIRED = new Date('2026-09-01T12:00:00.000Z');

describe('active rider assignment', () => {
  it('requires the rider guard and ignores any other rider id', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, RiderAssignmentController)).toBe('riders/me/assignments');
    expect(Reflect.getMetadata(GUARDS_METADATA, RiderAssignmentController)).toEqual([RiderAccessGuard]);
    expect(Reflect.getMetadata(METHOD_METADATA, RiderAssignmentController.prototype.active)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, RiderAssignmentController.prototype.active)).toBe('active');

    const seen: string[] = [];
    const controller = new RiderAssignmentController({
      async activeAssignment(actor: { riderProfileId: string }) {
        seen.push(actor.riderProfileId);
        return { assignment: null };
      },
    } as unknown as DispatchService);

    expect(() => controller.active({})).toThrow(ForbiddenException);
    const request = { rider: { userId: 'user-1', riderProfileId: 'profile-1' } };
    await controller.active(request);
    expect(seen).toEqual(['profile-1']);
  });

  it('returns only this rider accepted in-progress delivery', async () => {
    const service = serviceFor([
      row('other-assignment', 'other-profile', AssignmentStatus.ACCEPTED, DeliveryStatus.ASSIGNED, 'Other rider road'),
      row('offered', 'profile-1', AssignmentStatus.OFFERED, DeliveryStatus.SEARCHING, 'Open offer road'),
      row('released', 'profile-1', AssignmentStatus.RELEASED, DeliveryStatus.SEARCHING, 'Released road'),
      row('delivered', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.DELIVERED, 'Finished road'),
      row('cancelled', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.CANCELLED, 'Cancelled road'),
      row('failed', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.FAILED, 'Failed road'),
      row('active', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.PICKED_UP, '12 Samora Machel Avenue'),
    ]);

    const result = await service.activeAssignment(rider('profile-1'), NOW);

    expect(result.assignment?.assignmentId).toBe('active');
    expect(result.assignment?.deliveryId).toBe('delivery-active');
    expect(result.assignment?.status).toBe(DeliveryStatus.PICKED_UP);
    expect(result.assignment?.parcel).toEqual({
      description: 'Documents',
      size: 'SMALL',
      instructions: 'Keep dry',
    });
    expect(result.assignment?.pickup.address).toBe('12 Samora Machel Avenue');
    expect(result.assignment?.pickup.contactName).toBe('Pickup Person');
    expect(result.assignment?.pickup.contactPhone).toBe('+263771111111');
    expect(result.assignment?.dropoff.address).toBe('9 Nelson Mandela Avenue');
    expect(result.assignment?.dropoff.contactPhone).toBe('+263772222222');
    expect(result.assignment?.pickup.latitude).toBe('-17.8252000');
    expect(serialized(result.assignment)).not.toHaveProperty('customerId');
    expect(serialized(result.assignment)).not.toHaveProperty('idempotencyKey');
    expect(serialized(result.assignment)).not.toHaveProperty('acceptedPlatformFee');
    expect(JSON.stringify(result)).not.toContain('other-profile');
    expect(JSON.stringify(result)).not.toContain('customer-1');
  });

  it('returns the stored V2 status for a live assignment', async () => {
    const service = serviceFor([
      row('v2', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.RIDER_ASSIGNED, '12 Samora Machel Avenue'),
      row('collecting', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.COLLECTING, 'Collecting road'),
    ]);

    const result = await service.activeAssignment(rider('profile-1'), NOW);

    expect(result.assignment?.status).toBe(DeliveryStatus.RIDER_ASSIGNED);
    const listed = await service.liveAssignments(rider('profile-1'), NOW);
    expect(listed.assignments.map((assignment) => assignment.status)).toEqual([
      DeliveryStatus.RIDER_ASSIGNED,
      DeliveryStatus.COLLECTING,
    ]);
  });

  it('marks a customer-entered pickup as unresolved with null coordinates', async () => {
    const unresolved = row('unresolved', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.RIDER_ASSIGNED, 'Unresolved road', FRESH, { pickupUnresolved: true });
    const service = serviceFor([unresolved]);

    const active = await service.activeAssignment(rider('profile-1'), NOW);
    expect(active.assignment?.pickup).toMatchObject({
      address: 'Unresolved road',
      latitude: null,
      longitude: null,
      unresolvedAddress: true,
    });
  });

  it('guides from a rider fix to an exact drop-off after an unresolved pickup', async () => {
    const assignment = row('unresolved-pickup', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.COLLECTED, 'Blue gate', new Date(), { pickupUnresolved: true });
    const dispatch = serviceFor([assignment]);
    const calls: number[][] = [];
    const places = {
      async deliveryRoute(...coords: number[]) {
        calls.push(coords);
        return { line: [] };
      },
    } as unknown as PlacesService;
    const controller = new RiderAssignmentController(dispatch, null, places);
    const request = { rider: { userId: 'user-1', riderProfileId: 'profile-1' } };
    expect(await controller.deliveryRoute(request, 'unresolved-pickup')).toEqual({ geometry: '', line: [] });
    expect(calls).toHaveLength(0);
    await controller.deliveryRoute(request, 'unresolved-pickup', '-17.83', '31.05', '1');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 2)).toEqual([-17.83, 31.05]);
  });

  it('selects the earliest live assignment using the list order', async () => {
    const service = serviceFor([
      row('later', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.COLLECTING, 'Later road', FRESH, {}, new Date('2026-10-20T12:00:00.000Z')),
      row('earlier', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.RIDER_ASSIGNED, 'Earlier road', FRESH, {}, new Date('2026-10-18T12:00:00.000Z')),
    ]);

    const active = await service.activeAssignment(rider('profile-1'), NOW);
    const listed = await service.liveAssignments(rider('profile-1'), NOW);

    expect(active.assignment?.assignmentId).toBe('earlier');
    expect(listed.assignments.map((assignment) => assignment.assignmentId)).toEqual(['earlier', 'later']);
  });

  it('returns assignment null when nothing is resumable', async () => {
    const service = serviceFor([
      row('delivered', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.DELIVERED, 'Finished road'),
      row('released', 'profile-1', AssignmentStatus.RELEASED, DeliveryStatus.SEARCHING, 'Released road'),
    ]);

    await expect(service.activeAssignment(rider('profile-1'), NOW)).resolves.toEqual({ assignment: null });
    await expect(service.activeAssignment(rider('nobody'), NOW)).resolves.toEqual({ assignment: null });
  });

  it('withholds coordinates that are already due for deletion', async () => {
    const service = serviceFor([
      row('active', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.ASSIGNED, '12 Samora Machel Avenue', EXPIRED),
    ]);

    const result = await service.activeAssignment(rider('profile-1'), NOW);

    expect(result.assignment?.pickup.address).toBe('12 Samora Machel Avenue');
    expect(result.assignment?.pickup.latitude).toBeNull();
    expect(result.assignment?.pickup.longitude).toBeNull();
    expect(result.assignment?.pickup.unresolvedAddress).toBeUndefined();
    expect(result.assignment?.dropoff.latitude).toBeNull();
    expect(result.assignment?.dropoff.longitude).toBeNull();
    expect(JSON.stringify(result)).not.toContain('-17.8252000');
    expect(JSON.stringify(result)).not.toContain('31.0335000');
  });

  it('returns the accepted bid, service class, and deadline without the suggested price', async () => {
    const deliverBy = new Date('2026-10-25T16:00:00.000Z');
    const service = serviceFor([
      row('flexible', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.RIDER_ASSIGNED, 'Flexible road', FRESH, {
        serviceClass: 'FLEXIBLE',
        deliverBy,
        acceptedBidAmount: '12.50',
        price: '9.99',
      }),
      row('express', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.COLLECTING, 'Express road', FRESH, {
        serviceClass: 'EXPRESS',
        deliverBy,
        acceptedBidAmount: { toFixed: () => '8.00' },
        price: '20.00',
      }),
      row('legacy', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.ASSIGNED, 'Legacy road'),
    ]);

    const listed = await service.liveAssignments(rider('profile-1'), NOW);

    expect(listed.assignments.map((assignment) => assignment.serviceClass)).toEqual(['FLEXIBLE', 'EXPRESS', null]);
    expect(listed.assignments[0]).toMatchObject({
      deliverBy: '2026-10-25T16:00:00.000Z',
      agreedPrice: '12.50',
      distanceMeters: 1_500,
      createdAt: FRESH.toISOString(),
    });
    expect(listed.assignments[1]?.agreedPrice).toBe('8.00');
    expect(listed.assignments[2]).toMatchObject({ deliverBy: null, agreedPrice: null, serviceClass: null });
    const encoded = JSON.stringify(listed);
    expect(encoded).not.toContain('9.99');
    expect(encoded).not.toContain('20.00');
    expect(encoded).not.toContain('suggestedPrice');
  });

  it('returns this rider completed marketplace and V1 deliveries newest first', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, RiderAssignmentController.prototype.completed)).toBe('completed');
    expect(Reflect.getMetadata(METHOD_METADATA, RiderAssignmentController.prototype.completed)).toBe(RequestMethod.GET);
    const service = serviceFor([
      row('older-market', 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Older market road', FRESH, {
        serviceClass: 'FLEXIBLE',
        acceptedBidAmount: '10.00',
        completedAt: new Date('2026-10-18T08:00:00.000Z'),
      }),
      row('newer-v1', 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Newer legacy road', FRESH, {
        completedAt: new Date('2026-10-20T08:00:00.000Z'),
      }),
      row('active', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.PICKED_UP, 'Active road'),
      row('pending', 'profile-1', AssignmentStatus.OFFERED, DeliveryStatus.SEARCHING, 'Pending road'),
      row('accepted-delivered', 'profile-1', AssignmentStatus.ACCEPTED, DeliveryStatus.DELIVERED, 'Unclosed road'),
      row('cancelled', 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.CANCELLED, 'Cancelled road'),
      row('failed', 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.FAILED, 'Failed road'),
      row('released', 'profile-1', AssignmentStatus.RELEASED, DeliveryStatus.DELIVERED, 'Released road'),
      row('other', 'other-profile', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Other rider road', FRESH, {
        completedAt: new Date('2026-10-21T08:00:00.000Z'),
      }),
    ]);

    const listed = await service.completedAssignments(rider('profile-1'), NOW);

    expect(listed.assignments.map((assignment) => assignment.assignmentId)).toEqual(['newer-v1', 'older-market']);
    expect(listed.assignments[0]).toMatchObject({
      status: DeliveryStatus.DELIVERED,
      serviceClass: null,
      completedAt: '2026-10-20T08:00:00.000Z',
      pickup: { address: 'Newer legacy road' },
    });
    expect(listed.assignments[1]).toMatchObject({
      serviceClass: 'FLEXIBLE',
      agreedPrice: '10.00',
      completedAt: '2026-10-18T08:00:00.000Z',
    });
    const encoded = JSON.stringify(listed);
    expect(encoded).not.toContain('other-profile');
    expect(encoded).not.toContain('Active road');
    expect(encoded).not.toContain('Cancelled road');
    expect(encoded).not.toContain('Failed road');
    expect(encoded).not.toContain('Pending road');
    expect((await service.liveAssignments(rider('profile-1'), NOW)).assignments.map((assignment) => assignment.assignmentId)).toEqual(['active']);
  });

  it('pages completed deliveries by completed time and id without sharing another rider cursor', async () => {
    const sameTime = new Date('2026-10-19T08:00:00.000Z');
    const newer = '018f5b4a-7c3a-7c3a-8c3a-0000000000b2';
    const tied = '018f5b4a-7c3a-7c3a-8c3a-0000000000a1';
    const older = '018f5b4a-7c3a-7c3a-8c3a-000000000018';
    const other = '018f5b4a-7c3a-7c3a-8c3a-000000000099';
    const missing = '018f5b4a-7c3a-7c3a-8c3a-000000000098';
    const service = serviceFor([
      row(newer, 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'B road', FRESH, { completedAt: sameTime }),
      row(tied, 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'A road', FRESH, { completedAt: sameTime }),
      row(older, 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Older road', FRESH, {
        completedAt: new Date('2026-10-18T08:00:00.000Z'),
      }),
      row(other, 'other-profile', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Other road', FRESH, {
        completedAt: new Date('2026-10-21T08:00:00.000Z'),
      }),
    ]);

    const first = await service.completedAssignmentsPage(rider('profile-1'), '1', undefined, NOW);
    expect(first.assignments.map((assignment) => assignment.assignmentId)).toEqual([newer]);
    expect(first.assignments[0]?.completedAt).toBe(sameTime.toISOString());
    expect(first.nextCursor).toBe(encodeListCursor(sameTime, newer));
    const second = await service.completedAssignmentsPage(rider('profile-1'), '1', first.nextCursor, NOW);
    expect(second.assignments.map((assignment) => assignment.assignmentId)).toEqual([tied]);
    const deleted = encodeListCursor(sameTime, missing);
    const afterDeleted = await service.completedAssignmentsPage(rider('profile-1'), '20', deleted, NOW);
    expect(afterDeleted.assignments.map((assignment) => assignment.assignmentId)).toEqual([older]);
    const last = await service.completedAssignmentsPage(rider('profile-1'), '20', second.nextCursor, NOW);
    expect(last.assignments.map((assignment) => assignment.assignmentId)).toEqual([older]);
    expect(last.nextCursor).toBeNull();
    const empty = await service.completedAssignmentsPage(rider('nobody'), undefined, undefined, NOW);
    expect(empty).toEqual({ assignments: [], nextCursor: null });
    const otherCursor = encodeListCursor(new Date('2026-10-21T08:00:00.000Z'), other);
    const isolated = await service.completedAssignmentsPage(rider('profile-1'), '20', otherCursor, NOW);
    expect(isolated.assignments.map((assignment) => assignment.assignmentId)).toEqual([newer, tied, older]);
    await expect(service.completedAssignmentsPage(rider('profile-1'), '1', other, NOW)).rejects.toThrow('Invalid cursor');
    await expect(service.completedAssignmentsPage(rider('profile-1'), '0', undefined, NOW)).rejects.toThrow('Invalid page limit');
  });

  it('keeps this rider cancelled assignment after another rider delivers it', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, RiderAssignmentController.prototype.historyPage)).toBe('history/page');
    const delivered = '018f5b4a-7c3a-7c3a-8c3a-0000000000d1';
    const riderCancelled = '018f5b4a-7c3a-7c3a-8c3a-0000000000c2';
    const customerCancelled = '018f5b4a-7c3a-7c3a-8c3a-0000000000c1';
    const reassigned = '018f5b4a-7c3a-7c3a-8c3a-0000000000c3';
    const offered = '018f5b4a-7c3a-7c3a-8c3a-0000000000c4';
    const other = '018f5b4a-7c3a-7c3a-8c3a-000000000099';
    const service = serviceFor([
      row(delivered, 'profile-1', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Finished road', FRESH, {
        completedAt: new Date('2026-10-18T08:00:00.000Z'),
        serviceClass: 'EXPRESS',
        assignmentServiceClass: 'FLEXIBLE',
        acceptedBidAmount: '10.00',
      }),
      row(riderCancelled, 'profile-1', AssignmentStatus.RELEASED, DeliveryStatus.CANCELLED, 'Rider cancelled road', FRESH, {
        releasedAt: new Date('2026-10-20T08:00:00.000Z'),
        releaseReason: AssignmentReleaseReason.RIDER_CANCELLED,
        cancellationNote: 'Bike would not start',
      }),
      row(customerCancelled, 'profile-1', AssignmentStatus.RELEASED, DeliveryStatus.CANCELLED, 'Customer cancelled road', FRESH, {
        releasedAt: new Date('2026-10-19T08:00:00.000Z'),
        releaseReason: AssignmentReleaseReason.CUSTOMER_CANCELLED,
      }),
      row(reassigned, 'profile-1', AssignmentStatus.RELEASED, DeliveryStatus.DELIVERED, 'Later completed by someone else', FRESH, {
        releasedAt: new Date('2026-10-21T08:00:00.000Z'),
        releaseReason: AssignmentReleaseReason.VEHICLE_PROBLEM,
      }),
      row(offered, 'profile-1', AssignmentStatus.CANCELLED, DeliveryStatus.SEARCHING, 'Offer that was never accepted'),
      row(other, 'other-profile', AssignmentStatus.COMPLETED, DeliveryStatus.DELIVERED, 'Other rider road', FRESH, {
        completedAt: new Date('2026-10-22T08:00:00.000Z'),
      }),
    ]);

    const page = await service.historyAssignmentsPage(rider('profile-1'), '2', undefined, 'all', NOW);
    expect(page.assignments.map((assignment) => assignment.assignmentId)).toEqual([reassigned, riderCancelled]);
    expect(page.assignments[0]).toMatchObject({
      status: 'CANCELLED',
      cancelledBy: 'Rider',
      cancellationReason: 'Vehicle problem',
      completedAt: null,
      pickup: { address: 'Later completed by someone else' },
    });
    expect(page.assignments[1]).toMatchObject({
      status: 'CANCELLED',
      cancelledBy: 'Rider',
      cancellationReason: 'Rider cancelled',
      cancellationNote: 'Bike would not start',
      pickup: { contactPhone: '', instructions: null, address: 'Rider cancelled road', contactName: 'Pickup Person' },
      dropoff: { contactPhone: '', instructions: null },
      parcel: { instructions: null, description: 'Documents' },
    });
    expect(JSON.stringify(page.assignments[1])).not.toContain('+26377');
    expect(page.nextCursor).toBeTruthy();
    const rest = await service.historyAssignmentsPage(rider('profile-1'), '20', page.nextCursor, undefined, NOW);
    expect(rest.assignments.map((assignment) => assignment.assignmentId)).toEqual([customerCancelled, delivered]);
    expect(rest.assignments[0]).toMatchObject({ status: 'CANCELLED', cancelledBy: 'Customer', cancellationReason: 'Customer cancelled', cancellationNote: null });
    expect(rest.assignments[1]).toMatchObject({
      status: 'DELIVERED',
      cancelledBy: null,
      cancellationNote: null,
      completedAt: '2026-10-18T08:00:00.000Z',
      serviceClass: 'FLEXIBLE',
      pickup: { contactPhone: '+263771111111', instructions: 'Call on arrival' },
      parcel: { instructions: 'Keep dry' },
    });
    expect(rest.nextCursor).toBeNull();

    const deliveredOnly = await service.historyAssignmentsPage(rider('profile-1'), '1', undefined, 'delivered', NOW);
    expect(deliveredOnly.assignments.map((assignment) => assignment.assignmentId)).toEqual([delivered]);
    expect(deliveredOnly.nextCursor).toBeNull();
    const cancelledOnly = await service.historyAssignmentsPage(rider('profile-1'), '1', undefined, 'cancelled', NOW);
    expect(cancelledOnly.assignments.map((assignment) => assignment.assignmentId)).toEqual([reassigned]);
    const afterNewestCancel = await service.historyAssignmentsPage(rider('profile-1'), '20', cancelledOnly.nextCursor, 'cancelled', NOW);
    expect(afterNewestCancel.assignments.map((assignment) => assignment.assignmentId)).toEqual([riderCancelled, customerCancelled]);

    const isolated = await service.historyAssignmentsPage(rider('profile-1'), '20', encodeListCursor(new Date('2026-10-22T08:00:00.000Z'), other), 'all', NOW);
    expect(isolated.assignments.map((assignment) => assignment.assignmentId)).toEqual([reassigned, riderCancelled, customerCancelled, delivered]);
    expect(JSON.stringify(isolated)).not.toContain('Other rider road');
    expect(JSON.stringify(page)).not.toContain('Offer that was never accepted');
    await expect(service.historyAssignmentsPage(rider('profile-1'), '20', undefined, 'open', NOW)).rejects.toThrow('Invalid history status');
    const completed = await service.completedAssignmentsPage(rider('profile-1'), '20', undefined, NOW);
    expect(completed.assignments.map((assignment) => assignment.assignmentId)).toEqual([delivered]);
    expect(completed.assignments[0]).toMatchObject({
      serviceClass: 'EXPRESS',
      pickup: { contactPhone: '+263771111111' },
      parcel: { instructions: 'Keep dry' },
    });
    expect(Reflect.getMetadata(PATH_METADATA, RiderAssignmentController.prototype.historyAssignment)).toBe('history/:assignmentId');
    const detail = await service.historyAssignment(rider('profile-1'), riderCancelled, NOW);
    expect(detail.assignment).toMatchObject({
      assignmentId: riderCancelled,
      status: 'CANCELLED',
      cancellationReason: 'Rider cancelled',
      cancellationNote: 'Bike would not start',
      pickup: { contactPhone: '' },
    });
    const kept = await service.historyAssignment(rider('profile-1'), reassigned, NOW);
    expect(kept.assignment.status).toBe('CANCELLED');
    expect(kept.assignment.deliveryId).toBe(`delivery-${reassigned}`);
    await expect(service.historyAssignment(rider('other-profile'), riderCancelled, NOW)).rejects.toThrow('Delivery not found');
    await expect(service.historyAssignment(rider('profile-1'), offered, NOW)).rejects.toThrow('Delivery not found');
    await expect(service.historyAssignment(rider('profile-1'), 'not-an-assignment', NOW)).rejects.toThrow('Delivery not found');
  });
});

describe('pickup route', () => {
  const request = { rider: { userId: 'user-1', riderProfileId: 'profile-1' } };

  it('returns the stored pickup driving geometry and does not invent a line when routing fails', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, RiderAssignmentController.prototype.pickupRoute)).toBe(':assignmentId/pickup-route');
    expect(Reflect.getMetadata(METHOD_METADATA, RiderAssignmentController.prototype.pickupRoute)).toBe(RequestMethod.GET);
    const queries: Array<{ pickupLatitude: number; riderLatitude: number }> = [];
    const controller = new RiderAssignmentController({
      async liveAssignments() {
        return {
          assignments: [{
            assignmentId: 'assignment-1',
            deliveryId: 'delivery-1',
            status: 'RIDER_ASSIGNED',
            pickup: { latitude: '-17.8252000', longitude: '31.0335000' },
          }],
        };
      },
    } as unknown as DispatchService, {
      async lookup(query: { pickupLatitude: number; riderLatitude: number }) {
        queries.push(query);
        return {
          metres: 1200,
          seconds: 180,
          line: [
            { latitude: -17.83, longitude: 31.04 },
            { latitude: -17.8252, longitude: 31.0335 },
          ],
        };
      },
    });

    const route = await controller.pickupRoute(request, 'assignment-1', '-17.83', '31.04');

    expect(queries[0]).toMatchObject({
      pickupLatitude: -17.8252,
      riderLatitude: -17.83,
      deliveryId: 'delivery-1',
      leg: 'collection',
      audience: 'rider',
    });
    expect(route.line).toHaveLength(2);
    expect(route.geometry.length).toBeGreaterThan(0);
    expect(route).toMatchObject({ metres: 1200, seconds: 180 });

    const failed = new RiderAssignmentController({
      async liveAssignments() {
        return { assignments: [{ assignmentId: 'assignment-1', status: 'RIDER_ASSIGNED', pickup: { latitude: '-17.82', longitude: '31.05' } }] };
      },
    } as unknown as DispatchService, {
      async lookup() {
        return null;
      },
    });
    expect(await failed.pickupRoute(request, 'assignment-1', '-17.83', '31.04')).toEqual({ geometry: '', line: [] });
    await expect(failed.pickupRoute(request, 'assignment-1', 'south', '31.04')).rejects.toThrow('Enter a valid location');
  });

  it('does not serve a cached route after the assignment is completed, cancelled, or reassigned', async () => {
    let status = 'DELIVERED';
    const calls: string[] = [];
    const controller = new RiderAssignmentController({
      async liveAssignments() {
        return {
          assignments: status === 'REASSIGNED' ? [] : [{
            assignmentId: 'assignment-1',
            deliveryId: 'delivery-1',
            status,
            pickup: { latitude: '-17.8252000', longitude: '31.0335000' },
            dropoff: { latitude: '-17.8200000', longitude: '31.0400000' },
          }],
        };
      },
    } as unknown as DispatchService, {
      async lookup() {
        calls.push('lookup');
        return {
          metres: 500,
          seconds: 60,
          line: [
            { latitude: -17.83, longitude: 31.04 },
            { latitude: -17.8252, longitude: 31.0335 },
            { latitude: -17.82, longitude: 31.04 },
          ],
        };
      },
      forgetDelivery(deliveryId: string) {
        calls.push(`forget:${deliveryId}`);
      },
    });
    expect(await controller.pickupRoute(request, 'assignment-1', '-17.83', '31.04')).toEqual({ geometry: '', line: [] });
    expect(await controller.deliveryRoute(request, 'assignment-1', '-17.83', '31.04', '1')).toEqual({ geometry: '', line: [] });
    status = 'REASSIGNED';
    await expect(controller.pickupRoute(request, 'assignment-1', '-17.83', '31.04')).rejects.toThrow('Delivery not found');
    expect(await controller.deliveryRoute(request, 'assignment-1', '-17.83', '31.04', '1')).toEqual({ geometry: '', line: [] });
    expect(calls).toEqual(['forget:delivery-1', 'forget:delivery-1']);
  });
});

describe('delivery route', () => {
  const request = { rider: { userId: 'user-1', riderProfileId: 'profile-1' } };

  it('injects PlacesService and returns its road between pickup and drop-off', async () => {
    const declared = Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, RiderAssignmentController) as Array<{ index: number; param: unknown }>;
    expect(declared).toContainEqual({ index: 2, param: PlacesService });
    const origins: number[][] = [];
    let status = 'COLLECTED';
    const controller = new RiderAssignmentController({
      async liveAssignments() {
        return {
          assignments: [{
            assignmentId: 'assignment-1',
            status,
            pickup: { latitude: '-17.8252000', longitude: '31.0335000' },
            dropoff: { latitude: '-17.8200000', longitude: '31.0400000' },
          }],
        };
      },
    } as unknown as DispatchService, null, {
      async deliveryRoute(originLatitude: number, originLongitude: number, dropoffLatitude: number, dropoffLongitude: number) {
        origins.push([originLatitude, originLongitude, dropoffLatitude, dropoffLongitude]);
        return {
          line: [
            { latitude: originLatitude, longitude: originLongitude },
            { latitude: -17.823, longitude: 31.036 },
            { latitude: dropoffLatitude, longitude: dropoffLongitude },
          ],
        };
      },
    } as unknown as PlacesService);

    const route = await controller.deliveryRoute(request, 'assignment-1');

    expect(route.line.length).toBeGreaterThan(2);
    expect(route.geometry.length).toBeGreaterThan(0);
    expect(origins[0]).toEqual([-17.8252, 31.0335, -17.82, 31.04]);
    await controller.deliveryRoute(request, 'assignment-1', '-17.8300', '31.0500');
    expect(origins[1]).toEqual([-17.83, 31.05, -17.82, 31.04]);
    status = 'OUT_FOR_DELIVERY';
    await controller.deliveryRoute(request, 'assignment-1', '-17.8300', '31.0500');
    expect(origins[2]).toEqual([-17.8252, 31.0335, -17.82, 31.04]);
    const missing = new RiderAssignmentController({
      async liveAssignments() {
        return {
          assignments: [{
            assignmentId: 'assignment-1',
            status: 'COLLECTED',
            pickup: { latitude: '-17.8252000', longitude: '31.0335000' },
            dropoff: { latitude: '-17.8200000', longitude: '31.0400000' },
          }],
        };
      },
    } as unknown as DispatchService);
    expect(await missing.deliveryRoute(request, 'assignment-1')).toEqual({ geometry: '', line: [] });
  });

  it('keeps the full road and manoeuvres on the rider route', async () => {
    const line = [
      { latitude: -17.8252, longitude: 31.0335 },
      { latitude: -17.82, longitude: 31.04 },
    ];
    const path = [...line, { latitude: -17.822, longitude: 31.037 }];
    const steps = [{ text: 'Turn right', type: 'right', streets: ['Jason Moyo Avenue'], metres: 900, seconds: 120, fromIndex: 0, toIndex: 2, latitude: -17.8252, longitude: 31.0335 }];
    const controller = new RiderAssignmentController({
      async liveAssignments() {
        return {
          assignments: [{
            assignmentId: 'assignment-1',
            status: 'COLLECTED',
            pickup: { latitude: '-17.8252000', longitude: '31.0335000' },
            dropoff: { latitude: '-17.8200000', longitude: '31.0400000' },
          }],
        };
      },
    } as unknown as DispatchService, null, {
      async deliveryRoute() {
        return { line, path, steps, metres: 900, seconds: 120 };
      },
    } as unknown as PlacesService);

    const route = await controller.deliveryRoute(request, 'assignment-1');

    expect(route).toMatchObject({ line, path, steps, metres: 900, seconds: 120 });
    expect(route.geometry.length).toBeGreaterThan(0);
  });

  it('uses the shared leg cache for a rider fix and keeps the stored preview on Places', async () => {
    const lookups: Array<{ deliveryId?: string; leg?: string; audience?: string; pickupLatitude: number }> = [];
    const origins: number[][] = [];
    const controller = new RiderAssignmentController({
      async liveAssignments() {
        return {
          assignments: [{
            assignmentId: 'assignment-1',
            deliveryId: 'delivery-1',
            status: 'COLLECTED',
            pickup: { latitude: '-17.8252000', longitude: '31.0335000' },
            dropoff: { latitude: '-17.8200000', longitude: '31.0400000' },
          }],
        };
      },
    } as unknown as DispatchService, {
      async lookup(query: { deliveryId?: string; leg?: string; audience?: string; pickupLatitude: number }) {
        lookups.push(query);
        return {
          metres: 800,
          seconds: 90,
          line: [
            { latitude: -17.83, longitude: 31.05 },
            { latitude: -17.825, longitude: 31.045 },
            { latitude: -17.82, longitude: 31.04 },
          ],
          path: [
            { latitude: -17.83, longitude: 31.05 },
            { latitude: -17.825, longitude: 31.045 },
            { latitude: -17.822, longitude: 31.042 },
            { latitude: -17.82, longitude: 31.04 },
          ],
          steps: [{ text: 'Continue', type: 'straight', streets: [], metres: 800, seconds: 90, fromIndex: 0, toIndex: 3, latitude: -17.83, longitude: 31.05 }],
        };
      },
      forgetDelivery() {},
    }, {
      async deliveryRoute(originLatitude: number, originLongitude: number, dropoffLatitude: number, dropoffLongitude: number) {
        origins.push([originLatitude, originLongitude, dropoffLatitude, dropoffLongitude]);
        return {
          line: [
            { latitude: originLatitude, longitude: originLongitude },
            { latitude: dropoffLatitude, longitude: dropoffLongitude },
          ],
          metres: 1_400,
          seconds: 200,
        };
      },
    } as unknown as PlacesService);

    const guided = await controller.deliveryRoute(request, 'assignment-1', '-17.8300', '31.0500', '1', '12');
    expect(origins).toEqual([]);
    expect(lookups[0]).toMatchObject({
      deliveryId: 'delivery-1',
      leg: 'dropoff',
      audience: 'rider',
      pickupLatitude: -17.82,
      accuracyMetres: 12,
    });
    expect(guided.line).toHaveLength(3);
    expect(guided).toMatchObject({ metres: 800, seconds: 90 });
    expect(guided.path).toHaveLength(4);

    const omitted = await controller.deliveryRoute(request, 'assignment-1', '-17.8300', '31.0500', '1');
    expect(lookups.at(-1)).toMatchObject({ accuracyMetres: null });
    const invalid = await controller.deliveryRoute(request, 'assignment-1', '-17.8300', '31.0500', '1', '-4');
    expect(lookups.at(-1)).toMatchObject({ accuracyMetres: null });
    expect(invalid.line?.length ?? 0).toBeGreaterThan(1);

    const preview = await controller.deliveryRoute(request, 'assignment-1');
    expect(origins).toEqual([[-17.8252, 31.0335, -17.82, 31.04]]);
    expect(preview.line).toHaveLength(2);
    expect(lookups).toHaveLength(3);

    const closed = new RiderAssignmentController({
      async liveAssignments() {
        return { assignments: [] };
      },
    } as unknown as DispatchService, {
      async lookup() {
        throw new Error('cancelled delivery must not route');
      },
      forgetDelivery() {},
    }, {
      async deliveryRoute() {
        throw new Error('cancelled delivery must not route');
      },
    } as unknown as PlacesService);
    expect(await closed.deliveryRoute(request, 'assignment-1', '-17.83', '31.05')).toEqual({ geometry: '', line: [] });
    await expect(closed.pickupRoute(request, 'assignment-1', '-17.83', '31.05')).rejects.toThrow('Delivery not found');
  });
});

function serialized(assignment: ActiveAssignment | null): Record<string, unknown> {
  return JSON.parse(JSON.stringify(assignment)) as Record<string, unknown>;
}

function rider(riderProfileId: string) {
  return { userId: 'user-1', riderProfileId };
}

type AssignmentQuery = {
  id?: string | { in: string[] };
  riderProfileId?: string;
  status?: AssignmentStatus | { in: AssignmentStatus[] };
  completedAt?: { not: null };
  delivery?: { status?: DeliveryStatus | { in?: DeliveryStatus[] } };
  AND?: Array<{ OR?: Array<{ completedAt?: Date | { lt?: Date }; id?: { lt?: string } }> }>;
};

function matchesAssignment(entry: ReturnType<typeof row>, where?: AssignmentQuery) {
  if (!where) return true;
  const statuses = where.delivery?.status;
  const deliveryStatus = statuses && typeof statuses === 'object' && 'in' in statuses ? statuses.in : undefined;
  const keyset = where.AND?.every((clause) => !clause.OR || clause.OR.some((branch) => {
    const time = entry.completedAt?.getTime();
    const timeOk = branch.completedAt instanceof Date
      ? time === branch.completedAt.getTime()
      : branch.completedAt?.lt !== undefined && time !== undefined && time < branch.completedAt.lt.getTime();
    const idOk = branch.id?.lt === undefined || entry.id < branch.id.lt;
    return timeOk && idOk;
  })) ?? true;
  return (where.id === undefined || (typeof where.id === 'string' ? entry.id === where.id : where.id.in.includes(entry.id)))
    && (where.riderProfileId === undefined || entry.riderProfileId === where.riderProfileId)
    && (where.status === undefined || (typeof where.status === 'string' ? entry.status === where.status : where.status.in.includes(entry.status)))
    && (where.completedAt?.not !== null || entry.completedAt != null)
    && keyset
    && (deliveryStatus ? deliveryStatus.includes(entry.delivery.status) : statuses === undefined || entry.delivery.status === statuses);
}

function serviceFor(rows: ReturnType<typeof row>[]) {
  const indexed = rows.map((entry, index) => ({
    ...entry,
    createdAt: entry.createdAt ?? new Date(index),
  }));
  const prisma = {
    async $queryRaw(query: { strings?: string[]; values: unknown[] }) {
      const text = (query.strings ?? []).join(' ');
      if (text.includes('history_at')) {
        const owner = String(query.values[0]);
        const outcome = String(query.values[1]);
        const take = Number(query.values[query.values.length - 1]);
        const withCursor = query.values.length === 7;
        const cursor = withCursor ? String(query.values[4]) : null;
        const cursorId = withCursor ? String(query.values[5]) : null;
        const timeOf = (entry: ReturnType<typeof row>) => {
          if (entry.status === AssignmentStatus.COMPLETED && entry.completedAt && (outcome === 'ALL' || outcome === 'DELIVERED')) return entry.completedAt;
          if (entry.status === AssignmentStatus.RELEASED && entry.releasedAt && (outcome === 'ALL' || outcome === 'CANCELLED')) return entry.releasedAt;
          return null;
        };
        return mockExactPage({ values: [owner, ...(cursor && cursorId ? [cursor, cursorId] : []), take] }, indexed, entry => entry.riderProfileId, timeOf);
      }
      return mockExactPage(query, indexed.filter(row => row.status === AssignmentStatus.COMPLETED && row.delivery.status === DeliveryStatus.DELIVERED), row => row.riderProfileId, row => row.completedAt);
    },
    deliveryAssignment: {
      async findFirst(args?: { where?: AssignmentQuery }) {
        return indexed.find((entry) => matchesAssignment(entry, args?.where)) ?? null;
      },
      async findMany(args?: { where?: AssignmentQuery; orderBy?: unknown; take?: number }) {
        let rows = indexed.filter((entry) => matchesAssignment(entry, args?.where));
        if (args?.orderBy) {
          const byCompletion = Array.isArray(args.orderBy)
            && args.orderBy.some((item) => item && typeof item === 'object' && 'completedAt' in item);
          rows = [...rows].sort((left, right) => {
            const leftTime = (byCompletion ? left.completedAt ?? left.createdAt : left.createdAt).getTime();
            const rightTime = (byCompletion ? right.completedAt ?? right.createdAt : right.createdAt).getTime();
            const byTime = byCompletion ? rightTime - leftTime : leftTime - rightTime;
            if (byTime !== 0) return byTime;
            return byCompletion
              ? (left.id < right.id ? 1 : left.id > right.id ? -1 : 0)
              : (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
          });
        }
        return args?.take == null ? rows : rows.slice(0, args.take);
      },
    },
  };
  return new DispatchService(prisma as unknown as PrismaService);
}

function row(
  id: string,
  riderProfileId: string,
  status: AssignmentStatus,
  deliveryStatus: DeliveryStatus,
  pickupAddress: string,
  retrievedAt = FRESH,
  read: {
    serviceClass?: 'FLEXIBLE' | 'EXPRESS' | null;
    deliverBy?: Date | null;
    acceptedBidAmount?: string | { toFixed(digits: number): string } | null;
    price?: string;
    completedAt?: Date;
    releasedAt?: Date;
    releaseReason?: AssignmentReleaseReason;
    cancellationNote?: string;
    assignmentServiceClass?: 'FLEXIBLE' | 'EXPRESS' | null;
    pickupUnresolved?: boolean;
  } = {},
  assignmentCreatedAt?: Date,
) {
  return {
    id,
    riderProfileId,
    status,
    completedAt: read.completedAt ?? null,
    releasedAt: read.releasedAt ?? null,
    releaseReason: read.releaseReason ?? null,
    cancellationNote: read.cancellationNote ?? null,
    serviceClass: read.assignmentServiceClass ?? null,
    createdAt: assignmentCreatedAt,
    idempotencyKey: `key-${id}`,
    acceptedPlatformFee: '0.50',
    acceptedBidAmount: read.acceptedBidAmount ?? null,
    delivery: {
      id: `delivery-${id}`,
      customerId: 'customer-1',
      status: deliveryStatus,
      currency: Currency.USD,
      payer: 'SENDER',
      paymentMethod: 'CASH',
      parcelDescription: 'Documents',
      parcelSize: 'SMALL',
      parcelInstructions: 'Keep dry',
      pickupAddress,
      pickupLatitude: read.pickupUnresolved ? null : '-17.8252000',
      pickupLongitude: read.pickupUnresolved ? null : '31.0335000',
      pickupLandmark: 'Blue gate',
      pickupInstructions: 'Call on arrival',
      pickupContactName: 'Pickup Person',
      pickupContactPhone: '+263771111111',
      dropoffAddress: '9 Nelson Mandela Avenue',
      dropoffLatitude: '-17.8300000',
      dropoffLongitude: '31.0400000',
      dropoffLandmark: null,
      dropoffInstructions: null,
      recipientName: 'Recipient Person',
      recipientPhone: '+263772222222',
      createdAt: retrievedAt,
      updatedAt: read.completedAt,
      statusEvents: read.completedAt
        ? [{ newStatus: DeliveryStatus.DELIVERED, occurredAt: read.completedAt }]
        : [],
      distanceMeters: 1_500,
      price: read.price ?? '3.00',
      serviceClass: read.serviceClass ?? null,
      deliverBy: read.deliverBy ?? null,
      pickupCoordinateSource: read.pickupUnresolved ? CoordinateSource.CUSTOMER_ENTERED : CoordinateSource.GOOGLE_PLACES,
      pickupPlaceId: 'ChIJpickup',
      pickupCoordinateRetrievedAt: retrievedAt,
      pickupCoordinateRefreshAttemptedAt: null,
      dropoffCoordinateSource: CoordinateSource.GOOGLE_PLACES,
      dropoffPlaceId: 'ChIJdropoff',
      dropoffCoordinateRetrievedAt: retrievedAt,
      dropoffCoordinateRefreshAttemptedAt: null,
    },
  };
}
