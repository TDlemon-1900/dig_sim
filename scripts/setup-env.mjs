#!/usr/bin/env node
/**
 * 创建/加固本地 .env 文件：
 *   - 根目录 .env（Docker Compose 使用）
 *   - apps/api/.env（API 本地开发使用）
 *   - apps/web/.env（Web 本地开发使用）
 *
 * 行为：
 *   1) 缺失时从 *.env.example 创建，并生成随机 POSTGRES_PASSWORD / JWT_SECRET；
 *   2) 已存在时保留既有配置，仅当 JWT_SECRET 仍为示例占位值时替换为随机值；
 *   3) 不覆盖已有 .env，不打印任何密钥值。
 *
 * 说明：随机数据库口令仅在首次创建时写入 root .env 与 apps/api/.env；
 * 若已有数据库卷使用旧口令，请 `docker compose down -v` 重建或手动同步。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const randomSecret = () => randomBytes(32).toString('hex');
const randomPassword = () => randomBytes(18).toString('base64url');
const WEAK_SECRET = /^(change-me|CHANGE_ME|dev-only|secret|changeme)/i;

function read(rel) {
  return readFileSync(resolve(root, rel), 'utf8');
}
function write(rel, content) {
  writeFileSync(resolve(root, rel), content, 'utf8');
}
function replaceKey(content, key, value) {
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(content) ? content.replace(re, `${key}=${value}`) : content;
}
function getKey(content, key) {
  const match = new RegExp(`^${key}=(.*)$`, 'm').exec(content);
  return match ? match[1].trim() : '';
}

const created = [];
const hardened = [];
const kept = [];

// 1) 根 .env（Compose）
const rootExample = read('.env.example');
let rootEnv;
let dbPassword;
if (existsSync(resolve(root, '.env'))) {
  rootEnv = read('.env');
  const current = getKey(rootEnv, 'JWT_SECRET');
  if (!current || WEAK_SECRET.test(current) || current.length < 32) {
    rootEnv = replaceKey(rootEnv, 'JWT_SECRET', randomSecret());
    write('.env', rootEnv);
    hardened.push('JWT_SECRET');
  } else {
    kept.push('.env');
  }
  dbPassword = getKey(rootEnv, 'POSTGRES_PASSWORD');
} else {
  const jwt = randomSecret();
  dbPassword = randomPassword();
  rootEnv = replaceKey(replaceKey(rootExample, 'POSTGRES_PASSWORD', dbPassword), 'JWT_SECRET', jwt);
  write('.env', rootEnv);
  created.push('.env');
}
// 解析最终口令（已有 .env 或刚生成）
dbPassword = getKey(rootEnv, 'POSTGRES_PASSWORD');
const rootJwt = getKey(rootEnv, 'JWT_SECRET');

// 2) apps/api/.env
if (existsSync(resolve(root, 'apps/api/.env'))) {
  let apiEnv = read('apps/api/.env');
  const current = getKey(apiEnv, 'JWT_SECRET');
  let changed = false;
  if (!current || WEAK_SECRET.test(current) || current.length < 32) {
    apiEnv = replaceKey(apiEnv, 'JWT_SECRET', rootJwt);
    changed = true;
    hardened.push('apps/api/.env JWT_SECRET');
  }
  // 已有 api/.env 的 DATABASE_URL 保持不动（避免破坏已有本地数据库）；仅在新环境生成时同步新口令
  if (changed) write('apps/api/.env', apiEnv);
  else kept.push('apps/api/.env');
} else {
  const apiExample = read('apps/api/.env.example');
  let apiEnv = replaceKey(apiExample, 'JWT_SECRET', rootJwt);
  apiEnv = apiEnv.replace(
    /^DATABASE_URL=postgresql:\/\/([^:]+):[^@]+@/m,
    `DATABASE_URL=postgresql://$1:${dbPassword}@`,
  );
  write('apps/api/.env', apiEnv);
  created.push('apps/api/.env');
}

// 3) apps/web/.env
if (existsSync(resolve(root, 'apps/web/.env'))) {
  kept.push('apps/web/.env');
} else {
  write('apps/web/.env', read('apps/web/.env.example'));
  created.push('apps/web/.env');
}

for (const item of created) console.log(`[setup-env] 已创建: ${item}（含随机密钥；请勿提交 .env）`);
for (const item of hardened) console.log(`[setup-env] 已加固: ${item}（占位值已替换为随机值）`);
for (const item of kept) console.log(`[setup-env] 已存在，保留: ${item}`);
console.log('[setup-env] 完成。Docker 首次启动/口令变更后如需重置数据库：docker compose down -v && docker compose up -d --build');
