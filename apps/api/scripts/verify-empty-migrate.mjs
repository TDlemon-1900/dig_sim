/**
 * 空库迁移验证（T2-13 / T2-15 证据）：
 * 新建临时数据库 → prisma migrate deploy → seed → 校验 52 张业务表、8 角色/31 权限/80 授权 → DROP DATABASE。
 * 不触碰 public 开发库数据，不改动 apps/api/storage（临时 STORAGE_DIR）。
 * 用法：pnpm --filter @lab/api verify:empty-migrate
 */
import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = process.env['DATABASE_URL'];
if (!baseUrl) throw new Error('DATABASE_URL 未配置（请检查 apps/api/.env）');

const database = `lab_verify_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const adminUrl = new URL(baseUrl);
adminUrl.searchParams.delete('schema');
const tempUrl = new URL(baseUrl);
tempUrl.pathname = `/${database}`;
tempUrl.searchParams.set('schema', 'public');
const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-empty-verify-'));
const env = { ...process.env, DATABASE_URL: tempUrl.toString(), STORAGE_DIR: tempStorage };
delete env['SEED_RESET'];

function run(label, args) {
  const result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args, {
    cwd: apiRoot,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status})`);
}

const admin = new pg.Client({ connectionString: adminUrl.toString() });
let connected = false;

try {
  console.log(`[verify-empty-migrate] create database ${database}`);
  await admin.connect();
  connected = true;
  await admin.query(`CREATE DATABASE "${database}"`);

  run('migrate deploy', ['exec', 'prisma', 'migrate', 'deploy', '--config', 'prisma7.config.ts']);
  run('seed', ['exec', 'tsx', 'prisma/seed.ts']);

  const tempAdmin = new URL(adminUrl);
  tempAdmin.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: tempAdmin.toString() });
  await client.connect();
  const counts = await client.query(`
    select
      (select count(*)::int from information_schema.tables
        where table_schema = 'public' and table_name not like '_prisma%') as tables,
      (select count(*)::int from app_role) as roles,
      (select count(*)::int from permission) as permissions,
      (select count(*)::int from role_permission) as grants,
      (select count(*)::int from app_user) as users
  `);
  await client.end();
  const row = counts.rows[0];
  console.log('[verify-empty-migrate] result:', JSON.stringify(row));
  const failures = [];
  if (row.tables !== 52) failures.push(`tables=${row.tables} (expected 52)`);
  if (row.roles !== 8) failures.push(`roles=${row.roles} (expected 8)`);
  if (row.permissions !== 31) failures.push(`permissions=${row.permissions} (expected 31)`);
  if (row.grants !== 80) failures.push(`grants=${row.grants} (expected 80)`);
  if (row.users !== 8) failures.push(`users=${row.users} (expected 8)`);
  if (failures.length > 0) throw new Error(`empty-db verification failed: ${failures.join('; ')}`);
  console.log('[verify-empty-migrate] PASS: empty database migrated, seeded and verified.');
} catch (error) {
  console.error('[verify-empty-migrate] FAILED:', error);
  process.exitCode = 1;
} finally {
  if (connected) {
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
  fs.rmSync(tempStorage, { recursive: true, force: true });
}
