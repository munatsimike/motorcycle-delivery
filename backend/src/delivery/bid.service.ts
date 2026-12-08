import { exactPageKeys, orderedPageRows } from '../common/exact-page.js';
import { encodeListCursor, readKeysetCursor, type ListCursor } from '../common/list-cursor.js';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  BidStatus,
  Currency,
  DeliveryStatus,
  Prisma,
  MotorcycleVerificationStatus,
  ProfilePhotoStatus,
  RiderApprovalStatus,
  RiderAvailability,
  RiderClass,
} from '../generated/prisma/client.js';
import type { CustomerContext } from '../auth/customer-access.service.js';
import type { RiderContext } from '../auth/rider-access.service.js';
import { v2MarketplaceEnabled } from '../auth/v2-flags.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { finiteDistance } from './delivery-view.js';
import { centsFromDecimal, formatCents } from './money.js';
import { freshPickupCoords, knownRiderPoint, pickupDistanceMeters } from './customer-offer-distance.js';
import { approximateCustomerMapPoint } from './nearby-riders.query.js';
import { createGeoapifyClient, sampleRoadLine } from './geoapify.js';
import { PICKUP_APPROACH, type PickupApproachLookup } from './pickup-approach.js';
import { motorcycleForAcceptance } from '../rider/motorcycle-eligibility.js';
import { lockWalletOwner } from '../rider/wallet-lock.js';
import { marketplaceRateIsPositive } from '../rider/promotional-credit.js';
import { assertV2CommissionCapacity, currencyFeeCapacityOpen } from '../rider/wallet-ledger.js';
import { assertZwgOffersOpen, riderZwgOffersEnabled } from './exchange-rate.js';
import { commissionCents } from './commission-calculator.js';
import { closeUnassignedV2Deliveries, v2RequestRemainsOpen } from './v2-deadline.js';
import { expireDueV2Searches, expireLockedV2Search, v2SearchWindowElapsed, offerResponseElapsed, offerResponseDeadline } from './v2-search.js';
import { recordCustomerBidNotice } from './v2-outbox.js';
import { averageRating } from './rider-class.js';
import {
  deliveriesInsideDispatchRadius,
  lockRiderLocation,
  REQUEST_OUTSIDE_RADIUS,
  riderInsideDispatchRadius,
} from './dispatch-eligibility.js';
import { deliveryEstimate } from './delivery-view.js';
import { acceptsManualPrice, manualPriceDelivery } from './manual-price.js';

const MAX_BID_CENTS = 999_999_999_999;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BID_TX = { maxWait: 10_000, timeout: 20_000 } as const;

type StoredBid = {
  id: string;
  deliveryId: string;
  riderProfileId: string;
  amount: string | { toFixed(digits: number): string };
  currency: Currency;
  status: BidStatus;
  payloadHash: string | null;
  createdAt: Date;
};

export type PublicBid = {
  id: string;
  deliveryId: string;
  amount: string;
  amountCents: number;
  currency: Currency;
  status: BidStatus;
  createdAt: string;
  rider: {
    id: string;
    name: string;
    verified: boolean;
    completedDeliveries: number;
    averageRating: number | null;
    ratingCount: number;
    riderClass: RiderClass;
    distanceMeters: number | null;
    motorcycle: string | null;
    registrationNumber: string | null;
    hasProfilePhoto: boolean;
    pickupEtaSeconds: number | null;
    mapPoint: { latitude: number; longitude: number } | null;
  };
};

