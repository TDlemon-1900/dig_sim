/**
 * P2 数据出口初版：实验资料下载（校验/权限）+ 实验档案 JSON 导出（ExportRecord/审计/下载）。
 * 使用临时资料文件与临时导出记录，afterAll 清理。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp } from '../../src/app';
import { env } from '../../src/config/env';
import { createPrismaClient } from '../../src/db/prisma';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const count = await prisma.user.count();
    await prisma.$disconnect();
    return count > 0;
  } catch {
    return false;
  }
})();
const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('P2 数据导出与资料下载', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  const suffix = Date.now();
  let adminCookie = '';
  let adminCsrf = '';
  let managerCookie = '';
  let managerCsrf = '';
  let implementerCookie = '';
  let implementerCsrf = '';
  let experimenterCookie = '';
  let experimenterCsrf = '';
  let reportAssetId = '';
  let reportAppId = '';
  let otherAppId = '';
  let tempAssetId = '';
  let legacyAssetId = '';
  let tempFile = '';
  let legacyFile = '';
  const exportIds: string[] = [];
  const exportFiles: string[] = [];

  async function login(username: string, password: string): Promise<{ cookie: string; csrf: string }> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const cookies = res.cookies ?? [];
    return {
      cookie: cookies.map((item) => `${item.name}=${item.value}`).join('; '),
      csrf: cookies.find((item) => item.name === 'lab_csrf')?.value ?? '',
    };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const admin = await login('admin', 'Admin@12345');
    adminCookie = admin.cookie;
    adminCsrf = admin.csrf;
    const manager = await login('manager', 'Manager@12345');
    managerCookie = manager.cookie;
    managerCsrf = manager.csrf;
    const implementer = await login('implementer', 'Implementer@12345');
    implementerCookie = implementer.cookie;
    implementerCsrf = implementer.csrf;
    const experimenter = await login('experimenter', 'Experimenter@12345');
    experimenterCookie = experimenter.cookie;
    experimenterCsrf = experimenter.csrf;

    const seededReport = await raw.experimentAsset.findFirstOrThrow({
      where: { assetType: 'RESULT', status: 'AVAILABLE', runId: { not: null }, requiredForArchive: true },
      include: { run: { include: { application: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    reportAssetId = seededReport.id;
    reportAppId = seededReport.run!.application.id;

    const experimenterUser = await raw.user.findUniqueOrThrow({ where: { username: 'experimenter' } });
    const otherApp = await raw.experimentApplication.findFirst({
      where: { id: { not: reportAppId }, applicantId: { not: experimenterUser.id } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    otherAppId = otherApp?.id ?? '';

    const dir = path.join(env.STORAGE_DIR, `test-exports-${suffix}`);
    mkdirSync(dir, { recursive: true });
    tempFile = path.join(dir, `asset-${suffix}.txt`);
    const content = Buffer.from('P2 资料下载测试文件：归档报告离线核验\n', 'utf8');
    writeFileSync(tempFile, content);
    const checksum = createHash('sha256').update(content).digest('hex');
    const tempAsset = await raw.experimentAsset.create({
      data: {
        code: `TST-AST-${suffix}`,
        name: 'P2 资料下载测试文件',
        assetType: 'TEST',
        fileName: path.basename(tempFile),
        sizeBytes: content.byteLength,
        mimeType: 'text/plain; charset=utf-8',
        storageUri: pathToFileURL(tempFile).href,
        checksum,
        status: 'AVAILABLE',
        requiredForArchive: false,
        runId: seededReport.runId!,
        sourceSystem: 'TEST',
      },
    });
    tempAssetId = tempAsset.id;

    // 跨主机/Docker 旧绝对 URI：文件实际位于当前 STORAGE_DIR/reports，按文件名回退（数据恢复/Docker 场景）
    legacyFile = path.join(env.STORAGE_DIR, 'reports', `legacy-${suffix}.txt`);
    mkdirSync(path.dirname(legacyFile), { recursive: true });
    const legacyContent = Buffer.from('跨主机回退测试：旧主机绝对 URI 文件可在当前存储目录解析\n', 'utf8');
    writeFileSync(legacyFile, legacyContent);
    const legacyAsset = await raw.experimentAsset.create({
      data: {
        code: `TST-LEGACY-${suffix}`,
        name: 'P2 跨主机路径回退测试文件',
        assetType: 'TEST',
        fileName: path.basename(legacyFile),
        sizeBytes: legacyContent.byteLength,
        mimeType: 'text/plain; charset=utf-8',
        storageUri: `file:///D:/legacy-host/apps/api/storage/reports/${path.basename(legacyFile)}`,
        checksum: createHash('sha256').update(legacyContent).digest('hex'),
        status: 'AVAILABLE',
        requiredForArchive: false,
        runId: seededReport.runId!,
        sourceSystem: 'TEST',
      },
    });
    legacyAssetId = legacyAsset.id;
  });

  afterAll(async () => {
    if (raw) {
      if (exportIds.length) {
        await raw.auditLog.deleteMany({
          where: { entityType: 'ExportRecord', entityId: { in: exportIds } },
        });
        await raw.exportRecord.deleteMany({ where: { id: { in: exportIds } } });
      }
      if (tempAssetId) await raw.experimentAsset.deleteMany({ where: { id: tempAssetId } });
      if (legacyAssetId) await raw.experimentAsset.deleteMany({ where: { id: legacyAssetId } });
      await raw.auditLog.deleteMany({ where: { entityType: 'ExperimentAsset', entityId: tempAssetId } }).catch(() => undefined);
    }
    for (const file of exportFiles) {
      if (file && existsSync(file)) rmSync(file, { force: true });
    }
    if (tempFile) rmSync(path.dirname(tempFile), { recursive: true, force: true });
    if (legacyFile) rmSync(legacyFile, { force: true });
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('资料下载：admin 200 且校验和一致；无权限 403/401；文件校验不一致 409', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/experiment-assets/${reportAssetId}/download`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''");
    expect(res.body).toContain('实验运行报告');
    const record = await raw.experimentAsset.findUniqueOrThrow({ where: { id: reportAssetId } });
    expect(record.checksum).toBe(createHash('sha256').update(res.body).digest('hex'));

    const unauth = await app.inject({ method: 'GET', url: `/api/v1/experiment-assets/${reportAssetId}/download` });
    expect(unauth.statusCode).toBe(401);
    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/v1/experiment-assets/${reportAssetId}/download`,
      headers: { cookie: implementerCookie },
    });
    expect(forbidden.statusCode).toBe(403);

    const good = await raw.experimentAsset.findUniqueOrThrow({ where: { id: tempAssetId } });
    const tampered = await app.inject({
      method: 'GET',
      url: `/api/v1/experiment-assets/${tempAssetId}/download`,
      headers: { cookie: adminCookie },
    });
    expect(tampered.statusCode).toBe(200);
    expect(tampered.body).toContain('P2 资料下载测试文件');
    await raw.experimentAsset.update({ where: { id: tempAssetId }, data: { checksum: '0'.repeat(64) } });
    const mismatch = await app.inject({
      method: 'GET',
      url: `/api/v1/experiment-assets/${tempAssetId}/download`,
      headers: { cookie: adminCookie },
    });
    expect(mismatch.statusCode).toBe(409);
    await raw.experimentAsset.update({ where: { id: tempAssetId }, data: { checksum: good.checksum } });

    const fallback = await app.inject({
      method: 'GET',
      url: `/api/v1/experiment-assets/${legacyAssetId}/download`,
      headers: { cookie: adminCookie },
    });
    expect(fallback.statusCode, fallback.body.slice(0, 300)).toBe(200);
    expect(fallback.body).toContain('跨主机回退测试');
  });

  it('实验档案导出：写 ExportRecord + 审计 + 本地 JSON 包，可列表与下载；数据完整', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/exports',
      headers: { cookie: adminCookie, 'x-csrf-token': adminCsrf },
      payload: { applicationId: reportAppId, purpose: 'P2 导出验证' },
    });
    expect(created.statusCode, created.body.slice(0, 800)).toBe(201);
    const dto = created.json().data;
    expect(dto.code).toMatch(/^EXPORT-\d{8}-\d{4}$/);
    expect(dto.applicationId).toBe(reportAppId);
    expect(dto.status).toBe('READY');
    expect(dto.format).toBe('JSON');
    expect(dto.packageAvailable).toBe(true);
    expect(dto.checksum).toMatch(/^[0-9a-f]{64}$/);
    exportIds.push(dto.id);

    const record = await raw.exportRecord.findUniqueOrThrow({ where: { id: dto.id } });
    expect(record.packageUri).toMatch(/^file:/);
    const filePath = path.resolve(env.STORAGE_DIR, 'exports', dto.fileName);
    exportFiles.push(filePath);
    expect(existsSync(filePath)).toBe(true);
    expect(createHash('sha256').update(readFileSync(filePath)).digest('hex')).toBe(record.checksum);
    const audit = await raw.auditLog.findFirst({ where: { entityType: 'ExportRecord', entityId: dto.id, action: 'export.create' } });
    expect(audit).toBeTruthy();
    expect(audit?.details).toMatchObject({ applicationId: reportAppId, format: 'JSON', fileCount: 1 });

    const download = await app.inject({
      method: 'GET',
      url: `/api/v1/exports/${dto.id}/download`,
      headers: { cookie: adminCookie },
    });
    expect(download.statusCode, download.body.slice(0, 500)).toBe(200);
    expect(download.headers['content-type']).toContain('application/json');
    const payload = download.json();
    expect(payload.application.id).toBe(reportAppId);
    expect(payload.manifest.applicationCode).toBeTruthy();
    expect(payload.flowVersionSnapshot).toBeTruthy();
    expect(createHash('sha256').update(download.body).digest('hex')).toBe(record.checksum);
    expect(payload.manifest.packageIntegrity.note).toContain('ExportRecord.checksum');
    expect(payload.manifest.counts.steps).toBeGreaterThanOrEqual(0);
    expect(payload.auditLogs.length).toBeGreaterThan(0);

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/exports?applicationId=${reportAppId}`,
      headers: { cookie: adminCookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.some((item: { id: string }) => item.id === dto.id)).toBe(true);
  });

  it('导出权限与数据范围：manager/implementer 无 export:create 403；无权限/跨用户 403/401', async () => {
    const manager = await app.inject({
      method: 'POST',
      url: '/api/v1/exports',
      headers: { cookie: managerCookie, 'x-csrf-token': managerCsrf },
      payload: { applicationId: reportAppId },
    });
    expect(manager.statusCode).toBe(403);
    const implementer = await app.inject({
      method: 'POST',
      url: '/api/v1/exports',
      headers: { cookie: implementerCookie, 'x-csrf-token': implementerCsrf },
      payload: { applicationId: reportAppId },
    });
    expect(implementer.statusCode).toBe(403);
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/v1/exports',
      payload: { applicationId: reportAppId },
    });
    expect(unauth.statusCode).toBe(401);
    if (otherAppId) {
      const cross = await app.inject({
        method: 'POST',
        url: '/api/v1/exports',
        headers: { cookie: experimenterCookie, 'x-csrf-token': experimenterCsrf },
        payload: { applicationId: otherAppId },
      });
      expect(cross.statusCode).toBe(403);
    }
  });
});
