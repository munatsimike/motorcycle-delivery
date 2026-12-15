import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { resolveTraceCustomer, traceWindowOpen } from './gps-diagnostics.js';

// Resolve one existing customer on the private development database. No user or session writes.
@Injectable()
export class GpsTraceActivation implements OnApplicationBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap() {
    resolveTraceCustomer(undefined);
    if (!traceWindowOpen()) return;
    const phone = process.env.GPS_TRACE_PHONE;
    const name = process.env.GPS_TRACE_NAME;
    if (!phone || !/^\+[1-9]\d{7,14}$/.test(phone) || !name?.trim()) return;
    try {
      const user = await this.prisma.user.findUnique({
        where: { phone },
        select: { accountStatus: true, customerAccount: { select: { id: true, name: true } } },
      });
      const account = user?.customerAccount;
      if (user?.accountStatus !== 'ACTIVE' || !account || account.name !== name) {
        Logger.warn('GPS diagnostics disabled: customer match failed');
        return;
      }
      const owner = await this.prisma.user.findUnique({
        where: { id: process.env.ADMIN_DEVELOPER_TOOLS_OWNER_ID! },
        select: { role: true, accountStatus: true },
      });
      if (owner?.role !== 'ADMIN' || owner.accountStatus !== 'ACTIVE') {
        Logger.warn('GPS diagnostics disabled: owner match failed');
        return;
      }
      resolveTraceCustomer(account.id);
      Logger.log('GPS diagnostics enabled for one verified customer UUID and owner until ' + process.env.GPS_TRACE_UNTIL);
    } catch {
      Logger.warn('GPS diagnostics disabled: account lookup failed');
    }
  }
}
