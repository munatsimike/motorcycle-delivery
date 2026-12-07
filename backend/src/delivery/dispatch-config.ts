import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { isDispatchMaximumMetres } from './dispatch-radius.js';

export const DISPATCH_CONFIG_MISSING = 'Dispatch radius is not configured';

/** The committed active maximum. Call this in the same transaction as the search write. */
export async function activeDispatchMaximumMetres(tx: Prisma.TransactionClient): Promise<number> {
  const active = await tx.dispatchConfig.findFirst({
    where: { isActive: true },
    select: { maximumRadiusMetres: true },
  });
  if (!active || !isDispatchMaximumMetres(active.maximumRadiusMetres)) {
    throw new ConflictException(DISPATCH_CONFIG_MISSING);
  }
  return active.maximumRadiusMetres;
}
