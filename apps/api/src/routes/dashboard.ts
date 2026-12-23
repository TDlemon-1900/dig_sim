/**
 * 仪表盘汇总：GET /dashboard/summary → DashboardSummaryDTO。
 *
 * CR-05：按当前用户权限与数据范围收敛（DTO 结构保持完整，不泄露无权限数据）：
 *  - EXPERIMENTER（R1）：applications 统计/按状态/recentApplications 仅本人；
 *  - 无 alerts:read → openAlerts=[] 且 stats.openAlerts=0；
 *  - 无 virtual:read → runningBatches=[] 且 stats.runningBatches=0；
 *  - 无 device:read → 设备统计全部 0（devicesTotal/devicesOnline/devicesInMaintenance/devicesByStatus）；
 *  - 无 template:read → stats.publishedTemplates=0。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  DEVICE_AVAILABILITY_STATUSES,
  EXPERIMENT_STATUSES,
  type DashboardStatsDTO,
  type DashboardSummaryDTO,
  type DeviceAvailability,
  type ExperimentStatus,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { requireActor } from '../lib/auth';
import {
  alertInclude,
  applicationRefsInclude,
  toAlertDTO,
  toExperimentApplicationDTO,
  toVirtualBatchDTO,
  virtualBatchInclude,
  type AlertRow,
  type VirtualBatchWithStats,
} from '../lib/dto';
import { AUTH_SECURITY } from '../lib/openapi';
import { alertScopeWhere, applicationScopeWhere, deviceScopeWhere } from '../lib/access';

const ACTIVE_APPLICATION_STATUSES = ['PENDING', 'SCHEDULED', 'RUNNING', 'INTERRUPTED', 'CANCELLING'];
const ACTIVE_ALERT_STATUSES = ['OPEN', 'IN_PROGRESS'];
const ACTIVE_BATCH_STATUSES = ['QUEUED', 'RUNNING', 'PARTIAL_FAILED'];

export const dashboardRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.dashboardSummary,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['仪表盘'],
        summary: '仪表盘汇总（按权限/数据范围收敛）',
        description:
          '返回 8 项统计（stats）、9 种申请状态计数（applicationsByStatus，缺省为 0）、4 种设备可用状态计数（devicesByStatus）、最近 5 条实验申请、最新 5 条待处理/处理中告警、最多 3 条活跃虚拟批次（QUEUED/RUNNING/PARTIAL_FAILED）。按当前用户权限收敛：EXPERIMENTER 的申请统计与最近申请仅本人；无 alerts:read/virtual:read/device:read/template:read 时对应统计为 0、列表为空（DTO 结构完整）。',
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const canReadAlerts = actor.permissions.includes('alerts:read');
      const canReadVirtual = actor.permissions.includes('virtual:read');
      const canReadDevices = actor.permissions.includes('device:read');
      const canReadTemplates = actor.permissions.includes('template:read');
      // Phase 2 统一 data_scope：R1 仅本人、R2/R3/R6/R7 项目内、R4 辖区、R8 无活动工单无数据
      const applicantScope: Prisma.ExperimentApplicationWhereInput = applicationScopeWhere(actor);
      const deviceScope = deviceScopeWhere(actor);
      const alertScope = alertScopeWhere(actor);
      const projectOnly =
        actor.dataScope.mode === 'PROJECT' || actor.dataScope.mode === 'LAB_AREA'
          ? { projectId: { in: actor.dataScope.projectIds } }
          : {};

      const [
        applicationsTotal,
        applicationsActive,
        devicesTotal,
        devicesOnline,
        devicesInMaintenance,
        openAlertsCount,
        runningBatchesCount,
        publishedTemplates,
        appStatusGroups,
        deviceStatusGroups,
      ] = await Promise.all([
        app.prisma.experimentApplication.count({ where: applicantScope }),
        app.prisma.experimentApplication.count({
          where: { ...applicantScope, status: { in: ACTIVE_APPLICATION_STATUSES } },
        }),
        canReadDevices ? app.prisma.device.count({ where: deviceScope }) : Promise.resolve(0),
        canReadDevices
          ? app.prisma.device.count({ where: { AND: [deviceScope, { connectivity: 'ONLINE' }] } })
          : Promise.resolve(0),
        canReadDevices
          ? app.prisma.device.count({ where: { AND: [deviceScope, { status: 'MAINTENANCE' }] } })
          : Promise.resolve(0),
        canReadAlerts
          ? app.prisma.alertRecord.count({
              where: { AND: [alertScope, { status: { in: ACTIVE_ALERT_STATUSES } }] },
            })
          : Promise.resolve(0),
        canReadVirtual
          ? app.prisma.virtualBatch.count({
              where: { AND: [projectOnly, { status: { in: ACTIVE_BATCH_STATUSES } }] },
            })
          : Promise.resolve(0),
        canReadTemplates
          ? app.prisma.experimentTemplate.count({ where: { AND: [projectOnly, { status: 'ACTIVE' }] } })
          : Promise.resolve(0),
        app.prisma.experimentApplication.groupBy({
          by: ['status'],
          where: applicantScope,
          _count: { _all: true },
        }),
        canReadDevices
          ? app.prisma.device.groupBy({ by: ['status'], where: deviceScope, _count: { _all: true } })
          : Promise.resolve([] as Array<{ status: string; _count: { _all: number } }>),
      ]);

      const recentApplications = await app.prisma.experimentApplication.findMany({
        where: applicantScope,
        include: applicationRefsInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 5,
      });
      const openAlerts: AlertRow[] = canReadAlerts
        ? await app.prisma.alertRecord.findMany({
            where: { AND: [alertScope, { status: { in: ACTIVE_ALERT_STATUSES } }] },
            include: alertInclude,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 5,
          })
        : [];
      const runningBatches: VirtualBatchWithStats[] = canReadVirtual
        ? await app.prisma.virtualBatch.findMany({
            where: { AND: [projectOnly, { status: { in: ACTIVE_BATCH_STATUSES } }] },
            include: virtualBatchInclude,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 3,
          })
        : [];

      const applicationsByStatus = Object.fromEntries(
        EXPERIMENT_STATUSES.map((status) => [status, 0]),
      ) as Record<ExperimentStatus, number>;
      for (const group of appStatusGroups) {
        if ((EXPERIMENT_STATUSES as readonly string[]).includes(group.status)) {
          applicationsByStatus[group.status as ExperimentStatus] = group._count._all;
        }
      }

      const devicesByStatus = Object.fromEntries(
        DEVICE_AVAILABILITY_STATUSES.map((status) => [status, 0]),
      ) as Record<DeviceAvailability, number>;
      for (const group of deviceStatusGroups) {
        if ((DEVICE_AVAILABILITY_STATUSES as readonly string[]).includes(group.status)) {
          devicesByStatus[group.status as DeviceAvailability] = group._count._all;
        }
      }

      const stats: DashboardStatsDTO = {
        applicationsTotal,
        applicationsActive,
        devicesTotal,
        devicesOnline,
        devicesInMaintenance,
        openAlerts: openAlertsCount,
        runningBatches: runningBatchesCount,
        publishedTemplates,
      };

      const data: DashboardSummaryDTO = {
        stats,
        applicationsByStatus,
        devicesByStatus,
        recentApplications: recentApplications.map(toExperimentApplicationDTO),
        openAlerts: openAlerts.map(toAlertDTO),
        runningBatches: runningBatches.map(toVirtualBatchDTO),
      };
      return { data };
    },
  );
};
