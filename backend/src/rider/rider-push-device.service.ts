import { randomUUID } from 'node:crypto';
import { BadRequestException, UnauthorizedException, Injectable } from '@nestjs/common';
import type { RiderContext } from '../auth/rider-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const TOKEN_MAX_LENGTH = 512;

export function readPushToken(value: unknown): string {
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
export class RiderPushDeviceService {
  constructor(private readonly prisma: PrismaService) {}

  async register(rider: RiderContext, fcmToken: unknown, manualPrice = false): Promise<{ registered: true }> {
    const token = readPushToken(fcmToken);
    if (!rider.sessionFamilyId) throw new UnauthorizedException('Authentication failed');
    const written = await this.prisma.$executeRawUnsafe(
      `INSERT INTO rider_push_devices
         (id, rider_profile_id, fcm_token, session_family_id, manual_price, created_at, updated_at)
       SELECT $1::uuid, $2::uuid, $3, s.family_id, $6, now(), now()
       FROM refresh_sessions s JOIN rider_profiles p ON p.user_id = s.user_id
       WHERE p.id = $2::uuid AND s.user_id = $4::uuid AND s.family_id = $5::uuid
         AND s.app_role = 'RIDER' AND s.revoked_at IS NULL AND s.replaced_by_session_id IS NULL
         AND s.expires_at > now() AND s.family_expires_at > now()
       FOR SHARE OF s
       ON CONFLICT (fcm_token) DO UPDATE
       SET rider_profile_id = EXCLUDED.rider_profile_id,
           session_family_id = EXCLUDED.session_family_id,
           manual_price = EXCLUDED.manual_price, invalidated_at = NULL, updated_at = now()`,
      randomUUID(), rider.riderProfileId, token, rider.userId, rider.sessionFamilyId, manualPrice,
    );
    if (!written) throw new UnauthorizedException('Authentication failed');
    await this.wakeRiderNotices(rider.riderProfileId);
    return { registered: true };
  }

  private async wakeRiderNotices(riderProfileId: string): Promise<void> {
    try {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "v2_outbox_events"
         SET "next_attempt_at" = LEAST("next_attempt_at", now())
         WHERE "status" = 'PENDING'::"v2_outbox_status"
           AND "next_attempt_at" IS NOT NULL
           AND "rider_profile_id" = $1::uuid`,
        riderProfileId,
      );
    } catch {
      // Registration still succeeds when a deferred notice cannot be woken.
    }
  }

  async remove(rider: RiderContext, fcmToken: unknown): Promise<void> {
    const token = readPushToken(fcmToken);
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM rider_push_devices
       WHERE fcm_token = $1
         AND rider_profile_id = $2::uuid AND session_family_id = $3::uuid`,
      token,
      rider.riderProfileId,
      rider.sessionFamilyId ?? null,
    );
  }
}