@Injectable()
export class BidService {
  private readonly pickupApproach: PickupApproachLookup;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PICKUP_APPROACH) pickupApproach?: PickupApproachLookup,
  ) {
    this.pickupApproach = pickupApproach ?? { lookup: async () => null };
  }

  async requestRoad(rider: RiderContext, deliveryId: string, now = new Date(), capabilities?: ReadonlySet<string>) {
    this.requireMarketplace();
    const empty = { line: [] as Array<{ latitude: number; longitude: number }> };
    if (!UUID_TEXT.test(deliveryId)) {
      return empty;
    }
    const allowed = await riderCanReceiveRequests(this.prisma, rider.riderProfileId);
    if (!allowed) {
      return empty;
    }
    const row = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        status: true,
        searchGeneration: true,
        pickupLatitude: true,
        pickupLongitude: true,
        pickupCoordinateSource: true,
        dropoffLatitude: true,
        dropoffLongitude: true,
        dropoffCoordinateSource: true,
      },
    });
    if (!row || row.status !== DeliveryStatus.CREATED || row.searchGeneration !== 0) {
      return empty;
    }
    if (manualPriceDelivery(row) && !acceptsManualPrice(capabilities)) {
      return empty;
    }
    const pickupLatitude = finiteCoordinate(row.pickupLatitude);
    const pickupLongitude = finiteCoordinate(row.pickupLongitude);
    const dropoffLatitude = finiteCoordinate(row.dropoffLatitude);
    const dropoffLongitude = finiteCoordinate(row.dropoffLongitude);
    if (pickupLatitude === null || pickupLongitude === null || dropoffLatitude === null || dropoffLongitude === null) {
      return empty;
    }
    const inside = await riderInsideDispatchRadius(this.prisma, rider.riderProfileId, deliveryId, now);
    if (!inside) {
      return empty;
    }
    try {
      const road = await createGeoapifyClient().route(pickupLatitude, pickupLongitude, dropoffLatitude, dropoffLongitude);
      const line = sampleRoadLine(road.line, 40).flatMap(([longitude, latitude]) => (
        Number.isFinite(latitude) && Number.isFinite(longitude) ? [{ latitude, longitude }] : []
      ));
      return line.length > 1 ? { line } : empty;
    } catch {
      return empty;
    }
  }

  async listOwn(rider: RiderContext, query: unknown, now = new Date()) {
    this.requireMarketplace();
    const page = readBidPage(query);
    return this.prisma.$transaction(async (tx) => {
      await expireClosedBids(tx, now);
      const keys = await exactPageKeys(tx, 'bids', rider.riderProfileId, page.limit, page.cursor ?? undefined);
      const visibleKeys = keys.slice(0, page.limit);
      const rows = await tx.bid.findMany({
        where: { riderProfileId: rider.riderProfileId, id: { in: visibleKeys.map(key => key.id) } },
        take: page.limit,
        include: {
          delivery: {
            select: {
              serviceClass: true,
              pickupAddress: true,
              dropoffAddress: true,
              deliverBy: true,
              parcelDescription: true,
              suggestedPrice: true,
              distanceMeters: true,
              pricingVersion: true,
              estimatedDistanceMeters: true,
              estimatedSuggestedPrice: true,
              estimatedPricingVersion: true,
              pickupLandmark: true,
              dropoffLandmark: true,
            },
          },
        },
      });
      const visible = orderedPageRows(visibleKeys, rows);
      const last = visibleKeys[visibleKeys.length - 1];
      return {
        bids: visible.map((row) => ({
          bidId: row.id,
          deliveryId: row.deliveryId,
          amount: formatCents(centsFromDecimal(row.amount)),
          currency: row.currency,
          status: row.status,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          serviceClass: row.delivery.serviceClass,
          pickupAddress: row.delivery.pickupAddress,
          dropoffAddress: row.delivery.dropoffAddress,
          deliverBy: row.delivery.deliverBy?.toISOString() ?? null,
          parcelDescription: row.delivery.parcelDescription,
          suggestedPrice: row.delivery.suggestedPrice == null ? null : formatCents(centsFromDecimal(row.delivery.suggestedPrice)),
          distanceMeters: finiteDistance(row.delivery.distanceMeters),
          pricingVersion: row.delivery.pricingVersion,
          ...deliveryEstimate(row.delivery),
          pickupLandmark: row.delivery.pickupLandmark,
          dropoffLandmark: row.delivery.dropoffLandmark,
        })),
        nextCursor: keys.length > page.limit && last ? encodeListCursor(last.at, last.id) : null,
      };
    });
  }

  async listOpenRequests(rider: RiderContext, now = new Date(), capabilities?: ReadonlySet<string>) {
    this.requireMarketplace();
    return this.prisma.$transaction(async (tx) => {
      await expireClosedBids(tx, now);
      if (!(await riderCanReceiveRequests(tx, rider.riderProfileId))) {
        return [];
      }
      const feeRequired = await marketplaceRateIsPositive(tx);
      const usdOpen = !feeRequired || await currencyFeeCapacityOpen(tx, rider.riderProfileId, Currency.USD);
      const zigOpen = riderZwgOffersEnabled() && (!feeRequired || await currencyFeeCapacityOpen(tx, rider.riderProfileId, Currency.ZWG));
      if (!usdOpen && !zigOpen) {
        return [];
      }
      const currency = riderZwgOffersEnabled() ? {} : { currency: Currency.USD };
      const rows = await tx.delivery.findMany({
        where: {
          status: DeliveryStatus.CREATED,
          serviceClass: { not: null },
          searchGeneration: 0,
          ...currency,
          OR: [{ deliverBy: null }, { deliverBy: { gt: now } }],
          requestDeclines: { none: { riderProfileId: rider.riderProfileId } },
        },
        orderBy: [{ deliverBy: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        select: {
          id: true,
          serviceClass: true,
          deliverBy: true,
          searchStartedAt: true,
          offerResponseExpiresAt: true,
          currency: true,
          suggestedPrice: true,
          customerOffer: true,
          distanceMeters: true,
          pricingVersion: true,
          estimatedDistanceMeters: true,
          estimatedSuggestedPrice: true,
          estimatedPricingVersion: true,
          pickupAddress: true,
          pickupLandmark: true,
          dropoffAddress: true,
          dropoffLandmark: true,
          pickupLatitude: true,
          pickupLongitude: true,
          pickupCoordinateSource: true,
          dropoffLatitude: true,
          dropoffLongitude: true,
          dropoffCoordinateSource: true,
          parcelDescription: true,
          parcelSize: true,
          paymentMethod: true,
          dispatchRadiusMetres: true,
        },
      });
      const inside = await deliveriesInsideDispatchRadius(tx, rider.riderProfileId, rows.map((row) => row.id), now);
      const visible = rows.filter((row) => inside.has(row.id) && (acceptsManualPrice(capabilities) || !manualPriceDelivery(row)));
      return visible.map((row) => {
        const offerSource = row.customerOffer ?? row.suggestedPrice;
        return {
        id: row.id,
        serviceClass: row.serviceClass,
        deliverBy: row.deliverBy?.toISOString() ?? null,
        searchStartedAt: row.searchStartedAt?.toISOString() ?? null,
        offerResponseExpiresAt: row.offerResponseExpiresAt?.toISOString() ?? null,
        currency: row.currency,
        suggestedPrice: row.suggestedPrice == null ? null : formatCents(centsFromDecimal(row.suggestedPrice)),
        offeredPrice: offerSource == null ? null : formatCents(centsFromDecimal(offerSource)),
        distanceMeters: row.distanceMeters,
        pricingVersion: row.pricingVersion,
        ...deliveryEstimate(row),
        pickupAddress: row.pickupAddress,
        pickupLandmark: row.pickupLandmark,
        dropoffAddress: row.dropoffAddress,
        dropoffLandmark: row.dropoffLandmark,
        pickupLatitude: coordinateText(row.pickupLatitude),
        pickupLongitude: coordinateText(row.pickupLongitude),
        dropoffLatitude: coordinateText(row.dropoffLatitude),
        dropoffLongitude: coordinateText(row.dropoffLongitude),
        parcelDescription: row.parcelDescription,
        parcelSize: row.parcelSize,
        paymentMethod: row.paymentMethod ?? null,
        dispatchRadiusMetres: row.dispatchRadiusMetres,
        };
      });
    });
  }

  async declineRequest(rider: RiderContext, deliveryId: string, now = new Date()) {
    this.requireMarketplace();
    if (!UUID_TEXT.test(deliveryId)) {
      throw new NotFoundException('Delivery not found');
    }
    return this.prisma.$transaction(async (tx) => {
      const delivery = await tx.delivery.findUnique({ where: { id: deliveryId }, select: { id: true } });
      if (!delivery) {
        throw new NotFoundException('Delivery not found');
      }
      const existing = await tx.riderRequestDecline.findUnique({
        where: { riderProfileId_deliveryId: { riderProfileId: rider.riderProfileId, deliveryId } },
      });
      if (!existing) {
        try {
          await tx.riderRequestDecline.create({
            data: { riderProfileId: rider.riderProfileId, deliveryId, createdAt: now },
          });
        } catch (error) {
          if (!isUniqueViolation(error)) {
            throw error;
          }
        }
      }
      return { deliveryId, declined: true as const };
    });
  }

  async submit(rider: RiderContext, body: unknown, idempotencyKey: string, now = new Date(), capabilities?: ReadonlySet<string>): Promise<PublicBid> {
    this.requireMarketplace();
    const input = readBidSubmission(body);
    const key = readIdempotencyKey(idempotencyKey);
    try {
      await this.prisma.$transaction((tx) => expireClosedBids(tx, now, input.deliveryId), BID_TX);
      const outcome = await this.prisma.$transaction((tx) => this.submitLocked(tx, rider, input, key, now, capabilities), BID_TX);
      if ('closed' in outcome) {
        throw new ConflictException('The bidding window has closed');
      }
      return outcome.bid;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('This rider already has an open bid');
      }
      if (isTransactionTimeout(error)) {
        throw new ConflictException('The bid could not be saved. Try again.');
      }
      throw error;
    }
  }

  async withdraw(rider: RiderContext, bidId: string, now = new Date()): Promise<PublicBid> {
    this.requireMarketplace();
    if (!UUID_TEXT.test(bidId)) {
      throw new NotFoundException('Bid not found');
    }
    const outcome = await this.prisma.$transaction(async (tx) => {
      const peeked = await tx.bid.findUnique({ where: { id: bidId } });
      if (!peeked || peeked.riderProfileId !== rider.riderProfileId) {
        return { missing: true as const };
      }
      await lockDelivery(tx, peeked.deliveryId);
      await lockWalletOwner(tx, rider.riderProfileId);
      await lockBid(tx, bidId);
      await expireClosedBids(tx, now, peeked.deliveryId);
      const bid = await tx.bid.findUnique({ where: { id: bidId } });
      if (!bid || bid.riderProfileId !== rider.riderProfileId) {
        return { missing: true as const };
      }
      const name = await riderName(tx, rider.riderProfileId);
      if (bid.status === BidStatus.WITHDRAWN) {
        return { bid: toPublicBid(bid, name) };
      }
      if (bid.status !== BidStatus.OPEN) {
        return { closed: true as const };
      }
      const withdrawn = await tx.bid.update({
        where: { id: bid.id },
        data: { status: BidStatus.WITHDRAWN },
      });
      return { bid: toPublicBid(withdrawn, name) };
    });
    if ('missing' in outcome) {
      throw new NotFoundException('Bid not found');
    }
    if ('closed' in outcome) {
      throw new ConflictException('This bid is not open');
    }
    return outcome.bid;
  }

  async listForCustomer(customer: CustomerContext, deliveryId: string, now = new Date()): Promise<PublicBid[]> {
    this.requireMarketplace();
    if (!UUID_TEXT.test(deliveryId)) {
      throw new NotFoundException('Delivery not found');
    }
    return this.prisma.$transaction(async (tx) => {
      const delivery = await tx.delivery.findFirst({
        where: { id: deliveryId, customerId: customer.customerAccountId },
        select: { id: true, pickupLatitude: true, pickupLongitude: true },
      });
      if (!delivery) {
        throw new NotFoundException('Delivery not found');
      }
      await expireClosedBids(tx, now, deliveryId);
      const rows = await tx.bid.findMany({
        where: { deliveryId, status: BidStatus.OPEN, customerDismissedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: {
          riderProfile: {
            select: {
              verificationStatus: true,
              completedDeliveryCount: true,
              ratingCount: true,
              ratingSum: true,
              riderClass: true,
              availability: true,
              receivingRequests: true,
              user: { select: { fullName: true } },
            },
          },
        },
      });
      const riderIds = [...new Set(rows.map((row) => row.riderProfileId))];
      const [locations, motorcycles] = riderIds.length === 0
        ? [[], []]
        : await Promise.all([
          tx.riderLocation.findMany({
            where: { riderProfileId: { in: riderIds } },
            select: { riderProfileId: true, latitude: true, longitude: true, updatedAt: true },
          }),
          tx.motorcycle.findMany({
            where: {
              riderProfileId: { in: riderIds },
              isActive: true,
              verificationStatus: MotorcycleVerificationStatus.VERIFIED,
              removedAt: null,
            },
            select: { riderProfileId: true, make: true, model: true, registrationNumber: true },
          }),
        ]);
      const locationByRider = new Map(locations.map((row) => [row.riderProfileId, row]));
      const motorcycleByRider = new Map(motorcycles.map((row) => [row.riderProfileId, {
        motorcycle: motorcycleLabel(row.make, row.model),
        registrationNumber: registrationLabel(row.registrationNumber),
      }]));
      const photos = riderIds.length === 0
        ? []
        : await tx.riderProfilePhoto.findMany({
          where: { riderProfileId: { in: riderIds }, status: ProfilePhotoStatus.STORED },
          select: { riderProfileId: true },
        });
      const photoRiders = new Set(photos.map((photo) => photo.riderProfileId));
      return rows.map((row) => {
        const location = locationByRider.get(row.riderProfileId) ?? null;
        return {
          row,
          name: row.riderProfile.user.fullName,
          rider: {
            verified: row.riderProfile.verificationStatus === 'VERIFIED',
            completedDeliveries: row.riderProfile.completedDeliveryCount,
            averageRating: averageRating(row.riderProfile.ratingCount, row.riderProfile.ratingSum),
            ratingCount: row.riderProfile.ratingCount,
            riderClass: row.riderProfile.riderClass,
            distanceMeters: pickupDistanceMeters(
              delivery.pickupLatitude,
              delivery.pickupLongitude,
              location,
              now,
            ),
            motorcycle: motorcycleByRider.get(row.riderProfileId)?.motorcycle ?? null,
            registrationNumber: motorcycleByRider.get(row.riderProfileId)?.registrationNumber ?? null,
            hasProfilePhoto: photoRiders.has(row.riderProfileId),
            point: knownRiderPoint(location, now, {
              availability: row.riderProfile.availability,
              receivingRequests: row.riderProfile.receivingRequests,
            }),
            pickup: freshPickupCoords(
              delivery.pickupLatitude,
              delivery.pickupLongitude,
              location,
              now,
            ),
          },
        };
      });
    }, { maxWait: 10_000, timeout: 20_000 }).then((listed) => this.withPickupEta(listed));
  }

  private async withPickupEta(
    listed: Array<{
      row: StoredBid;
      name: string;
      rider: Omit<PublicBid['rider'], 'id' | 'name' | 'pickupEtaSeconds' | 'mapPoint'> & {
        point: ReturnType<typeof knownRiderPoint>;
        pickup: ReturnType<typeof freshPickupCoords>;
      };
    }>,
  ): Promise<PublicBid[]> {
    const seconds = await Promise.all(listed.map((item) => this.pickupEtaSeconds(item)));
    return listed.map((item, index) => {
      const { point, ...rider } = item.rider;
      const mapPoint = point
        ? approximateCustomerMapPoint(point.latitude, point.longitude, offerMapSeed(item.row.id))
        : null;
      return toPublicBid(item.row, item.name, {
        ...rider,
        pickupEtaSeconds: seconds[index] ?? null,
        mapPoint,
      });
    });
  }

  /** A cached route can fill ETA immediately. A live lookup must not hold back the map point. */
  private pickupEtaSeconds(item: {
    row: StoredBid;
    rider: { pickup: ReturnType<typeof freshPickupCoords> };
  }): Promise<number | null> {
    const pickup = item.rider.pickup;
    if (!pickup) {
      return Promise.resolve(null);
    }
    const lookup = this.pickupApproach.lookup({
      riderProfileId: item.row.riderProfileId,
      riderLatitude: pickup.riderLatitude,
      riderLongitude: pickup.riderLongitude,
      pickupLatitude: pickup.pickupLatitude,
      pickupLongitude: pickup.pickupLongitude,
    });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (seconds: number | null) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(seconds);
      };
      const timer = setTimeout(() => finish(null), 0);
      lookup.then(
        (approach) => finish(approach?.seconds != null && approach.seconds > 0 ? Math.round(approach.seconds) : null),
        () => finish(null),
      );
    });
  }

  async dismissForCustomer(
    customer: CustomerContext,
    deliveryId: string,
    bidId: string,
    now = new Date(),
  ): Promise<{ deliveryId: string; bidId: string; dismissed: true }> {
    this.requireMarketplace();
    if (!UUID_TEXT.test(deliveryId) || !UUID_TEXT.test(bidId)) {
      throw new NotFoundException('Bid not found');
    }
    return this.prisma.$transaction(async (tx) => {
      const delivery = await tx.delivery.findFirst({
        where: { id: deliveryId, customerId: customer.customerAccountId },
        select: { id: true },
      });
      if (!delivery) {
        throw new NotFoundException('Delivery not found');
      }
      await lockBid(tx, bidId);
      const bid = await tx.bid.findUnique({ where: { id: bidId } });
      if (!bid || bid.deliveryId !== deliveryId) {
        throw new NotFoundException('Bid not found');
      }
      if (bid.status !== BidStatus.OPEN) {
        throw new ConflictException('This bid is not open');
      }
      if (bid.customerDismissedAt == null) {
        await tx.bid.update({
          where: { id: bid.id },
          data: { customerDismissedAt: now },
        });
      }
      return { deliveryId, bidId: bid.id, dismissed: true as const };
    });
  }

  private async submitLocked(
    tx: Prisma.TransactionClient,
    rider: RiderContext,
    input: { deliveryId: string; amountCents: number; currency?: Currency },
    key: string,
    now: Date,
    capabilities?: ReadonlySet<string>,
  ): Promise<{ closed: true } | { bid: PublicBid }> {
    await lockDelivery(tx, input.deliveryId);
    const delivery = await tx.delivery.findUnique({ where: { id: input.deliveryId } });
    if (!delivery) {
      throw new NotFoundException('Delivery not found');
    }
    await expireClosedBids(tx, now, delivery.id);
    const current = await tx.delivery.findUnique({ where: { id: delivery.id } });
    if (!current) {
      throw new NotFoundException('Delivery not found');
    }
    if (offerResponseElapsed(current.offerResponseExpiresAt, now) || v2SearchWindowElapsed(current.searchStartedAt, now)) {
      await expireLockedV2Search(tx, current.id, current.searchStartedAt, now);
    }
    const openForBids = await tx.delivery.findUnique({ where: { id: delivery.id } });
    if (!openForBids) {
      throw new NotFoundException('Delivery not found');
    }
    if (openForBids.serviceClass && (!v2RequestRemainsOpen(openForBids.deliverBy, now) || offerResponseElapsed(openForBids.offerResponseExpiresAt, now))) {
      return { closed: true };
    }
    if (
      openForBids.status !== DeliveryStatus.CREATED
      || openForBids.serviceClass == null
      || openForBids.searchGeneration !== 0
      || (openForBids.currency !== Currency.USD && openForBids.currency !== Currency.ZWG)
    ) {
      throw new ConflictException('This delivery is not open for bids');
    }
    if (manualPriceDelivery(openForBids) && !acceptsManualPrice(capabilities)) {
      throw new ConflictException(REQUEST_OUTSIDE_RADIUS);
    }
    const profile = await lockWalletOwner(tx, rider.riderProfileId);
    const user = await tx.user.findUnique({
      where: { id: profile.userId },
      select: { accountStatus: true, phoneVerifiedAt: true, fullName: true },
    });
    if (!user) {
      throw new NotFoundException('Rider profile not found');
    }
    if (input.currency && input.currency !== openForBids.currency) {
      throw new ConflictException('This bid currency does not match the delivery');
    }
    const hash = bidHash(input.deliveryId, rider.riderProfileId, input.amountCents, openForBids.currency);
    const saved = await tx.bid.findUnique({ where: { idempotencyKey: key } });
    if (saved) {
      if (saved.riderProfileId !== rider.riderProfileId || saved.payloadHash !== hash || saved.deliveryId !== input.deliveryId) {
        throw new ConflictException('This idempotency key was already used');
      }
      return { bid: toPublicBid(saved, user.fullName) };
    }
    assertZwgOffersOpen(openForBids.currency);
    const motorcycles = await tx.motorcycle.findMany({
      where: { riderProfileId: profile.id, removedAt: null },
      select: { id: true, verificationStatus: true, isActive: true },
    });
    motorcycleForAcceptance({
      accountStatus: user.accountStatus,
      phoneVerifiedAt: user.phoneVerifiedAt,
      approvalStatus: profile.approvalStatus,
      licenceVerificationStatus: profile.verificationStatus,
      motorcycles,
    });
    if (profile.receivingRequests !== true) {
      throw new ConflictException('You are not receiving requests');
    }
    await lockRiderLocation(tx, profile.id);
    if (!(await riderInsideDispatchRadius(tx, profile.id, delivery.id, now))) {
      throw new ConflictException(REQUEST_OUTSIDE_RADIUS);
    }
    const declined = await tx.riderRequestDecline.findUnique({
      where: { riderProfileId_deliveryId: { riderProfileId: profile.id, deliveryId: delivery.id } },
    });
    if (declined) {
      throw new ConflictException('You declined this request');
    }
    const open = await tx.bid.findFirst({
      where: { deliveryId: delivery.id, riderProfileId: profile.id, status: BidStatus.OPEN },
    });
    if (open) {
      throw new ConflictException('This rider already has an open bid');
    }
    const rate = await tx.v2CommissionRate.findFirst({
      where: { isActive: true },
      select: { id: true, basisPoints: true },
    });
    if (!rate) {
      throw new ConflictException('A commission percentage has not been published');
    }
    const bidCurrency = openForBids.currency;
    await assertV2CommissionCapacity(tx, profile.id, commissionCents(input.amountCents, rate.basisPoints), bidCurrency);
    const created = await tx.bid.create({
      data: {
        deliveryId: delivery.id,
        riderProfileId: profile.id,
        amount: formatCents(input.amountCents),
        currency: bidCurrency,
        status: BidStatus.OPEN,
        idempotencyKey: key,
        payloadHash: hash,
        createdAt: now,
      },
    });
    if (openForBids.offerResponseExpiresAt == null) {
      await tx.delivery.update({ where: { id: delivery.id }, data: { offerResponseExpiresAt: offerResponseDeadline(now) } });
    }
    const offeredSource = openForBids.customerOffer ?? openForBids.suggestedPrice;
    if (offeredSource != null) {
      try {
        await recordCustomerBidNotice(tx, {
          bidId: created.id,
          deliveryId: delivery.id,
          customerAccountId: openForBids.customerId,
          amountCents: input.amountCents,
          offeredCents: centsFromDecimal(offeredSource),
          createdAt: now,
        });
      } catch {
        // A notice failure must not reject the bid.
      }
    }
    return { bid: toPublicBid(created, user.fullName) };
  }

  private requireMarketplace() {
    if (!v2MarketplaceEnabled()) {
      throw new NotFoundException('Bidding is not available');
    }
  }
}

