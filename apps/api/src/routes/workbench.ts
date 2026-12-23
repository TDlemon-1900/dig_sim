/**
 * B-02 角色工作台：按当前用户 data_scope 与权限，返回非终态实验的分阶段待办。
 * 状态语义（B-01）：PENDING=待排期，SCHEDULED=已排期待开工，RUNNING=执行中，
 * INTERRUPTED=中断待核对，CANCELLING=取消处理中。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  EXPERIMENT_STAGE_GUIDE,
  EXPERIMENT_STATUS_META,
  allowedExperimentActions,
  workbenchQuerySchema,
  type ExperimentPriority,
  type ExperimentStatus,
  type WorkbenchDTO,
  type WorkbenchItemDTO,
  type WorkbenchSectionDTO,
  type WorkbenchSectionKey,
} from '@lab/shared';
import { applicationScopeWhere } from '../lib/access';
import { requireActor } from '../lib/auth';
import { AUTH_SECURITY } from '../lib/openapi';

const SECTION_KEYS: readonly WorkbenchSectionKey[] = [
  'PENDING',
  'SCHEDULED',
  'RUNNING',
  'INTERRUPTED',
  'CANCELLING',
];

export const workbenchRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.workbench,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '角色工作台：我的待办（按状态分组）',
        description:
          '按当前用户 data_scope 返回非终态实验申请，并按阶段分组：PENDING 待排期、SCHEDULED 已排期待开工、RUNNING 执行中、INTERRUPTED 中断待核对、CANCELLING 取消处理中。每项包含当前步骤、等待原因、阶段责任人/下一步与当前账号的 allowedActions；可用 labAreaId、limit 过滤。',
        querystring: workbenchQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const where = {
        AND: [
          applicationScopeWhere(actor),
          { status: { in: [...SECTION_KEYS] } },
          ...(query.labAreaId ? [{ labAreaId: query.labAreaId }] : []),
        ],
      };
      const rows = await app.prisma.experimentApplication.findMany({
        where,
        include: {
          labArea: { select: { id: true, code: true, name: true } },
          applicant: { select: { username: true, displayName: true } },
          run: {
            select: {
              steps: {
                select: { order: true, code: true, name: true, status: true },
                orderBy: { order: 'asc' },
              },
            },
          },
        },
        orderBy: [{ plannedStartAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });

      const groups = new Map<WorkbenchSectionKey, WorkbenchItemDTO[]>();
      for (const key of SECTION_KEYS) groups.set(key, []);
      for (const row of rows) {
        const status = row.status as ExperimentStatus;
        const key = SECTION_KEYS.find((candidate) => candidate === status);
        if (!key) continue;
        const guide = EXPERIMENT_STAGE_GUIDE[status];
        const steps = row.run?.steps ?? [];
        const current =
          steps.find((step) => step.status === 'RUNNING') ??
          steps.find((step) => step.status === 'PENDING') ??
          null;
        groups.get(key)?.push({
          id: row.id,
          code: row.code,
          name: row.name,
          status,
          priority: row.priority as ExperimentPriority,
          labArea: row.labArea,
          applicantName: row.applicant?.displayName ?? row.applicant?.username ?? '—',
          plannedStartAt: row.plannedStartAt?.toISOString() ?? null,
          waitReasonCode: row.waitReasonCode,
          waitReasonDetail: row.waitReasonDetail,
          currentStepCode: current?.code ?? null,
          currentStepName: current?.name ?? null,
          stepsDone: steps.filter((step) => step.status === 'DONE').length,
          stepsTotal: steps.length,
          updatedAt: row.updatedAt.toISOString(),
          owner: guide.owner,
          nextStep: guide.nextStep,
          allowedActions: allowedExperimentActions(status, actor.permissions),
        });
      }

      const sections: WorkbenchSectionDTO[] = SECTION_KEYS.map((key) => {
        const guide = EXPERIMENT_STAGE_GUIDE[key];
        const items = groups.get(key) ?? [];
        return {
          key,
          title: EXPERIMENT_STATUS_META[key].label,
          owner: guide.owner,
          nextStep: guide.nextStep,
          count: items.length,
          items: items.slice(0, query.limit),
        };
      });
      const data: WorkbenchDTO = {
        generatedAt: new Date().toISOString(),
        role: { code: actor.roleCode, name: actor.roleName },
        totalOpen: rows.length,
        sections,
      };
      return { data };
    },
  );
};
