/**
 * 下拉选项与流程模板：GET /lookups、GET /experiment-templates。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { API_ROUTES, type LookupsDTO } from '@lab/shared';
import {
  algorithmInclude,
  labAreaInclude,
  templateInclude,
  toAlgorithmVersionDTO,
  toLabAreaDTO,
  toSampleDTO,
  toScenarioDTO,
  toTemplateDTO,
} from '../lib/dto';
import { AUTH_SECURITY } from '../lib/openapi';

export const lookupsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.lookups,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['选项'],
        summary: '获取下拉选项',
        description:
          '一次性返回实验申请/筛选所需基础数据：实验区（labAreas）、模板（templates，含全部流程版本与 currentFlowVersionId）、算法版本（algorithms，全部状态，前端按 APPROVED 过滤）、样件（samples）、场景（scenarios）。',
      },
    },
    async () => {
      const [labAreas, templates, algorithms, samples, scenarios] = await Promise.all([
        app.prisma.labArea.findMany({
          include: labAreaInclude,
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.experimentTemplate.findMany({
          include: templateInclude,
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.algorithmVersion.findMany({
          include: algorithmInclude,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        app.prisma.sample.findMany({ orderBy: [{ code: 'asc' }, { id: 'asc' }] }),
        app.prisma.scenario.findMany({ orderBy: [{ code: 'asc' }, { id: 'asc' }] }),
      ]);

      const data: LookupsDTO = {
        labAreas: labAreas.map(toLabAreaDTO),
        templates: templates.map(toTemplateDTO),
        algorithms: algorithms.map(toAlgorithmVersionDTO),
        samples: samples.map(toSampleDTO),
        scenarios: scenarios.map(toScenarioDTO),
      };
      return { data };
    },
  );

  app.get(
    API_ROUTES.experimentTemplates,
    {
      preHandler: [app.authenticate, app.requirePermission('template:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['选项'],
        summary: '实验模板列表（含流程版本）',
        description:
          '返回全部实验模板及其流程版本（steps 为结构化步骤数组），currentFlowVersionId 指向当前已发布版本。非分页列表。',
      },
    },
    async () => {
      const templates = await app.prisma.experimentTemplate.findMany({
        include: templateInclude,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
      });
      return { data: templates.map(toTemplateDTO) };
    },
  );
};
