import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { WalletActorType } from '../generated/prisma/client.js';
import type { AdminContext } from '../auth/admin-access.service.js';
import { adminPage, readAdminPage } from '../http/admin-query.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DISPATCH_CONFIG_MISSING } from './dispatch-config.js';
import { isDispatchMaximumMetres } from './dispatch-radius.js';

export const DISPATCH_CONFIG_INVALID = 'Enter a maximum pickup radius from 1 to 30 kilometres';
export const DISPATCH_CONFIG_STALE = 'Dispatch settings changed. Review the current radius and try again.';

type ConfigRow = {
  configVersion: number;
  maximumRadiusMetres: number;
};

@Injectable()
export class DispatchConfigService {
  constructor(private readonly prisma: PrismaService) {}

  async current() {
    const active = await this.prisma.dispatchConfig.findFirst({ where: { isActive: true } });
    if (!active) {
      throw new NotFoundException(DISPATCH_CONFIG_MISSING);
    }
    return toConfigResponse(active);
  }

  async replace(admin: AdminContext, body: unknown, now = new Date()) {
    const maximumRadiusMetres = readDispatchMaximumMetres(body);
    const expectedConfigVersion = readExpectedConfigVersion(body);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "dispatch_configs" WHERE "is_active" = true FOR UPDATE
      `;
      const active = await tx.dispatchConfig.findFirst({ where: { isActive: true } });
      if (expectedConfigVersion !== undefined && active?.configVersion !== expectedConfigVersion) {
        throw new ConflictException(DISPATCH_CONFIG_STALE);
      }
      if (active && active.maximumRadiusMetres === maximumRadiusMetres) {
        return toConfigResponse(active);
      }
      if (active) {
        await tx.dispatchConfig.update({
          where: { id: active.id },
          data: { isActive: false },
        });
      }
      const created = await tx.dispatchConfig.create({
        data: {
          configVersion: active ? active.configVersion + 1 : 1,
          maximumRadiusMetres,
          isActive: true,
          createdById: admin.userId,
          createdAt: now,
        },
      });
      await tx.dispatchConfigAudit.create({
        data: {
          configVersion: created.configVersion,
          actorType: WalletActorType.ADMIN,
          actorId: admin.userId,
          previousMaximumRadiusMetres: active?.maximumRadiusMetres ?? null,
          newMaximumRadiusMetres: maximumRadiusMetres,
          createdAt: now,
        },
      });
      return toConfigResponse(created);
    });
  }

  async audits(query: Record<string, unknown>) {
    const page = readAdminPage(query.page, 1, 1, 100000);
    const limit = readAdminPage(query.limit, 20, 1, 100);
    const [total, rows] = await Promise.all([
      this.prisma.dispatchConfigAudit.count(),
      this.prisma.dispatchConfigAudit.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { actor: { select: { fullName: true } } },
      }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        configVersion: row.configVersion,
        actorType: row.actorType,
        actorId: row.actorId,
        actorName: row.actorType === WalletActorType.SYSTEM || row.actorId === null ? null : row.actor?.fullName ?? null,
        previousMaximumRadiusMetres: row.previousMaximumRadiusMetres,
        previousMaximumRadiusKilometres: kilometresOrNull(row.previousMaximumRadiusMetres),
        newMaximumRadiusMetres: row.newMaximumRadiusMetres,
        newMaximumRadiusKilometres: row.newMaximumRadiusMetres / 1_000,
        createdAt: row.createdAt.toISOString(),
      })),
      pagination: adminPage(page, limit, total),
    };
  }
}

export function readExpectedConfigVersion(body: unknown): number | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const version = (body as { expectedConfigVersion?: unknown }).expectedConfigVersion;
  if (version === undefined) {
    return undefined;
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new BadRequestException(DISPATCH_CONFIG_INVALID);
  }
  return version;
}

export function requireExpectedConfigVersion(body: unknown): void {
  if (readExpectedConfigVersion(body) === undefined) {
    throw new BadRequestException(DISPATCH_CONFIG_INVALID);
  }
}

function kilometresOrNull(metres: number | null): number | null {
  return metres === null ? null : metres / 1_000;
}

export function readDispatchMaximumMetres(body: unknown): number {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestException(DISPATCH_CONFIG_INVALID);
  }
  const kilometres = (body as { maximumRadiusKilometres?: unknown }).maximumRadiusKilometres;
  if (typeof kilometres !== 'number' || !Number.isInteger(kilometres) || kilometres < 1 || kilometres > 30) {
    throw new BadRequestException(DISPATCH_CONFIG_INVALID);
  }
  const metres = kilometres * 1_000;
  if (!isDispatchMaximumMetres(metres)) {
    throw new BadRequestException(DISPATCH_CONFIG_INVALID);
  }
  return metres;
}

export function toConfigResponse(row: ConfigRow) {
  return {
    configVersion: row.configVersion,
    maximumRadiusMetres: row.maximumRadiusMetres,
    maximumRadiusKilometres: row.maximumRadiusMetres / 1_000,
  };
}