function coordinateText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value.toFixed(7);
  }
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value).toFixed(7);
  }
  if (value && typeof value === 'object' && 'toFixed' in value && typeof value.toFixed === 'function') {
    return value.toFixed(7);
  }
  return null;
}

function finiteCoordinate(value: unknown): number | null {
  const text = coordinateText(value);
  if (text === null) {
    return null;
  }
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : null;
}

async function riderCanReceiveRequests(tx: Prisma.TransactionClient, riderProfileId: string): Promise<boolean> {
  const profile = await tx.riderProfile.findUnique({
    where: { id: riderProfileId },
    select: { approvalStatus: true, availability: true, receivingRequests: true },
  });
  return profile?.approvalStatus === RiderApprovalStatus.APPROVED
    && profile.availability !== RiderAvailability.OFFLINE
    && profile.receivingRequests === true;
}

async function expireClosedBids(tx: Prisma.TransactionClient, now: Date, deliveryId?: string) {
  await tx.bid.updateMany({
    where: {
      status: BidStatus.OPEN,
      ...(deliveryId ? { deliveryId } : {}),
      delivery: { deliverBy: { lte: now } },
    },
    data: { status: BidStatus.EXPIRED },
  });
  await closeUnassignedV2Deliveries(tx, now, deliveryId);
  if (deliveryId) {
    const delivery = await tx.delivery.findUnique({ where: { id: deliveryId } });
    if (delivery && offerResponseElapsed(delivery.offerResponseExpiresAt, now)) {
      await expireLockedV2Search(tx, deliveryId, delivery.searchStartedAt, now);
    }
  } else {
    await expireDueV2Searches(tx, now);
  }
}

