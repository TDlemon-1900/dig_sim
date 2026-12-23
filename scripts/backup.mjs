#!/usr/bin/env node
/**
 * 数据库 + 报告资产 + 元数据备份（P1 可执行运维脚本，适用于本地 Docker Compose 数据库）。
 * 用法：pnpm db:backup -- --label=pre-release
 * 产物（artifacts/backups/，已 gitignore）：*.dump、*.tgz、manifest-*.json（含 SHA256 与计数）。
 * 恢复：pnpm db:restore -- --dump=<path> --assets=<path> --confirm
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const label = (args.find((arg) => arg.startsWith('--label=')) ?? '--label=manual').split('=').slice(1).join('=') || 'manual';
const outDir = path.resolve(root, (args.find((arg) => arg.startsWith('--out-dir=')) ?? '--out-dir=artifacts/backups').split('=').slice(1).join('='));
mkdirSync(outDir, { recursive: true });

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
const rootEnv = readEnv('.env');
const apiEnv = readEnv('apps/api/.env');
const env = { ...rootEnv, ...apiEnv };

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
    throw new Error(`${cmd} ${cmdArgs.join(' ')} 失败（exit=${result.status}）：${String(result.stderr ?? '').slice(0, 600)}`);
  }
  return result.stdout;
}
function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const stamp = stampNow();
const dumpPath = path.join(outDir, `lab_twin-${stamp}.dump`);
const assetsPath = path.join(outDir, `lab_assets-${stamp}.tgz`);
const manifestPath = path.join(outDir, `manifest-${stamp}.json`);

let dbDump;
try {
  dbDump = run('docker', ['compose', 'exec', '-T', 'db', 'sh', '-c', 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc'], { encoding: 'buffer' });
} catch (error) {
  console.error('[backup] 无法通过 docker compose db 执行 pg_dump；请确认 Docker Compose 数据库服务已启动。');
  throw error;
}
writeFileSync(dumpPath, dbDump);

const countSql =
  "SELECT 'tables='||count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' " +
  "UNION ALL SELECT 'app_user='||count(*) FROM app_user " +
  "UNION ALL SELECT 'experiment_application='||count(*) FROM experiment_application " +
  "UNION ALL SELECT 'experiment_asset='||count(*) FROM experiment_asset " +
  "UNION ALL SELECT 'audit_log='||count(*) FROM audit_log";
const countsRaw = run('docker', ['compose', 'exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "${countSql}"`]);
const counts = {};
for (const line of countsRaw.split(/\r?\n/)) {
  const [key, value] = line.trim().split('=');
  if (key && value && /^\d+$/.test(value)) counts[key] = Number(value);
}

let assetsSha = null;
let assetsBytes = 0;
let assetsNote = 'local storage';
const storageDir = path.isAbsolute(env.STORAGE_DIR ?? '')
  ? env.STORAGE_DIR
  : path.resolve(root, 'apps/api', env.STORAGE_DIR ?? './storage');
let apiContainer = '';
try {
  apiContainer = run('docker', ['compose', 'ps', '-q', 'api']).trim();
} catch {
  apiContainer = '';
}
if (apiContainer) {
  const tarData = run('docker', ['compose', 'exec', '-T', 'api', 'tar', 'czf', '-', '-C', '/app/apps/api/storage', '.'], { encoding: 'buffer' });
  writeFileSync(assetsPath, tarData);
  assetsNote = 'docker volume via api container';
} else if (existsSync(storageDir) && statSync(storageDir).isDirectory()) {
  run('tar', ['-czf', assetsPath, '-C', storageDir, '.']);
} else {
  throw new Error('api 容器未运行，且本地 STORAGE_DIR 不存在，无法备份报告资产');
}
assetsSha = sha256(assetsPath);
assetsBytes = statSync(assetsPath).size;

let commit = null;
try {
  commit = run('git', ['rev-parse', '--short', 'HEAD']).trim();
} catch {
  // optional
}
const packageVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const manifest = {
  schemaVersion: 1,
  label,
  createdAt: new Date().toISOString(),
  database: env.POSTGRES_DB ?? 'lab_twin',
  appVersion: packageVersion,
  gitCommit: commit,
  counts,
  files: {
    dump: { file: path.basename(dumpPath), bytes: statSync(dumpPath).size, sha256: sha256(dumpPath), format: 'pg_dump custom (Fc)' },
    assets: { file: path.basename(assetsPath), bytes: assetsBytes, sha256: assetsSha, note: assetsNote },
  },
  restoreCommand: `pnpm db:restore -- --dump=artifacts/backups/${path.basename(dumpPath)} --assets=artifacts/backups/${path.basename(assetsPath)} --confirm`,
  note: '备份包含数据库、报告资产与元数据；请将整个目录复制到离线/异机介质并校验 SHA256。恢复演练请先阅读 docs/18-P1-运维与备份恢复手册.md。',
};
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ ok: true, outDir, manifest: manifestPath, files: manifest.files, counts }, null, 2));
