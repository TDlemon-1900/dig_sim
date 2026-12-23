#!/usr/bin/env node
/**
 * 备份恢复脚本（PowerShell / Bash 通用）：
 *   1) 默认恢复主库：先停 api/web/worker → drop/create 主库 → pg_restore → 恢复报告资产 → 重新启动栈；
 *   2) 演练可指定 --target-db=<临时库> --drop-target（不动主库与运行中服务）；
 *   3) 强制 --confirm；校验 manifest SHA256 与关键表计数；失败即停止并提示。
 * 用法：
 *   pnpm db:restore -- --dump=artifacts/backups/lab_twin-<stamp>.dump --assets=artifacts/backups/lab_assets-<stamp>.tgz --confirm
 *   pnpm db:restore -- --dump=<dump> --target-db=lab_twin_restore_check --assets=<tgz> --assets-dir=artifacts/backups/restore-check-assets --confirm --drop-target
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback = null) => {
  const found = args.find((arg) => arg.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : fallback;
};
const confirm = args.includes('--confirm');
const dropTarget = args.includes('--drop-target');
const dumpArg = argValue('dump');
if (!confirm) throw new Error('恢复会覆盖目标数据库；必须显式传入 --confirm');
if (!dumpArg) throw new Error('必须提供 --dump=<备份 dump 路径>');
const dumpPath = path.resolve(root, dumpArg);
if (!existsSync(dumpPath)) throw new Error(`备份不存在：${dumpPath}`);
const assetsArg = argValue('assets');
const assetsPath = assetsArg ? path.resolve(root, assetsArg) : null;
if (assetsPath && !existsSync(assetsPath)) throw new Error(`资产备份不存在：${assetsPath}`);
const assetsDirArg = argValue('assets-dir');
const assetsDir = assetsDirArg ? path.resolve(root, assetsDirArg) : null;

function readEnv(relPath) {
  const map = {};
  const full = path.resolve(root, relPath);
  if (!existsSync(full)) return map;
  for (const line of readFileSync(full, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) map[match[1]] = match[2].trim();
  }
  return map;
}
const env = { ...readEnv('.env'), ...readEnv('apps/api/.env') };
const mainDb = env.POSTGRES_DB ?? 'lab_twin';
const targetDb = argValue('target-db', mainDb);
if (!/^[A-Za-z0-9_]+$/.test(targetDb)) throw new Error(`非法目标库名：${targetDb}`);
const isTemp = targetDb !== mainDb;

function run(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, {
    cwd: root,
    env: { ...process.env },
    encoding: options.encoding ?? 'utf8',
    input: options.input,
    maxBuffer: 1024 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw new Error(`${cmd} 启动失败：${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${cmd} ${cmdArgs.join(' ')} 失败（exit=${result.status}）：${String(result.stderr ?? '').slice(0, 800)}`);
  }
  return result.stdout;
}
function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
const dumpSha = sha256(dumpPath);
const base = path.basename(dumpPath);
const stampMatch = /lab_twin-(.+)\.dump$/.exec(base);
const manifestPath = stampMatch ? path.join(path.dirname(dumpPath), `manifest-${stampMatch[1]}.json`) : null;
let manifest = null;
if (manifestPath && existsSync(manifestPath)) {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expectedDumpSha = manifest.files?.dump?.sha256;
  if (expectedDumpSha && expectedDumpSha !== dumpSha) throw new Error(`dump SHA256 与 manifest 不一致：expected=${expectedDumpSha} actual=${dumpSha}`);
  if (assetsPath && manifest.files?.assets?.sha256 && manifest.files.assets.sha256 !== sha256(assetsPath)) {
    throw new Error('assets 备份 SHA256 与 manifest 不一致');
  }
} else {
  console.warn('[restore] 未找到同名 manifest，跳过 SHA256 对照（仍会校验 dump 文件存在）');
}
if (assetsPath) {
  const assetsSha = sha256(assetsPath);
  if (manifest?.files?.assets?.sha256 && manifest.files.assets.sha256 !== assetsSha) throw new Error('assets SHA256 校验失败');
}

const targetQ = `'${targetDb}'`;
const sql = (query) => run('docker', ['compose', 'exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d ${targetQ} -tAc "${query}"`]).trim();

let stopped = false;
try {
  if (!isTemp) {
    console.log('[restore] 停止 api/web/worker，避免恢复期间写入…');
    run('docker', ['compose', 'stop', 'api', 'web', 'worker']);
    stopped = true;
  }
  console.log(`[restore] 重建目标库 ${targetDb} 并 pg_restore…`);
  run(
    'docker',
    [
      'compose', 'exec', '-T', '-e', `POSTGRES_DB=${targetDb}`, 'db', 'sh', '-c',
      'dropdb -U "$POSTGRES_USER" --if-exists "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB" && pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges',
    ],
    { input: readFileSync(dumpPath) },
  );

  const actualCounts = {
    tables: Number(sql("SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")),
    app_user: Number(sql('SELECT count(*) FROM app_user')),
    experiment_application: Number(sql('SELECT count(*) FROM experiment_application')),
    experiment_asset: Number(sql('SELECT count(*) FROM experiment_asset')),
    audit_log: Number(sql('SELECT count(*) FROM audit_log')),
  };
  if (manifest?.counts) {
    for (const [key, expected] of Object.entries(manifest.counts)) {
      if (actualCounts[key] !== expected) throw new Error(`恢复后计数不一致 ${key}: expected=${expected} actual=${actualCounts[key]}`);
    }
  }

  let assetsRestored = false;
  if (assetsPath) {
    if (isTemp) {
      if (assetsDir) {
        mkdirSync(assetsDir, { recursive: true });
        run('tar', ['-xzf', assetsPath, '-C', assetsDir]);
        assetsRestored = true;
      } else {
        console.log('[restore] 临时库演练未指定 --assets-dir，跳过资产解包（已校验 SHA256）');
      }
    } else {
      console.log('[restore] 恢复报告资产命名卷…');
      run('docker', ['compose', 'run', '--rm', '--no-deps', '-T', '--entrypoint', 'tar', 'api', '-xzf', '-', '-C', '/app/apps/api/storage'], {
        input: readFileSync(assetsPath),
      });
      assetsRestored = true;
    }
  }

  if (!isTemp) {
    console.log('[restore] 重新启动 api/web/worker…');
    run('docker', ['compose', 'up', '-d', 'api', 'web', 'worker']);
    stopped = false;
  }

  if (isTemp && dropTarget) {
    run('docker', ['compose', 'exec', '-T', 'db', 'sh', '-c', `dropdb -U "$POSTGRES_USER" --if-exists ${targetQ}`]);
    console.log(`[restore] 已验证并删除临时库 ${targetDb}`);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        targetDb,
        isTemp,
        dump: { file: base, sha256: dumpSha },
        assetsRestored,
        actualCounts,
        manifestCounts: manifest?.counts ?? null,
        next: isTemp ? '临时库演练完成；主库未改动' : '主库已恢复；请运行健康检查、审计链校验并核对在途任务/资源占用后再开放',
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error('[restore] 失败：', error instanceof Error ? error.message : error);
  if (stopped && !isTemp) {
    console.error('[restore] 恢复过程失败；api/web/worker 仍处于停止状态，请先排查；原备份文件未改动。');
  }
  process.exitCode = 1;
  process.exit(1);
}
