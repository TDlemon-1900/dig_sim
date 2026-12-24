/**
 * 实验档案导出（P2 数据导出初版）：
 *  - POST /exports：按申请生成 JSON 档案包（申请/流程原配置/运行/步骤/事件/中断/派发/资料元数据/审计/队列/预约）并写 ExportRecord + 审计；
 *  - GET /exports：仅返回当前账号数据范围内的 APPLICATION 导出记录；
 *  - GET /exports/:id/download：下载本地 JSON 包（校验 SHA256，仅限 STORAGE_DIR）。
 * 说明：当前为单申请 JSON 导出；ZIP/对象存储/批量导出/留存到期由后续阶段实现，不把种子中的 s3 演示记录当真实文件。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { API_ROUTES, idParamSchema } from '@lab/shared';
import { canReadApplication, FORBIDDEN_APPLICATION_MESSAGE } from '../lib/access';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import { env } from '../config/env';
import { applicationDetailInclude } from '../lib/dto';
import { conflict, forbidden, notFound, validationError } from '../lib/errors';
import { dateKeyOf, nextCodeFromExisting } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok } from '../lib/response';
import { withTransactionRetry } from '../lib/tx';

const createExportBodySchema = z
  .object({
    applicationId: z.string().uuid(),
    purpose: z.string().trim().min(2).max(200).optional(),
  })
  .strict();

const listExportsQuerySchema = z.object({
  applicationId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const EXPORT_TTL_DAYS = 7;

type ExportRow = {
  id: string;
  code: string;
  exportType: string;
  scope: unknown;
  status: string;
  format: string;
  fileCount: number;
  packageUri: string | null;
  manifestUri: string | null;
  checksum: string | null;
  purpose: string | null;
  requestedByName: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

function parseScope(scope: unknown): { applicationId: string | null; applicationCode: string | null } {
  if (scope && typeof scope === 'object' && !Array.isArray(scope)) {
    const s = scope as Record<string, unknown>;
    return {
      applicationId: typeof s['applicationId'] === 'string' ? s['applicationId'] : null,
      applicationCode: typeof s['applicationCode'] === 'string' ? s['applicationCode'] : null,
    };
  }
  return { applicationId: null, applicationCode: null };
}

function localFileFromUri(uri: string | null): string | null {
  if (!uri || !uri.startsWith('file:')) return null;
  try {
    const resolved = path.resolve(fileURLToPath(uri));
    const storageRoot = path.resolve(env.STORAGE_DIR);
    if (resolved !== storageRoot && !resolved.startsWith(storageRoot + path.sep)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function toExportDTO(row: ExportRow) {
  const scope = parseScope(row.scope);
  const filePath = localFileFromUri(row.packageUri);
  return {
    id: row.id,
    code: row.code,
    exportType: row.exportType,
    applicationId: scope.applicationId,
    applicationCode: scope.applicationCode,
    status: row.status,
    format: row.format,
    fileCount: row.fileCount,
    checksum: row.checksum,
    purpose: row.purpose,
    requestedByName: row.requestedByName,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    packageAvailable: Boolean(filePath && existsSync(filePath)),
    fileName: filePath ? path.basename(filePath) : row.packageUri ? path.basename(row.packageUri) : null,
  };
}

export const exportRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    API_ROUTES.exports,
    {
      preHandler: [app.authenticate, app.requirePermission('export:create')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['导出'],
        summary: '导出实验档案（JSON 包 + 导出记录 + 审计）',
        description:
          '对当前账号数据范围内的实验申请生成 JSON 档案包：申请、流程版本原配置、运行、步骤、现场事件、中断/恢复、派发任务、资料元数据、队列、预约与审计日志；返回 ExportRecord。需要 export:create 权限与 experiment:read 数据范围。',
        body: createExportBodySchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const appRow = await app.prisma.experimentApplication.findUnique({
        where: { id: body.applicationId },
        include: applicationDetailInclude,
      });
      if (!appRow) throw notFound('实验申请不存在');
      if (!canReadApplication(actor, appRow)) throw forbidden(FORBIDDEN_APPLICATION_MESSAGE);

      const now = new Date();
      const purpose = body.purpose ?? '实验档案导出';
      const queueEntries = await app.prisma.queueEntry.findMany({
        where: { applicationId: appRow.id },
        orderBy: [{ enqueuedAt: 'asc' }, { id: 'asc' }],
      });
      const reservations = await app.prisma.resourceReservation.findMany({
        where: { applicationId: appRow.id },
        orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
      });
      const flowVersionFull = await app.prisma.flowVersion.findUnique({
        where: { id: appRow.flowVersionId },
      });
      const auditLogs = await app.prisma.auditLog.findMany({
        where: {
          OR: [
            { entityType: 'ExperimentApplication', entityId: appRow.id },
            ...(appRow.run
              ? [
                  { entityType: 'ExperimentRun', entityId: appRow.run.id },
                  { entityType: 'ExperimentRun', entityId: appRow.run.runNo },
                ]
              : []),
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

      const missingAssets = (appRow.run?.assets ?? [])
        .filter((asset) => asset.status === 'MISSING' || asset.missingSince)
        .map((asset) => ({
          id: asset.id,
          code: asset.code,
          name: asset.name,
          assetType: asset.assetType,
          status: asset.status,
          missingReasonCode: asset.missingReasonCode,
          missingSince: asset.missingSince ? asset.missingSince.toISOString() : null,
        }));

      const dayPrefix = `EXPORT-${dateKeyOf(now)}-`;
      const existingCodes = (
        await app.prisma.exportRecord.findMany({
          where: { code: { startsWith: dayPrefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      const code = nextCodeFromExisting('EXPORT', existingCodes, now);
      const fileName = `${code}.json`;
      const exportsDir = path.join(env.STORAGE_DIR, 'exports');
      await mkdirSync(exportsDir, { recursive: true });
      const packagePath = path.join(exportsDir, fileName);

      const manifest = {
        schemaVersion: 'experiment-export-v1',
        generatedAt: now.toISOString(),
        generatedBy: { id: actor.id, name: actor.displayName, role: actor.roleCode },
        applicationCode: appRow.code,
        applicationName: appRow.name,
        runNo: appRow.run?.runNo ?? null,
        purpose,
        counts: {
          steps: appRow.run?.steps.length ?? 0,
          events: appRow.run?.events.length ?? 0,
          interruptions: appRow.run?.interruptions.length ?? 0,
          dispatchTasks: appRow.run?.dispatchTasks.length ?? 0,
          assets: appRow.run?.assets.length ?? 0,
          queueEntries: queueEntries.length,
          reservations: reservations.length,
          auditLogs: auditLogs.length,
        },
        missingAssets,
        packageIntegrity: { note: 'JSON 包 SHA256 记录在 ExportRecord.checksum 与导出记录 manifest 中' },
      };

      const payload = {
        schemaVersion: 'experiment-export-v1',
        manifest,
        application: appRow,
        flowVersionSnapshot: flowVersionFull,
        queueEntries,
        reservations,
        auditLogs,
      };
      const content = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
      writeFileSync(packagePath, content);
      const finalChecksum = createHash('sha256').update(content).digest('hex');
      const finalBytes = content.byteLength;

      const packageUri = pathToFileURL(packagePath).href;
      const created = await withTransactionRetry(() =>
        app.prisma.$transaction(async (tx) => {
          const record = await tx.exportRecord.create({
            data: {
              code,
              exportType: 'APPLICATION',
              scope: {
                applicationId: appRow.id,
                applicationCode: appRow.code,
                runId: appRow.run?.id ?? null,
                runNo: appRow.run?.runNo ?? null,
              },
              status: 'READY',
              format: 'JSON',
              fileCount: 1,
              packageUri,
              manifestUri: null,
              checksum: finalChecksum,
              purpose,
              authorizedBy: actor.displayName,
              requestedByName: actor.displayName,
              requestedById: actor.id,
              downloadExpiresAt: new Date(now.getTime() + EXPORT_TTL_DAYS * 24 * 60 * 60 * 1000),
              manifest: { ...manifest, bytes: finalBytes },
              completedAt: now,
            },
          });
          await tx.auditLog.create({
            data: buildAuditData(actor, {
              action: 'export.create',
              entityType: 'ExportRecord',
              entityId: record.id,
              summary: `导出实验档案 ${appRow.code}「${appRow.name}」：${purpose}`,
              details: {
                exportId: record.id,
                exportCode: record.code,
                applicationId: appRow.id,
                applicationCode: appRow.code,
                runId: appRow.run?.id ?? null,
                format: 'JSON',
                fileCount: 1,
                bytes: finalBytes,
                checksum: finalChecksum,
                missingAssets: missingAssets.length,
              },
            }),
          });
          return record;
        }),
      );
      reply.code(201);
      return { data: toExportDTO(created) };
    },
  );

  app.get(
    API_ROUTES.exports,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['导出'],
        summary: '导出记录列表（按当前账号数据范围）',
        description: '返回当前账号可读的 APPLICATION 导出记录，可按 applicationId 筛选；不返回其他项目/实验区数据。',
        querystring: listExportsQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const rows = await app.prisma.exportRecord.findMany({
        where: { exportType: 'APPLICATION' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 500,
      });
      const scopes = rows.map((row) => parseScope(row.scope));
      const appIds = [...new Set(scopes.map((s) => s.applicationId).filter((id): id is string => Boolean(id)))];
      const apps = appIds.length
        ? await app.prisma.experimentApplication.findMany({
            where: { id: { in: appIds } },
            select: { id: true, code: true, applicantId: true, projectId: true, labAreaId: true },
          })
        : [];
      const readable = new Map(apps.filter((a) => canReadApplication(actor, a)).map((a) => [a.id, a]));
      const filtered = rows.filter((row, index) => {
        const appId = scopes[index]!.applicationId;
        if (!appId || !readable.has(appId)) return false;
        if (query.applicationId && appId !== query.applicationId) return false;
        return true;
      });
      return ok(filtered.slice(0, query.limit).map((row) => toExportDTO(row)));
    },
  );

  app.get(
    API_ROUTES.exports + '/:id/download',
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['导出'],
        summary: '下载实验档案导出包',
        description: '仅允许下载当前账号数据范围内、READY 的本地 JSON 导出包；校验包 SHA256 与路径范围。',
        params: idParamSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const record = await app.prisma.exportRecord.findUnique({ where: { id: request.params.id } });
      if (!record || record.exportType !== 'APPLICATION') throw notFound('导出记录不存在');
      const scope = parseScope(record.scope);
      if (!scope.applicationId) throw notFound('导出记录无关联申请');
      const appRow = await app.prisma.experimentApplication.findUnique({
        where: { id: scope.applicationId },
        select: { id: true, code: true, applicantId: true, projectId: true, labAreaId: true },
      });
      if (!appRow) throw notFound('导出记录关联的申请不存在');
      if (!canReadApplication(actor, appRow)) throw forbidden(FORBIDDEN_APPLICATION_MESSAGE);
      if (record.status !== 'READY') throw conflict(`导出记录状态为 ${record.status}，暂不可下载`);
      const filePath = localFileFromUri(record.packageUri);
      if (!filePath || !existsSync(filePath)) throw notFound('导出包文件不存在（可能已过期清理）');
      const content = readFileSync(filePath);
      const checksum = createHash('sha256').update(content).digest('hex');
      if (record.checksum && record.checksum !== checksum) {
        throw validationError('导出包校验失败，请重新导出或联系管理员核对文件');
      }
      const stat = statSync(filePath);
      if (!stat.isFile()) throw notFound('导出包文件不存在');
      reply
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filePath))}`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store');
      return reply.send(content);
    },
  );
};
