import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AccountStatus, Prisma, UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessTokenService } from './access-token.service.js';
import { REFRESH_ABSOLUTE_MS, REFRESH_INACTIVITY_MS, REFRESH_REUSE_GRACE_MS } from './auth.constants.js';
import { hasAccountCredential } from './account-credential.js';
import { rejectClosedSession } from './rider-session-policy.js';
import { hashSecret, newRefreshToken } from './token-hash.js';

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
};

type SessionWriter = Prisma.TransactionClient;

type AllowedUser = {
  id: string;
  role: UserRole;
  accountStatus: AccountStatus;
  phoneVerifiedAt: Date | null;
};

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async issue(
    writer: SessionWriter,
    userId: string,
    role: UserRole,
    now = new Date(),
    options?: { app?: UserRole },
  ): Promise<AuthTokens> {
    const app = options?.app ?? role;
    if (app === UserRole.ADMIN) {
      return this.createSession(writer, userId, role, UserRole.ADMIN, now);
    }
    return withAppIssueLock(userId, async () => {
      await writer.$queryRaw`SELECT "id" FROM "users" WHERE "id" = CAST(${userId} AS uuid) FOR UPDATE`;
      await this.revokeApp(userId, app, writer);
      if (app === UserRole.RIDER) {
        // Drop the previous phone's live point. Leave profiles, deliveries, and
        // availability alone. Invalidate every current push token so the previous
        // phone stops receiving offers; the new phone reactivates only its own token.
        await writer.$executeRaw`
          DELETE FROM "rider_locations" AS l
          USING "rider_profiles" AS p
          WHERE l."rider_profile_id" = p."id"
            AND p."user_id" = CAST(${userId} AS uuid)
        `;
        await writer.$executeRaw`
          UPDATE "rider_push_devices" AS d
          SET "invalidated_at" = ${now}
          FROM "rider_profiles" AS p
          WHERE d."rider_profile_id" = p."id"
            AND p."user_id" = CAST(${userId} AS uuid)
            AND d."invalidated_at" IS NULL
        `;
      }
      return this.createSession(writer, userId, role, app, now);
    });
  }

  async refresh(rawToken: string, now = new Date()): Promise<AuthTokens> {
    if (rawToken.length < 20 || rawToken.length > 200) {
      throw new UnauthorizedException('Authentication failed');
    }
    const tokenHash = hashSecret(rawToken);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.refreshSession.findUnique({ where: { tokenHash } });
      if (!current) {
        throw new UnauthorizedException('Authentication failed');
      }
      if (current.revokedAt || current.replacedBySessionId) {
        const withinGrace = current.revokedAt !== null
          && now.getTime() - current.revokedAt.getTime() <= REFRESH_REUSE_GRACE_MS;
        if (!withinGrace) {
          await tx.refreshSession.updateMany({
            where: { familyId: current.familyId, revokedAt: null },
            data: { revokedAt: now },
          });
        }
        return rejectClosedSession(tx, current);
      }

      const user = await tx.user.findUnique({ where: { id: current.userId } });
      const expired = current.expiresAt <= now || current.familyExpiresAt <= now;
      if (!user || !sessionAllowed(user)) {
        await tx.refreshSession.updateMany({
          where: { userId: current.userId, revokedAt: null },
          data: { revokedAt: now },
        });
        throw new UnauthorizedException('Authentication failed');
      }
      if (expired) {
        await tx.refreshSession.updateMany({
          where: { familyId: current.familyId, revokedAt: null },
          data: { revokedAt: now },
        });
        throw new UnauthorizedException('Authentication failed');
      }

      const claimed = await tx.refreshSession.updateMany({
        where: { id: current.id, revokedAt: null, replacedBySessionId: null },
        data: { revokedAt: now },
      });
      if (claimed.count !== 1) {
        throw new UnauthorizedException('Authentication failed');
      }

      const created = await this.insertSession(tx, {
        userId: current.userId,
        appRole: current.appRole,
        familyId: current.familyId,
        familyExpiresAt: familyExpiry(user.role, now, current.familyExpiresAt),
        now,
      });
      await tx.refreshSession.update({
        where: { id: current.id },
        data: { replacedBySessionId: created.id },
      });
      return this.tokens(user.id, user.role, created, now, await this.customerAccountId(tx, user.id, user.role));
    });
  }

  async confirmCurrentRefreshToken(rawToken: string, sessionId: string, userId: string, now = new Date()): Promise<void> {
    if (rawToken.length < 20 || rawToken.length > 200) {
      throw new UnauthorizedException('Authentication failed');
    }
    const session = await this.prisma.refreshSession.findUnique({ where: { id: sessionId } });
    if (
      !session
      || session.userId !== userId
      || session.revokedAt
      || session.replacedBySessionId
      || session.expiresAt <= now
      || session.familyExpiresAt <= now
    ) {
      throw new UnauthorizedException('Authentication failed');
    }
    const actual = Buffer.from(hashSecret(rawToken));
    const expected = Buffer.from(session.tokenHash);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new UnauthorizedException('Authentication failed');
    }
  }

  async revokeCurrent(sessionId: string, userId: string, now = new Date()): Promise<void> {
    const familyId = await this.assertCurrent(sessionId, userId, now);
    const result = await this.prisma.refreshSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: now },
    });
    if (result.count === 0) {
      // A concurrent refresh may have rotated the checked row. A new statement
      // sees its committed successor, without touching a later independent login.
      await this.prisma.refreshSession.updateMany({
        where: { familyId, userId, revokedAt: null },
        data: { revokedAt: now },
      });
    }
  }

  async revokeAllCurrent(sessionId: string, userId: string, now = new Date()): Promise<void> {
    await this.assertCurrent(sessionId, userId, now);
    await this.revokeAll(userId);
  }

  async revoke(sessionId: string, userId: string): Promise<void> {
    await this.prisma.refreshSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAll(userId: string, writer: Pick<SessionWriter, 'refreshSession'> = this.prisma): Promise<void> {
    await writer.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async revokeApp(userId: string, app: UserRole, writer: Pick<SessionWriter, 'refreshSession'>): Promise<void> {
    await writer.refreshSession.updateMany({
      where: { userId, appRole: app, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async assertCurrent(sessionId: string, userId: string, now: Date): Promise<string> {
    const session = await this.prisma.refreshSession.findUnique({ where: { id: sessionId } });
    if (
      !session
      || session.userId !== userId
      || session.revokedAt
      || session.replacedBySessionId
      || session.expiresAt <= now
      || session.familyExpiresAt <= now
    ) {
      return rejectClosedSession(this.prisma, session?.userId === userId ? session : null);
    }
    return session.familyId;
  }

  private async createSession(
    writer: SessionWriter,
    userId: string,
    role: UserRole,
    app: UserRole,
    now: Date,
  ): Promise<AuthTokens> {
    const created = await this.insertSession(writer, {
      userId,
      appRole: app,
      familyId: randomUUID(),
      familyExpiresAt: familyExpiry(role, now),
      now,
    });
    return this.tokens(userId, role, created, now, await this.customerAccountId(writer, userId, role));
  }

  private async insertSession(
    writer: SessionWriter,
    input: { userId: string; appRole: UserRole; familyId: string; familyExpiresAt: Date; now: Date },
  ): Promise<{ id: string; rawToken: string; expiresAt: Date }> {
    const rawToken = newRefreshToken();
    const expiresAt = input.familyExpiresAt;
    const session = await writer.refreshSession.create({
      data: {
        userId: input.userId,
        appRole: input.appRole,
        familyId: input.familyId,
        tokenHash: hashSecret(rawToken),
        expiresAt,
        familyExpiresAt: input.familyExpiresAt,
      },
    });
    return { id: session.id, rawToken, expiresAt };
  }

  private async customerAccountId(
    writer: SessionWriter,
    userId: string,
    role: UserRole,
  ): Promise<string | undefined> {
    if (role !== UserRole.CUSTOMER) return undefined;
    const account = await writer.customerAccount.findUnique({
      where: { userId },
      select: { id: true },
    });
    return account?.id;
  }

  private tokens(
    userId: string,
    role: UserRole,
    created: { id: string; rawToken: string; expiresAt: Date },
    now: Date,
    customerAccountId?: string,
  ): AuthTokens {
    const access = this.accessTokens.sign({ sub: userId, role, sid: created.id, customerAccountId }, now);
    return {
      accessToken: access.token,
      refreshToken: created.rawToken,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshTokenExpiresAt: created.expiresAt.toISOString(),
    };
  }
}

function familyExpiry(role: UserRole, now: Date, currentFamilyExpiresAt?: Date): Date {
  if (role === UserRole.ADMIN) {
    return currentFamilyExpiresAt ?? new Date(now.getTime() + REFRESH_ABSOLUTE_MS);
  }
  return new Date(now.getTime() + REFRESH_INACTIVITY_MS);
}

const appIssueLocks = new Map<string, Promise<void>>();

function withAppIssueLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const previous = (appIssueLocks.get(userId) ?? Promise.resolve()).catch(() => undefined);
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  appIssueLocks.set(userId, previous.then(() => current));
  return previous.then(async () => {
    try {
      return await work();
    } finally {
      release();
    }
  });
}

function sessionAllowed(user: AllowedUser): boolean {
  if (user.accountStatus !== AccountStatus.ACTIVE) {
    return false;
  }
  if (user.role === UserRole.RIDER || user.role === UserRole.CUSTOMER) {
    return hasAccountCredential(user);
  }
  return true;
}