async function riderName(tx: Prisma.TransactionClient, riderProfileId: string) {
  const profile = await tx.riderProfile.findUnique({
    where: { id: riderProfileId },
    include: { user: { select: { fullName: true } } },
  });
  return profile?.user?.fullName ?? '';
}

function toPublicBid(
  bid: StoredBid,
  name: string,
  rider: Partial<Omit<PublicBid['rider'], 'id' | 'name'>> = {},
): PublicBid {
  const amountCents = centsFromDecimal(bid.amount);
  return {
    id: bid.id,
    deliveryId: bid.deliveryId,
    amount: formatCents(amountCents),
    amountCents,
    currency: bid.currency,
    status: bid.status,
    createdAt: bid.createdAt.toISOString(),
    rider: {
      id: bid.riderProfileId,
      name,
      verified: rider.verified === true,
      completedDeliveries: rider.completedDeliveries ?? 0,
      averageRating: rider.averageRating ?? null,
      ratingCount: rider.ratingCount ?? 0,
      riderClass: rider.riderClass ?? RiderClass.SILVER,
      distanceMeters: rider.distanceMeters ?? null,
      motorcycle: rider.motorcycle ?? null,
      registrationNumber: rider.registrationNumber ?? null,
      hasProfilePhoto: rider.hasProfilePhoto === true,
      pickupEtaSeconds: rider.pickupEtaSeconds ?? null,
      mapPoint: rider.mapPoint ?? null,
    },
  };
}

