import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { RiderListService } from './rider-list.service.js';

describe('RiderListService name search', () => {
  it('filters riders by name in one query and rejects an oversized name', async () => {
    const calls: unknown[] = [];
    const prisma = {
      $transaction(operations: unknown[]) {
        return Promise.all(operations.map((operation) => operation));
      },
      riderProfile: {
        count({ where }: { where: unknown }) {
          calls.push(where);
          return Promise.resolve(0);
        },
        findMany({ where }: { where: unknown }) {
          calls.push(where);
          return Promise.resolve([]);
        },
      },
    };
    const service = new RiderListService(prisma as never);
    await expect(service.list({ name: '  Tendai  ', page: '1', limit: '8' })).resolves.toMatchObject({
      data: [],
      pagination: { total: 0 },
    });
    expect(calls[0]).toEqual({ user: { fullName: { contains: 'Tendai', mode: 'insensitive' } } });
    await expect(service.list({ name: 'x'.repeat(81) })).rejects.toBeInstanceOf(BadRequestException);
  });
});
