/**
 * B-06 Phase 3 共享区旧派生缓存清理 CLI（occupantCount/currentRunIds）。
 * 用法：
 *   pnpm --filter @lab/api b06:clear-shared-caches -- --expect=5                  # dry-run
 *   pnpm --filter @lab/api b06:clear-shared-caches -- --apply --expect=5         # 执行
 * 默认 dry-run；--apply 必须带 --expect 防误改；--region-id=<uuid> 可重复（局部演练）；
 * 仅将旧缓存清零并写审计，不改预约/申请/状态。
 */
import 'dotenv/config';
import { createPrismaClient } from '../src/db/prisma';
import {
  applySharedCacheCleanup,
  planSharedCacheCleanup,
  SharedCacheCleanupCountMismatchError,
} from '../src/services/b06-shared-cache-cleanup';

function numberArg(flag: string): number | undefined {
  const prefix = `--${flag}=`;
  const arg = process.argv.find((item) => item.startsWith(prefix));
  if (!arg) return undefined;
  const raw = arg.slice(prefix.length);
  if (!/^\d+$/.test(raw)) throw new Error(`--${flag} 必须是非负整数，收到：${raw}`);
  return Number(raw);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const expectedCount = numberArg('expect');
  const regionIds = process.argv
    .filter((arg) => arg.startsWith('--region-id='))
    .map((arg) => arg.slice('--region-id='.length))
    .filter(Boolean);
  if (apply && expectedCount === undefined) throw new Error('--apply 必须同时提供 --expect=<n>');

  const prisma = createPrismaClient();
  try {
    if (!apply) {
      const targets = await planSharedCacheCleanup(prisma, regionIds.length > 0 ? { regionIds } : {});
      console.log(
        JSON.stringify(
          {
            mode: 'dry-run',
            expectedCount: expectedCount ?? null,
            targetCount: targets.length,
            targets,
            note: '未修改任何数据；确认后加 --apply --expect=<n> 执行',
          },
          null,
          2,
        ),
      );
      if (expectedCount !== undefined && targets.length !== expectedCount) {
        throw new SharedCacheCleanupCountMismatchError(expectedCount, targets.length);
      }
      return;
    }
    const result = await applySharedCacheCleanup(prisma, {
      expectedCount,
      ...(regionIds.length > 0 ? { regionIds } : {}),
    });
    console.log(
      JSON.stringify(
        {
          mode: 'apply',
          expectedCount,
          ...result,
          note: result.updated > 0 ? '已清零旧缓存并写审计；请运行对账 + backfill/verify 审计链' : '没有需要清理的旧缓存；幂等空操作',
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  if (error instanceof SharedCacheCleanupCountMismatchError) {
    console.error(`[b06-clear-shared-caches] COUNT_MISMATCH: ${error.message}`);
  } else {
    console.error('[b06-clear-shared-caches] FAILED:', error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
});
