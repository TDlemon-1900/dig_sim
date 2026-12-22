#!/usr/bin/env node
/**
 * 创建本地 .env 文件（若不存在）：
 *   - 根目录 .env（Docker Compose 使用）
 *   - apps/api/.env（API 本地开发使用）
 *   - apps/web/.env（Web 本地开发使用）
 * 已存在的 .env 不会被覆盖。
 */
import { copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const targets = ['.env', 'apps/api/.env', 'apps/web/.env'];

for (const rel of targets) {
  const src = resolve(root, `${rel}.example`);
  const dst = resolve(root, rel);
  if (!existsSync(src)) {
    console.warn(`[setup-env] 跳过（缺少模板）: ${rel}.example`);
    continue;
  }
  if (existsSync(dst)) {
    console.log(`[setup-env] 已存在，保留: ${rel}`);
    continue;
  }
  copyFileSync(src, dst);
  console.log(`[setup-env] 已创建: ${rel}`);
}
