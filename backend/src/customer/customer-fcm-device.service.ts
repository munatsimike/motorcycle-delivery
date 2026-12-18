import { randomUUID } from 'node:crypto';
import { BadRequestException, UnauthorizedException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client.js';
import type { CustomerContext } from '../auth/customer-access.service.js';
import { v2MarketplaceEnabled } from '../auth/v2-flags.js';
import { PrismaService } from '../prisma/prisma.service.js';

const TOKEN_MAX_LENGTH = 512;

export function readCustomerPushToken(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestException('FCM token is required');
  }
  const token = value.trim();
  if (token.length < 1 || token.length > TOKEN_MAX_LENGTH) {
    throw new BadRequestException('FCM token is required');
  }
  return token;
}

@Injectable()
export class CustomerFcmDeviceService {
  constructor(private readonly prisma: PrismaService) {}

  async register(customer: CustomerContext, fcmToken: unknown): Promise<{ registered: true }> {
    this.assertCustomer(customer);
    const token = readCustomerPushToken(fcmToken);
    if (!customer.sessionFamilyId) throw new UnauthorizedException('Authentication failed');
    const written = await this.prisma.$executeRawUnsafe(
      `INSERT INTO customer_fcm_devices
         (id, customer_account_id, fcm_token, session_family_id, created_at, updated_at)
       SELECT $1::uuid, $2::uuid, $3, s.family_id, now(), now()
       FROM refresh_sessions s JOIN customer_accounts p ON p.user_id = s.user_id
       WHERE p.id = $2::uuid AND s.user_id = $4::uuid AND s.family_id = $5::uuid
         AND s.app_role = 'CUSTOMER' AND s.revoked_at IS NULL AND s.replaced_by_session_id IS NULL
         AND s.expires_at > now() AND s.family_expires_at > now()
       FOR SHARE OF s
       ON CONFLICT (fcm_token) DO UPDATE
       SET customer_account_id = EXCLUDED.customer_account_id,
           session_family_id = EXCLUDED.session_family_id,
           invalidated_at = NULL, updated_at = now()`,
      randomUUID(), customer.customerAccountId, token, customer.userId, customer.sessionFamilyId,
    );
    if (!written) throw new UnauthorizedException('Authentication failed');
    await this.wakeCustomerNotices(customer.customerAccountId);
    return { registered: true };
  }

  async remove(customer: CustomerContext, fcmToken: unknown): Promise<void> {
    this.assertCustomer(customer);
    const token = readCustomerPushToken(fcmToken);
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM "customer_fcm_devices"
       WHERE "fcm_token" = $1
         AND "customer_account_id" = $2::uuid AND session_family_id = $3::uuid`,
      token,
      customer.customerAccountId,
      customer.sessionFamilyId ?? null,
    );
  }

  private async wakeCustomerNotices(customerAccountId: string): Promise<void> {
    try {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "v2_outbox_events"
         SET "next_attempt_at" = LEAST("next_attempt_at", now())
         WHERE "status" = 'PENDING'::"v2_outbox_status"
           AND "customer_account_id" = $1::uuid
           AND "next_attempt_at" IS NOT NULL`,
        customerAccountId,
      );
    } catch {
      // Registration still succeeds when a deferred notice cannot be woken.
    }
  }

  private assertCustomer(customer: CustomerContext): void {
    if (!v2MarketplaceEnabled()) {
      throw new NotFoundException('Bidding is not available');
    }
    if (customer.role !== UserRole.CUSTOMER) {
      throw new ForbiddenException('Customer access is required');
    }
  }
}
