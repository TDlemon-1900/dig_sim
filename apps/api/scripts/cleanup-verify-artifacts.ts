/**
 * 清理 verify-api.mjs 产生的验证数据（不重置种子、不改用户/会话）。
 * 用法：pnpm --filter @lab/api exec tsx scripts/cleanup-verify-artifacts.ts
 * 识别规则：实验名称以「验证用-」开头；设备名称以「验证用-设备」/「测试视觉相机」开头；算法名称以「验证用」开头。
 * 同时删除这些申请运行生成的真实报告文件（STORAGE_DIR/reports/report-<runNo>.md）。
 */
import 'dotenv/config';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { env } from '../src/config/env';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL 未配置');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

async function main(): Promise<void> {
  const apps = await prisma.experimentApplication.findMany({
    where: { name: { startsWith: '验证用-' } },
    select: { id: true, code: true },
  });
  const appIds = apps.map((a) => a.id);
  const devices = await prisma.device.findMany({
    where: {
      OR: [{ name: { startsWith: '验证用-设备' } }, { name: { startsWith: '测试视觉相机' } }],
    },
    select: { id: true, code: true },
  });
  const deviceIds = devices.map((d) => d.id);
  const runs = appIds.length
    ? await prisma.experimentRun.findMany({ where: { applicationId: { in: appIds } }, select: { runNo: true } })
    : [];
  const algorithms = await prisma.algorithmVersion.findMany({
    where: { name: { startsWith: '验证用' } },
    select: { id: true, name: true },
  });
  const algorithmIds = algorithms.map((a) => a.id);
  const alerts = appIds.length
    ? await prisma.alertRecord.findMany({ where: { applicationId: { in: appIds } }, select: { id: true } })
    : [];
  const alertIds = alerts.map((a) => a.id);

  console.log('[cleanup] 待清理：', {
    apps: apps.map((a) => a.code),
    devices: devices.map((d) => d.code),
    algorithms: algorithms.map((a) => a.name),
    alerts: alertIds.length,
  });

  // 释放仍指向这些申请的资源
  const heldDevices = appIds.length
    ? await prisma.device.findMany({ where: { currentApplicationId: { in: appIds } } })
    : [];
  for (const device of heldDevices) {
    await prisma.device.update({
      where: { id: device.id },
      data: {
        currentApplicationId: null,
        status: device.status === 'OCCUPIED' ? 'AVAILABLE' : device.status,
        dispatchBlocked: false,
        blockReason: null,
      },
    });
  }
  if (appIds.length) {
    await prisma.station.updateMany({
      where: { currentApplicationId: { in: appIds } },
      data: { status: 'FREE', currentApplicationId: null, currentRunId: null, holdReason: null },
    });
    await prisma.sharedRegion.updateMany({
      where: { currentApplicationId: { in: appIds } },
      data: { status: 'FREE', occupantCount: 0, currentApplicationId: null, currentRunIds: [], holdReason: null },
    });
  }

  // 审计日志（先查再删）
  if (appIds.length || deviceIds.length || algorithmIds.length || alertIds.length) {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { entityType: 'ExperimentApplication', entityId: { in: appIds } },
          { entityType: 'Device', entityId: { in: deviceIds } },
          { entityType: 'AlgorithmVersion', entityId: { in: algorithmIds } },
          { entityType: 'AlertRecord', entityId: { in: alertIds } },
        ],
      },
    });
  }

  if (appIds.length) {
    await prisma.alertRecord.deleteMany({ where: { applicationId: { in: appIds } } });
    await prisma.assetLink.deleteMany({ where: { asset: { run: { applicationId: { in: appIds } } } } });
    await prisma.experimentAsset.deleteMany({ where: { run: { applicationId: { in: appIds } } } });
    await prisma.dispatchTask.deleteMany({ where: { run: { applicationId: { in: appIds } } } });
    await prisma.fieldEvent.deleteMany({ where: { run: { applicationId: { in: appIds } } } });
    await prisma.stepRecord.deleteMany({ where: { run: { applicationId: { in: appIds } } } });
    await prisma.interruptionRecord.deleteMany({ where: { run: { applicationId: { in: appIds } } } });
    await prisma.resourceReservation.deleteMany({ where: { applicationId: { in: appIds } } });
    await prisma.queueEntry.deleteMany({ where: { applicationId: { in: appIds } } });
    await prisma.experimentRun.deleteMany({ where: { applicationId: { in: appIds } } });
    await prisma.experimentApplication.deleteMany({ where: { id: { in: appIds } } });
  }
  if (deviceIds.length) {
    await prisma.maintenanceRecord.deleteMany({ where: { resourceType: 'DEVICE', resourceId: { in: deviceIds } } });
    await prisma.deviceCapability.deleteMany({ where: { deviceId: { in: deviceIds } } });
    await prisma.device.deleteMany({ where: { id: { in: deviceIds } } });
  }
  if (algorithmIds.length) {
    await prisma.algorithmVersion.deleteMany({ where: { id: { in: algorithmIds } } });
  }
  // 删除生成的报告文件
  for (const run of runs) {
    await rm(path.join(env.STORAGE_DIR, 'reports', `report-${run.runNo}.md`), { force: true });
  }

  const remainingApps = await prisma.experimentApplication.count();
  const remainingDevices = await prisma.device.count();
  const remainingAlgorithms = await prisma.algorithmVersion.count();
  console.log('[cleanup] 完成。剩余：', { applications: remainingApps, devices: remainingDevices, algorithms: remainingAlgorithms });
}

main()
  .catch((error) => {
    console.error('[cleanup] 失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