function offerMapSeed(bidId: string): number {
  let hash = 0;
  for (let index = 0; index < bidId.length; index += 1) {
    hash = (hash + bidId.charCodeAt(index) * (index + 1)) % 997;
  }
  return hash;
}

function registrationLabel(value: string | null | undefined): string | null {
  const plate = value?.trim() ?? '';
  return plate || null;
}

function motorcycleLabel(make: string | null | undefined, model: string | null | undefined): string | null {
  const label = [make, model].map((part) => part?.trim() ?? '').filter((part) => part.length > 0).join(' ');
  return label || null;
}

const BID_PAGE_DEFAULT = 20;
const BID_PAGE_MAX = 50;

function readBidPage(query: unknown): { limit: number; cursor: ListCursor | null } {
  if (query !== undefined && (typeof query !== 'object' || query === null || Array.isArray(query))) {
    throw new BadRequestException('Enter a page size');
  }
  const record = (query ?? {}) as Record<string, unknown>;
  return { limit: readBidLimit(record.limit), cursor: readBidCursor(record.cursor) };
}

function readBidLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return BID_PAGE_DEFAULT;
  }
  if (typeof value !== 'string' || !/^\d{1,2}$/.test(value)) {
    throw new BadRequestException('Enter a page size');
  }
  const limit = Number(value);
  if (limit < 1 || limit > BID_PAGE_MAX) {
    throw new BadRequestException('Enter a page size');
  }
  return limit;
}

