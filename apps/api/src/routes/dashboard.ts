/**
 * 仪表盘汇总：GET /dashboard/summary → DashboardSummaryDTO。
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
import {
  alertInclude,
  applicationRefsInclude,
  toAlertDTO,
  toExperimentApplicationDTO,
  toVirtualBatchDTO,
  virtualBatchInclude,
} from '../lib/dto';
import { AUTH_SECURITY } from '../lib/openapi';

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
        summary: '仪表盘汇总',
        description:
          '返回 8 项统计（stats）、9 种申请状态计数（applicationsByStatus，缺省为 0）、4 种设备可用状态计数（devicesByStatus）、最近 5 条实验申请、最新 5 条待处理/处理中告警、最多 3 条活跃虚拟批次（QUEUED/RUNNING/PARTIAL_FAILED）。',
      },
    },
    async () => {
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
        recentApplications,
        openAlerts,
        runningBatches,
      ] = await Promise.all([
        app.prisma.experimentApplication.count(),
        app.prisma.experimentApplication.count({
          where: { status: { in: ACTIVE_APPLICATION_STATUSES } },
        }),
        app.prisma.device.count(),
        app.prisma.device.count({ where: { connectivity: 'ONLINE' } }),
        app.prisma.device.count({ where: { status: 'MAINTENANCE' } }),
        app.prisma.alertRecord.count({ where: { status: { in: ACTIVE_ALERT_STATUSES } } }),
        app.prisma.virtualBatch.count({ where: { status: { in: ACTIVE_BATCH_STATUSES } } }),
        app.prisma.experimentTemplate.count({ where: { status: 'ACTIVE' } }),
        app.prisma.experimentApplication.groupBy({
          by: ['status'],
          _count: { _all: true },
        }),
        app.prisma.device.groupBy({
          by: ['status'],
          _count: { _all: true },
        }),
        app.prisma.experimentApplication.findMany({
          include: applicationRefsInclude,
          orderBy: { createdAt: 'desc' },
          take: 5,
        }),
        app.prisma.alertRecord.findMany({
          where: { status: { in: ACTIVE_ALERT_STATUSES } },
          include: alertInclude,
          orderBy: { createdAt: 'desc' },
          take: 5,
        }),
        app.prisma.virtualBatch.findMany({
          where: { status: { in: ACTIVE_BATCH_STATUSES } },
          include: virtualBatchInclude,
          orderBy: { createdAt: 'desc' },
          take: 3,
        }),
      ]);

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
