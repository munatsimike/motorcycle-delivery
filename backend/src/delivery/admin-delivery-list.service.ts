import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DeliveryStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ADMIN_DELIVERY_DETAIL_SELECT, toAdminDeliveryDetail } from './admin-delivery-detail.js';

@Injectable()
export class AdminDeliveryListService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: Record<string, unknown>) {
    const page = readInteger(query.page, 1, 1, 100000);
    const limit = readInteger(query.limit, 20, 1, 100);

    const status = query.status;

    if (
      status !== undefined &&
      (
        typeof status !== 'string' ||
        !Object.values(DeliveryStatus).includes(status as DeliveryStatus)
      )
    ) {
      throw new BadRequestException('Invalid delivery status');
    }

    const where = status
      ? { status: status as DeliveryStatus }
      : {};

    const [total, deliveries] = await this.prisma.$transaction([
      this.prisma.delivery.count({ where }),
      this.prisma.delivery.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          deliveryType: true,
          status: true,
          pickupAddress: true,
          dropoffAddress: true,
          price: true,
          currency: true,
          paymentMethod: true,
          assignments: {
            where: { status: 'ACCEPTED' },
            take: 1,
            select: {
              id: true,
              riderProfileId: true,
              motorcycleId: true,
              status: true,
            },
          },
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);

    return {
      data: deliveries.map((delivery) => ({
        deliveryId: delivery.id,
        deliveryType: delivery.deliveryType,
        status: delivery.status,
        pickupAddress: delivery.pickupAddress,
        dropoffAddress: delivery.dropoffAddress,
        price: delivery.price,
        currency: delivery.currency,
        paymentMethod: delivery.paymentMethod,
        activeAssignment: delivery.assignments[0] ?? null,
        createdAt: delivery.createdAt,
        updatedAt: delivery.updatedAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
  async getById(deliveryId: string) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deliveryId)
    ) {
      throw new BadRequestException('Invalid delivery ID');
    }

    const delivery = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: ADMIN_DELIVERY_DETAIL_SELECT,
    });

    if (!delivery) {
      throw new NotFoundException('Delivery not found');
    }

    const detail = toAdminDeliveryDetail(delivery);
    // DeliveryAssignment has a SQL-only motorcycle ownership FK, not a Prisma relation.
    // Resolve the exact bikes recorded on the assignments, including inactive bikes.
    const motorcycleIds = [...new Set(detail.assignments.flatMap((assignment) =>
      assignment.motorcycleId ? [assignment.motorcycleId] : [],
    ))];
    const motorcycles = motorcycleIds.length > 0
      ? await this.prisma.motorcycle.findMany({
        where: { id: { in: motorcycleIds } },
        select: {
          id: true,
          riderProfileId: true,
          registrationNumber: true,
          make: true,
          model: true,
          colour: true,
        },
      })
      : [];
    const byId = new Map(motorcycles.map((motorcycle) => [motorcycle.id, motorcycle]));
    const assignments = detail.assignments.map((assignment) => {
      const motorcycle = assignment.motorcycleId ? byId.get(assignment.motorcycleId) : undefined;
      return {
        ...assignment,
        motorcycle: motorcycle && motorcycle.riderProfileId === assignment.riderProfileId ? {
          registrationNumber: motorcycle.registrationNumber,
          make: motorcycle.make,
          model: motorcycle.model,
          colour: motorcycle.colour,
        } : null,
      };
    });
    return {
      ...detail,
      assignments,
      activeAssignment: assignments.find((assignment) => assignment.id === detail.activeAssignment?.id) ?? null,
    };
  }
}

function readInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;

  if (
    typeof value !== 'string' ||
    !/^[0-9]+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < min ||
    Number(value) > max
  ) {
    throw new BadRequestException('Invalid pagination parameter');
  }

  return Number(value);
}