function readBidCursor(value: unknown): ListCursor | null {
  if (value === undefined || value === null || value === '') return null;
  return readKeysetCursor(value);
}

function readBidSubmission(body: unknown): { deliveryId: string; amountCents: number; currency?: Currency } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Enter the bid');
  }
  const record = body as Record<string, unknown>;
  if (typeof record.deliveryId !== 'string' || !UUID_TEXT.test(record.deliveryId)) {
    throw new BadRequestException('Enter the delivery');
  }
  if (record.currency !== undefined && record.currency !== Currency.USD && record.currency !== Currency.ZWG) {
    throw new BadRequestException('USD is the only supported currency');
  }
  if (typeof record.amountCents !== 'number' || !Number.isSafeInteger(record.amountCents) || record.amountCents < 0 || record.amountCents > MAX_BID_CENTS) {
    throw new BadRequestException('Enter the bid in cents');
  }
  return {
    deliveryId: record.deliveryId,
    amountCents: record.amountCents,
    currency: record.currency === Currency.ZWG ? Currency.ZWG : record.currency === Currency.USD ? Currency.USD : undefined,
  };
}

function readIdempotencyKey(value: string): string {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > 200) {
    throw new BadRequestException('Enter an idempotency key');
  }
  return key;
}

function bidHash(deliveryId: string, riderProfileId: string, amountCents: number, currency: Currency): string {
  return createHash('sha256').update(JSON.stringify({ deliveryId, riderProfileId, amountCents, currency })).digest('hex');
}

async function lockDelivery(tx: Prisma.TransactionClient, deliveryId: string) {
  await tx.$queryRaw`SELECT "id" FROM "deliveries" WHERE "id" = CAST(${deliveryId} AS uuid) FOR UPDATE`;
}

async function lockBid(tx: Prisma.TransactionClient, bidId: string) {
  await tx.$queryRaw`SELECT "id" FROM "bids" WHERE "id" = CAST(${bidId} AS uuid) FOR UPDATE`;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: string }).code === 'P2002';
}

function isTransactionTimeout(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: string }).code === 'P2028';
}
