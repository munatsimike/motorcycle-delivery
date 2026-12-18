import { createHash } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class RegistrationPlaceLimiter {
  constructor(private readonly prisma: PrismaService) {}

  async allow(ip: string): Promise<boolean> {
    const key = createHash('sha256').update(ip.trim() || 'unknown').digest('hex');
    try {
      const [result] = await this.prisma.$queryRaw<{ allowed: boolean }[]>`
        SELECT reserve_public_place_lookup(${key}) AS allowed
      `;
      return result?.allowed === true;
    } catch {
      throw new ServiceUnavailableException('Address search is temporarily unavailable. You can type the address.');
    }
  }
}
