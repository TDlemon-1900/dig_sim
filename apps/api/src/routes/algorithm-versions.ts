/**
 * 算法版本：列表 / 提交（即送审）/ 审核（通过/驳回）。
 *
 * CR-01：审核在事务内对 algorithm_version 行加锁（SELECT ... FOR UPDATE）+ 条件校验
 *        （PENDING_REVIEW、提交人≠批准人、审核权限），并发 APPROVE∥REJECT 恰一个成功、其余 409；
 * CR-06：新权限矩阵下仅 RESEARCHER 可提交、仅 OPERATOR 可审批（ADMIN 不参与业务审批）。
 * 审批模型：R2 提交、R3 批准；提交人 ≠ 批准人；驳回置 RETIRED 并保留审核意见。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  ALGORITHM_STATUS_META,
  API_ROUTES,
  algorithmListQuerySchema,
  createAlgorithmVersionSchema,
  idParamSchema,
  reviewAlgorithmVersionSchema,
  type AlgorithmStatus,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import { algorithmInclude, toAlgorithmVersionDTO } from '../lib/dto';
import {
  conflict,
  forbidden,
  isUniqueConstraintError,
  notFound,
} from '../lib/errors';
import { nextDailyCode } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';
import { withTransactionRetry } from '../lib/tx';

const statusLabel = (status: string): string =>
  ALGORITHM_STATUS_META[status as AlgorithmStatus]?.label ?? status;

export const algorithmVersionRoutes: FastifyPluginAsyncZod = async (app) => {
  /* --------------------------------- 列表 --------------------------------- */
  app.get(
    API_ROUTES.algorithmVersions,
    {
      preHandler: [app.authenticate, app.requirePermission('algorithm:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['算法'],
        summary: '算法版本列表（分页）',
        description:
          '分页返回算法版本（含提交人/批准人），默认按 createdAt 倒序（createdAt desc, id desc 稳定排序）。支持 status 与 search（匹配 name/version/code）筛选。',
        querystring: algorithmListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where: Prisma.AlgorithmVersionWhereInput = {};
      if (query.status) where.status = query.status;
      if (query.search) {
        where.OR = [
          { name: { contains: query.search, mode: 'insensitive' } },
          { version: { contains: query.search, mode: 'insensitive' } },
          { code: { contains: query.search, mode: 'insensitive' } },
        ];
      }
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.algorithmVersion.findMany({
          where,
          include: algorithmInclude,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
        }),
        app.prisma.algorithmVersion.count({ where }),
      ]);
      return paginated(rows.map(toAlgorithmVersionDTO), total, query);
    },
  );

  /* --------------------------------- 提交 --------------------------------- */
  app.post(
    API_ROUTES.algorithmVersions,
    {
      preHandler: [app.authenticate, app.requirePermission('algorithm:create')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['算法'],
        summary: '提交算法版本（即送审）',
        description:
          '创建算法版本并直接进入 PENDING_REVIEW（提交即送审），submittedBy=当前用户，submittedAt=当前时间；写入审计 algorithm.submit。同一 (name, version) 唯一，冲突返回 409。（新权限矩阵：仅 RESEARCHER 可提交。）',
        body: createAlgorithmVersionSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;

      const project = await app.prisma.project.findFirst({ orderBy: { createdAt: 'asc' } });
      if (!project) throw conflict('尚未初始化项目，无法提交算法版本');

      const duplicate = await app.prisma.algorithmVersion.findFirst({
        where: { name: body.name, version: body.version },
        select: { id: true },
      });
      if (duplicate) {
        throw conflict(`算法版本「${body.name} v${body.version}」已存在，同一名称与版本号不可重复提交`, {
          name: body.name,
          version: body.version,
        });
      }

      try {
        const created = await withTransactionRetry(
          () =>
            app.prisma.$transaction(async (tx) => {
              const now = new Date();
              const code = await nextDailyCode(tx, 'ALG', now);
              const row = await tx.algorithmVersion.create({
                data: {
                  code,
                  name: body.name,
                  version: body.version,
                  framework: body.framework?.trim() || null,
                  status: 'PENDING_REVIEW',
                  description: body.description?.trim() || null,
                  evaluationBasis: body.evaluationBasis?.trim() || null,
                  approvalScope: body.approvalScope?.trim() || null,
                  projectId: project.id,
                  submittedById: actor.id,
                  submittedAt: now,
                },
                include: algorithmInclude,
              });
              await tx.auditLog.create({
                data: buildAuditData(actor, {
                  action: 'algorithm.submit',
                  entityType: 'AlgorithmVersion',
                  entityId: row.id,
                  summary: `提交算法版本「${row.name} v${row.version}」审核${row.evaluationBasis ? `（评测依据：${row.evaluationBasis.slice(0, 80)}${row.evaluationBasis.length > 80 ? '…' : ''}）` : ''}`,
                  details: {
                    code: row.code,
                    name: row.name,
                    version: row.version,
                    framework: row.framework,
                    status: row.status,
                  },
                }),
              });
              return row;
            }),
          { attempts: 3, baseDelayMs: 40 },
        );
        request.log.info({ algorithmVersionId: created.id }, '提交算法版本成功');
        return reply.code(201).send(ok(toAlgorithmVersionDTO(created)));
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw conflict(`算法版本「${body.name} v${body.version}」已存在，同一名称与版本号不可重复提交`, {
            name: body.name,
            version: body.version,
          });
        }
        throw error;
      }
    },
  );

  /* --------------------------------- 审核 --------------------------------- */
  app.post(
    API_ROUTES.algorithmVersions + '/:id/review',
    {
      preHandler: [app.authenticate, app.requirePermission('algorithm:approve')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['算法'],
        summary: '审核算法版本（通过/驳回）',
        description:
          '仅 PENDING_REVIEW 可审核；提交人 ≠ 批准人（提交人自审返回 403 FORBIDDEN）；非待审核返回 409。事务内对算法版本行加锁（FOR UPDATE），并发 APPROVE∥REJECT 恰一个成功、其余 409。APPROVE → APPROVED，记录 approvedBy/approvedAt/approvalScope（未传 approvalScope 时保留原值），审计 algorithm.approve；REJECT → RETIRED，审核意见追加到 description 并写入审计摘要，审计 algorithm.reject。（新权限矩阵：仅 OPERATOR 可审批。）',
        params: idParamSchema,
        body: reviewAlgorithmVersionSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const body = request.body;
      const algorithmId = request.params.id;

      const updated = await withTransactionRetry(
        () =>
          app.prisma.$transaction(
            async (tx) => {
              // 行锁：并发 APPROVE/REJECT 串行化，先到先得，后者见状态已变 → 409
              await tx.$queryRaw`SELECT id FROM "algorithm_version" WHERE id = ${algorithmId} FOR UPDATE`;
              const row = await tx.algorithmVersion.findUnique({
                where: { id: algorithmId },
                include: algorithmInclude,
              });
              if (!row) throw notFound('算法版本不存在');

              if (row.status !== 'PENDING_REVIEW') {
                throw conflict(
                  `当前状态「${statusLabel(row.status)}」不可审核；仅待审核（PENDING_REVIEW）版本可审核`,
                  { currentStatus: row.status, requiredStatus: 'PENDING_REVIEW' },
                );
              }
              if (row.submittedById && row.submittedById === actor.id) {
                throw forbidden('提交人不能审核自己提交的算法版本（提交人 ≠ 批准人，R2 不得自批）');
              }

              const now = new Date();
              const comment = body.comment?.trim() || '';
              if (body.decision === 'APPROVE') {
                const scope = body.approvalScope?.trim() || row.approvalScope || null;
                const next = await tx.algorithmVersion.update({
                  where: { id: row.id },
                  data: {
                    status: 'APPROVED',
                    approvedById: actor.id,
                    approvedAt: now,
                    approvalScope: scope,
                    reviewComment: comment || row.reviewComment,
                  },
                  include: algorithmInclude,
                });
                await tx.auditLog.create({
                  data: buildAuditData(actor, {
                    action: 'algorithm.approve',
                    entityType: 'AlgorithmVersion',
                    entityId: row.id,
                    summary: `批准算法版本「${row.name} v${row.version}」：适用范围${scope ? `「${scope}」` : '不限定（空）'}${comment ? `；审核意见：${comment}` : ''}`,
                    details: {
                      decision: 'APPROVE',
                      approvalScope: scope,
                      comment: comment || null,
                      previousStatus: row.status,
                    },
                  }),
                });
                return next;
              }

              const nextDescription = comment
                ? [row.description, `【审核驳回】${comment}`].filter(Boolean).join('\n')
                : row.description;
              const next = await tx.algorithmVersion.update({
                where: { id: row.id },
                data: {
                  status: 'RETIRED',
                  approvedById: null,
                  approvedAt: null,
                  reviewComment: comment || row.reviewComment,
                  description: nextDescription,
                },
                include: algorithmInclude,
              });
              await tx.auditLog.create({
                data: buildAuditData(actor, {
                  action: 'algorithm.reject',
                  entityType: 'AlgorithmVersion',
                  entityId: row.id,
                  summary: `驳回算法版本「${row.name} v${row.version}」${comment ? `：${comment}` : ''}；状态置为已停用（RETIRED），不再用于新申请`,
                  details: {
                    decision: 'REJECT',
                    comment: comment || null,
                    previousStatus: row.status,
                  },
                }),
              });
              return next;
            },
            { maxWait: 10_000, timeout: 15_000 },
          ),
        { attempts: 3, baseDelayMs: 50 },
      );

      request.log.info(
        { algorithmVersionId: updated.id, decision: body.decision, actorId: actor.id },
        '审核算法版本完成',
      );
      return ok(toAlgorithmVersionDTO(updated));
    },
  );
};
