/**
 * 数据库盘点（只读）：用于核对种子/联调/测试数据，不修改任何数据。
 * 用法：pnpm --filter @lab/api exec tsx scripts/inspect-db.ts
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL 未配置');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

async function main(): Promise<void> {
  const [
    users,
    devices,
    applications,
    algorithms,
    alerts,
    audits,
    runs,
    batches,
    templates,
    samples,
    scenarios,
    rules,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.device.count(),
    prisma.experimentApplication.count(),
    prisma.algorithmVersion.count(),
    prisma.alertRecord.count(),
    prisma.auditLog.count(),
    prisma.experimentRun.count(),
    prisma.virtualBatch.count(),
    prisma.experimentTemplate.count(),
    prisma.sample.count(),
    prisma.scenario.count(),
    prisma.evaluationRule.count(),
  ]);
  console.log('计数：', { users, devices, applications, algorithms, alerts, audits, runs, batches, templates, samples, scenarios, rules });

  console.log('\n设备（非 AMR/ARM/CAM-0x 种子编号）：');
  for (const d of await prisma.device.findMany({
    where: { NOT: { code: { in: ['AMR-01', 'AMR-02', 'ARM-01', 'ARM-02', 'CAM-01', 'CAM-02', 'AMR-03', 'ARM-03', 'CAM-03', 'AMR-04'] } } },
    select: { id: true, code: true, name: true, status: true, labAreaId: true },
  })) {
    console.log(' ', d);
  }

  console.log('\n实验申请（全部）：');
  for (const a of await prisma.experimentApplication.findMany({
    orderBy: { createdAt: 'asc' },
    select: { code: true, name: true, status: true, cancelType: true, labAreaId: true },
  })) {
    console.log(' ', [a.code, a.status, a.cancelType ?? '-', a.name].join(' | '));
  }

  console.log('\n算法版本（全部）：');
  for (const a of await prisma.algorithmVersion.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true, code: true, name: true, version: true, status: true, submittedById: true, approvedById: true },
  })) {
    console.log(' ', [a.code, a.version, a.status, JSON.stringify(a.name), a.id].join(' | '));
  }

  console.log('\n告警（按状态）：');
  for (const a of await prisma.alertRecord.findMany({
    orderBy: { createdAt: 'asc' },
    select: { code: true, level: true, status: true, title: true, applicationId: true },
  })) {
    console.log(' ', [a.code, a.level, a.status, a.title].join(' | '));
  }
}

main()
  .catch((error) => {
    console.error('[inspect] 失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
