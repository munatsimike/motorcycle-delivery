import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { AccountStatus, UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasAccountCredential } from './account-credential.js';
import { AccessTokenService, readBearerToken } from './access-token.service.js';
import { rejectClosedSession } from './rider-session-policy.js';

export type CustomerSession = {
  userId: string;
  sessionFamilyId?: string;
  role: typeof UserRole.RIDER | typeof UserRole.CUSTOMER;
};

export type CustomerContext = CustomerSession & {
  customerAccountId: string;
};

@Injectable()
export class CustomerAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async authenticate(authorization: string | undefined, now = new Date()): Promise<CustomerSession> {
    const user = await this.verifiedUser(authorization, now);
    return { userId: user.id, role: this.customerRole(user.role) };
  }

  async authenticateAccount(authorization: string | undefined, now = new Date()): Promise<CustomerContext> {
    const user = await this.verifiedUser(authorization, now);
    if (!user.customerAccount) {
      throw new ForbiddenException('Customer access is required');
    }
    return { userId: user.id, role: this.customerRole(user.role), customerAccountId: user.customerAccount.id, sessionFamilyId: user.sessionFamilyId };
  }

  private customerRole(role: UserRole): CustomerSession['role'] {
    if (role === UserRole.RIDER || role === UserRole.CUSTOMER) return role;
    throw new ForbiddenException('Customer access is required');
  }

  private async verifiedUser(authorization: string | undefined, now: Date) {
    const claims = this.accessTokens.verify(readBearerToken(authorization), now);
    if (claims.role !== UserRole.RIDER && claims.role !== UserRole.CUSTOMER) {
      throw new ForbiddenException('Customer access is required');
    }

    const session = await this.prisma.refreshSession.findUnique({ where: { id: claims.sid } });
    if (
      !session
      || session.userId !== claims.sub
      || session.revokedAt
      || session.replacedBySessionId
      || session.expiresAt <= now
    ) {
      return rejectClosedSession(this.prisma, session?.userId === claims.sub ? session : null);
    }
    if (session.appRole !== UserRole.CUSTOMER) {
      throw new ForbiddenException('Customer access is required');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      include: { customerAccount: true },
    });
    if (!user || user.role !== claims.role) {
      throw new UnauthorizedException('Authentication failed');
    }
    if (
      (user.role !== UserRole.RIDER && user.role !== UserRole.CUSTOMER)
      || user.accountStatus !== AccountStatus.ACTIVE
      || !hasAccountCredential(user)
    ) {
      throw new ForbiddenException('Customer access is required');
    }
    return { ...user, sessionFamilyId: session.familyId };
  }
}
