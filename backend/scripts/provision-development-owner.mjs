import { PrismaService } from '../dist/prisma/prisma.service.js';

const email = 'munatsimike@gmail.com';
const id = process.env.ADMIN_DEVELOPER_TOOLS_OWNER_ID?.trim().toLowerCase();
const passwordHash = process.env.RIDERS_DEV_BOOTSTRAP_HASH?.trim();
const database = URL.parse(process.env.DATABASE_URL ?? '');

if (
  process.env.RIDERS_DEPLOY_ENV !== 'development'
  || process.env.RAILWAY_ENVIRONMENT_NAME !== 'development'
  || database?.hostname !== 'postgres-development.railway.internal'
  || database.pathname !== '/riders_development'
  || !id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
  || !passwordHash?.startsWith('$argon2id$')
) {
  throw new Error('Development owner setup refused invalid environment or credentials');
}

const prisma = new PrismaService();
try {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(724311, 1)::text`;
    const owner = await tx.user.findUnique({ where: { email } });
    if (owner?.id === id && owner.role === 'ADMIN' && owner.accountStatus === 'ACTIVE'
      && owner.passwordHash === passwordHash) return;
    if (owner || await tx.user.findFirst({ where: { role: 'ADMIN' } })) {
      throw new Error('Owner setup refused to replace an account');
    }
    await tx.user.create({ data: {
      id, email, fullName: 'Riders Owner', role: 'ADMIN', accountStatus: 'ACTIVE', passwordHash,
    } });
  });
  console.log('Verified the Development owner account and its configured ID.');
} catch {
  console.error('Development owner setup did not complete. No account data was logged.');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
