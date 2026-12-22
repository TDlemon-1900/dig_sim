/**
 * 定向清理：删除前端联调时因编码问题误创建的乱码算法版本（name 全为 '?'，version 为 v0.0.1-test / v0.0.2-test）。
 * 仅删除 name 匹配 /^\?+$/ 且 version 在指定列表内的记录及其审计日志，不动其它数据。
 * 用法：pnpm --filter @lab/api exec tsx scripts/cleanup-garbled-algorithms.ts
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL 未配置');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

async function main(): Promise<void> {
  const candidates = await prisma.algorithmVersion.findMany({
    where: { version: { in: ['v0.0.1-test', 'v0.0.2-test'] } },
    select: { id: true, code: true, name: true, version: true, status: true },
  });
  // 只处理 name 全为 '?' 的乱码记录（避免误删正常命名的版本）
  const targets = candidates.filter((item) => /^\?+$/.test(item.name));
  if (targets.length === 0) {
    console.log('[cleanup-garbled] 未找到匹配的乱码算法版本（可能已清理）。');
    return;
  }
  const ids = targets.map((t) => t.id);
  console.log('[cleanup-garbled] 待删除：', targets.map((t) => `${t.code} / ${t.version} / ${t.status}`));

  for (const id of ids) {
    const refApps = await prisma.experimentApplication.count({ where: { algorithmVersionId: id } });
    const refRuns = await prisma.experimentRun.count({ where: { algorithmVersionId: id } });
    const refBatches = await prisma.virtualBatch.count({ where: { algorithmVersionId: id } });
    const refVRuns = await prisma.virtualRun.count({ where: { algorithmVersionId: id } });
    if (refApps + refRuns + refBatches + refVRuns > 0) {
      console.warn(`[cleanup-garbled] 跳过 ${id}：仍被引用（apps=${refApps}, runs=${refRuns}, batches=${refBatches}, vruns=${refVRuns}）`);
      continue;
    }
    const audits = await prisma.auditLog.deleteMany({
      where: { entityType: 'AlgorithmVersion', entityId: id },
    });
    const deleted = await prisma.algorithmVersion.delete({ where: { id } });
    console.log(`[cleanup-garbled] 已删除 ${deleted.code}（${deleted.version}），同时清理审计 ${audits.count} 条`);
  }
  console.log('[cleanup-garbled] 完成。剩余算法版本：', await prisma.algorithmVersion.count());
}

main()
  .catch((error) => {
    console.error('[cleanup-garbled] 失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
