import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { WalletActorType } from '../generated/prisma/client.js';
import type { AdminContext } from '../auth/admin-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DISPATCH_CONFIG_MISSING } from './dispatch-config.js';
import { isDispatchMaximumMetres } from './dispatch-radius.js';

export const DISPATCH_CONFIG_INVALID = 'Enter a maximum pickup radius from 1 to 30 kilometres';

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
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "dispatch_configs" WHERE "is_active" = true FOR UPDATE
      `;
      const active = await tx.dispatchConfig.findFirst({ where: { isActive: true } });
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
