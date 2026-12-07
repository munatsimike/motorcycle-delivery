import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DispatchConfigService } from './dispatch-config.service.js';

const ADMIN = { userId: 'admin-1' };
const NOW = new Date('2026-12-07T09:00:00.000Z');

describe('DispatchConfigService', () => {
  it('rejects a missing configuration', async () => {
    const ctx = context();
    await expect(ctx.service.current()).rejects.toBeInstanceOf(NotFoundException);
  });

  it('versions a change, keeps one active row, and writes the audit in the same transaction', async () => {
    const ctx = context();
    const first = await ctx.service.replace(ADMIN, { maximumRadiusKilometres: 10 }, NOW);
    expect(first).toEqual({ configVersion: 1, maximumRadiusMetres: 10_000, maximumRadiusKilometres: 10 });
    expect(ctx.queries.some((sql) => sql.includes('FOR UPDATE'))).toBe(true);

    const same = await ctx.service.replace(ADMIN, { maximumRadiusKilometres: 10 }, NOW);
    expect(same.configVersion).toBe(1);
    expect(ctx.configs).toHaveLength(1);
    expect(ctx.audits).toHaveLength(1);

    const second = await ctx.service.replace(ADMIN, { maximumRadiusKilometres: 4 }, NOW);
    expect(second).toEqual({ configVersion: 2, maximumRadiusMetres: 4_000, maximumRadiusKilometres: 4 });
    expect(ctx.configs.filter((row) => row.isActive)).toEqual([
      expect.objectContaining({ configVersion: 2, maximumRadiusMetres: 4_000 }),
    ]);
    expect(ctx.audits).toEqual([
      expect.objectContaining({
        configVersion: 1,
        actorType: 'ADMIN',
        actorId: 'admin-1',
        previousMaximumRadiusMetres: null,
        newMaximumRadiusMetres: 10_000,
      }),
      expect.objectContaining({
        configVersion: 2,
        previousMaximumRadiusMetres: 10_000,
        newMaximumRadiusMetres: 4_000,
      }),
    ]);
    expect(ctx.deliveries).toEqual([{ id: 'open-search', dispatchRadiusMetres: 10_000 }]);
  });

  it('rejects kilometres outside 1 to 30 without publishing', async () => {
    const ctx = context();
    await ctx.service.replace(ADMIN, { maximumRadiusKilometres: 10 }, NOW);
    for (const maximumRadiusKilometres of [0, 31, 1.5, 10.5, -1]) {
      await expect(ctx.service.replace(ADMIN, { maximumRadiusKilometres }, NOW)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(ctx.service.replace(ADMIN, {}, NOW)).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctx.service.replace(ADMIN, { maximumRadiusKilometres: '10' }, NOW)).rejects.toBeInstanceOf(BadRequestException);
    expect(ctx.configs).toEqual([expect.objectContaining({ configVersion: 1, isActive: true, maximumRadiusMetres: 10_000 })]);
    expect(ctx.audits).toHaveLength(1);
  });

  it('rolls back the version when the audit cannot be written', async () => {
    const ctx = context();
    await ctx.service.replace(ADMIN, { maximumRadiusKilometres: 10 }, NOW);
    ctx.failAudit = true;
    await expect(ctx.service.replace(ADMIN, { maximumRadiusKilometres: 30 }, NOW)).rejects.toThrow('audit failed');
    expect(ctx.configs).toEqual([expect.objectContaining({ configVersion: 1, isActive: true, maximumRadiusMetres: 10_000 })]);
    expect(ctx.audits).toHaveLength(1);
    expect(await ctx.service.current()).toMatchObject({ configVersion: 1, maximumRadiusMetres: 10_000 });
  });

  it('serializes concurrent publishes so versions stay unique and one row stays active', async () => {
    const ctx = context();
    await ctx.service.replace(ADMIN, { maximumRadiusKilometres: 10 }, NOW);
    const published = await Promise.all([
      ctx.service.replace(ADMIN, { maximumRadiusKilometres: 4 }, NOW),
      ctx.service.replace(ADMIN, { maximumRadiusKilometres: 30 }, NOW),
    ]);
    const versions = published.map((row) => row.configVersion).sort();
    expect(versions).toEqual([2, 3]);
    expect(new Set(ctx.configs.map((row) => row.configVersion)).size).toBe(3);
    expect(ctx.configs.filter((row) => row.isActive)).toHaveLength(1);
    expect(ctx.audits.map((row) => row.configVersion)).toEqual([1, 2, 3]);
    expect(ctx.deliveries[0]?.dispatchRadiusMetres).toBe(10_000);
  });
});

type ConfigRow = {
  id: string;
  configVersion: number;
  maximumRadiusMetres: number;
  isActive: boolean;
  createdById: string | null;
  createdAt: Date;
};

function context() {
  const configs: ConfigRow[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const deliveries = [{ id: 'open-search', dispatchRadiusMetres: 10_000 }];
  const queries: string[] = [];
  let nextId = 1;
  let failAudit = false;
  let tail = Promise.resolve();
  const db = {
    dispatchConfig: {
      async findFirst({ where }: { where: { isActive: boolean } }) {
        return configs.find((row) => row.isActive === where.isActive) ?? null;
      },
      async update({ where, data }: { where: { id: string }; data: { isActive?: boolean } }) {
        if ('maximumRadiusMetres' in data) {
          throw new Error('historical dispatch configuration was edited');
        }
        const row = configs.find((item) => item.id === where.id);
        if (!row) throw new Error('missing dispatch configuration');
        Object.assign(row, data);
        return row;
      },
      async create({ data }: { data: Omit<ConfigRow, 'id'> }) {
        if (configs.some((row) => row.configVersion === data.configVersion)) {
          const error = new Error('Unique constraint failed');
          Object.assign(error, { code: 'P2002' });
          throw error;
        }
        if (data.isActive && configs.some((row) => row.isActive)) {
          const error = new Error('duplicate active dispatch configuration');
          Object.assign(error, { code: 'P2002' });
          throw error;
        }
        const row = { id: `config-${nextId}`, ...data };
        nextId += 1;
        configs.push(row);
        return row;
      },
    },
    dispatchConfigAudit: {
      async create({ data }: { data: Record<string, unknown> }) {
        if (failAudit) {
          throw new Error('audit failed');
        }
        audits.push(data);
        return data;
      },
    },
    delivery: {
      async update() {
        throw new Error('existing search snapshot was changed');
      },
    },
    async $queryRaw(strings: TemplateStringsArray) {
      queries.push(strings.join(' '));
      return [];
    },
    async $transaction<T>(callback: (tx: object) => Promise<T>) {
      const previous = tail;
      let release = () => {};
      tail = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      const configBackup = configs.map((row) => ({ ...row }));
      const auditBackup = audits.map((row) => ({ ...row }));
      try {
        return await callback(db);
      } catch (error) {
        configs.splice(0, configs.length, ...configBackup);
        audits.splice(0, audits.length, ...auditBackup);
        throw error;
      } finally {
        release();
      }
    },
  };
  return {
    service: new DispatchConfigService(db as unknown as PrismaService),
    configs,
    audits,
    deliveries,
    queries,
    set failAudit(value: boolean) {
      failAudit = value;
    },
  };
}
