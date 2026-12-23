/**
 * B-06 Phase 1 历史队列清理 CLI（见 docs/11）。
 *
 * 用法：
 *   pnpm --filter @lab/api b06:queue-cleanup -- --expect=3                 # dry-run 预检
 *   pnpm --filter @lab/api b06:queue-cleanup -- --apply --expect=3         # 执行清理 + 审计
 *
 * 安全约束：
 * - 默认 dry-run，只读；
 * - --apply 必须带 --expect=<n>；目标数与预期不一致则直接失败，不修改数据；
 * - --application-id=<uuid> 可重复，用于局部演练/测试（生产迁移不传）。
 * - 执行前请按 docs/11 完成备份；执行后运行对账、backfill:audit-chain、verify:audit-chain。
 */
import 'dotenv/config';
import { createPrismaClient } from '../src/db/prisma';
import {
  applyQueueCleanup,
  planQueueCleanup,
  QueueCleanupCountMismatchError,
} from '../src/services/b06-queue-cleanup';

function valueOf(flag: string): string | undefined {
  const prefix = `--${flag}=`;
  const arg = process.argv.find((item) => item.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
}

function numberArg(flag: string): number | undefined {
  const raw = valueOf(flag);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new Error(`--${flag} 必须是非负整数，收到：${raw}`);
  return Number(raw);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const expectedCount = numberArg('expect');
  const applicationIds = process.argv
    .filter((arg) => arg.startsWith('--application-id='))
    .map((arg) => arg.slice('--application-id='.length))
    .filter(Boolean);

  if (apply && expectedCount === undefined) {
    throw new Error('--apply 必须同时提供 --expect=<n>（预期目标数），防止误扩大清理范围');
  }
  if (expectedCount !== undefined && expectedCount < 0) throw new Error('--expect 不能为负数');

  const prisma = createPrismaClient();
  try {
    if (!apply) {
      const targets = await planQueueCleanup(prisma, {
        expectedCount,
        ...(applicationIds.length > 0 ? { applicationIds } : {}),
      });
      console.log(
        JSON.stringify(
          {
            mode: 'dry-run',
            expectedCount: expectedCount ?? null,
            targetCount: targets.length,
            targets,
            note: '未修改任何数据；确认无误后加 --apply --expect=<n> 执行',
          },
          null,
          2,
        ),
      );
      return;
    }
    const result = await applyQueueCleanup(prisma, {
      expectedCount,
      ...(applicationIds.length > 0 ? { applicationIds } : {}),
    });
    console.log(
      JSON.stringify(
        {
          mode: 'apply',
          expectedCount,
          ...result,
          note:
            result.updated > 0
              ? '已清理并在同事务写入审计；请运行对账、backfill:audit-chain、verify:audit-chain'
              : '没有匹配的历史队列项；幂等空操作，未写审计',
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
  if (error instanceof QueueCleanupCountMismatchError) {
    console.error(`[b06-queue-cleanup] COUNT_MISMATCH: ${error.message}`);
  } else {
    console.error('[b06-queue-cleanup] FAILED:', error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
});
