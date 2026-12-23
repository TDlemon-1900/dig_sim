/**
 * B-03 调度中心 2.0：资源预约日历读模型。
 * 与数字孪生仿真使用同一组事实来源：ExperimentApplication.plannedStartAt、
 * ResourceReservation 时间窗（RESERVED/ACTIVE/HELD）、MaintenanceRecord（PLANNED/IN_PROGRESS）。
 * 只读，不写回业务状态；返回窗口、资源预约、维护标记与冲突。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  schedulingBoardQuerySchema,
  type SchedulingBoardConflictDTO,
  type SchedulingBoardDTO,
  type SchedulingBoardMaintenanceDTO,
  type SchedulingBoardReservationDTO,
  type SchedulingBoardResourceDTO,
  type SchedulingBoardResourceType,
} from '@lab/shared';
import { requireActor } from '../lib/auth';
import { isAreaInScope } from '../lib/data-scope';
import { forbidden, notFound } from '../lib/errors';
import { dateKeyOf } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';

const ACTIVE_RESERVATION_STATUSES = ['RESERVED', 'ACTIVE', 'HELD'];
const MINUTE = 60_000;
const PAD = 15 * MINUTE;

interface AreaRow {
  id: string;
  code: string;
  name: string;
  projectId: string;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export const schedulingBoardRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.schedulingBoard,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['调度'],
        summary: '调度中心资源预约日历（B-03）',
        description:
          '返回可见实验区在当前排期窗口内的设备/工位/共享区预约（RESERVED/ACTIVE/HELD）、PLANNED/IN_PROGRESS 维护记录以及维护-预约时间冲突。与 /twin/simulation 使用同一组申请排期、预约与维护事实来源；只读。',
        querystring: schedulingBoardQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const allAreas: AreaRow[] = await app.prisma.labArea.findMany({
        where: { deletedAt: null },
        select: { id: true, code: true, name: true, projectId: true },
        orderBy: [{ code: 'asc' }],
      });
      let visibleAreas: AreaRow[];
      if (request.query.labAreaId) {
        const area = allAreas.find((row) => row.id === request.query.labAreaId);
        if (!area) throw notFound('实验区不存在');
        if (!isAreaInScope(actor, area.id)) throw forbidden('当前账号无权查看该实验区的调度日历');
        visibleAreas = [area];
      } else {
        visibleAreas = allAreas.filter((area) => isAreaInScope(actor, area.id));
      }
      const now = new Date();
      if (visibleAreas.length === 0) {
        const data: SchedulingBoardDTO = {
          generatedAt: now.toISOString(),
          window: {
            startAt: new Date(now.getTime() - 30 * MINUTE).toISOString(),
            endAt: new Date(now.getTime() + 4 * 60 * MINUTE).toISOString(),
            dayKey: dateKeyOf(now),
          },
          resources: [],
          maintenance: [],
          conflicts: [],
        };
        return { data };
      }
      const areaIds = visibleAreas.map((area) => area.id);
      const areaById = new Map(visibleAreas.map((area) => [area.id, area]));

      const [devices, stations, regions, apps, maintenanceRows] = await Promise.all([
        app.prisma.device.findMany({
          where: { labAreaId: { in: areaIds }, deletedAt: null },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.station.findMany({
          where: { labAreaId: { in: areaIds }, deletedAt: null },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.sharedRegion.findMany({
          where: { labAreaId: { in: areaIds }, deletedAt: null },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.experimentApplication.findMany({
          where: { labAreaId: { in: areaIds } },
          select: { id: true, code: true, name: true, status: true, plannedStartAt: true },
        }),
        app.prisma.maintenanceRecord.findMany({
          where: { status: { in: ['PLANNED', 'IN_PROGRESS'] } },
          orderBy: [{ plannedStartAt: 'asc' }, { id: 'asc' }],
        }),
      ]);

      const resourceMeta = new Map<
        string,
        { id: string; code: string; name: string; type: SchedulingBoardResourceType; labAreaId: string; capacity: number | null; status: string }
      >();
      for (const row of devices) {
        resourceMeta.set(`DEVICE:${row.id}`, { id: row.id, code: row.code, name: row.name, type: 'DEVICE', labAreaId: row.labAreaId, capacity: null, status: row.status });
      }
      for (const row of stations) {
        resourceMeta.set(`STATION:${row.id}`, { id: row.id, code: row.code, name: row.name, type: 'STATION', labAreaId: row.labAreaId, capacity: null, status: row.status });
      }
      for (const row of regions) {
        resourceMeta.set(`SHARED_REGION:${row.id}`, { id: row.id, code: row.code, name: row.name, type: 'SHARED_REGION', labAreaId: row.labAreaId, capacity: row.capacity, status: row.status });
      }
      const resourceIds = [...resourceMeta.values()].map((row) => row.id);
      const reservations = resourceIds.length
        ? await app.prisma.resourceReservation.findMany({
            where: { resourceId: { in: resourceIds }, status: { in: ACTIVE_RESERVATION_STATUSES } },
            orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
          })
        : [];

      /* 与数字孪生仿真一致的“最新排期日”窗口：以申请 plannedStartAt 本地日 + 该日预约为准。 */
      const schedulableApps = apps.filter(
        (row) => row.plannedStartAt !== null && row.status !== 'DRAFT' && row.status !== 'CANCELLED',
      );
      let windowStartMs: number;
      let windowEndMs: number;
      let dayKey: string;
      if (schedulableApps.length > 0) {
        const latestMs = Math.max(...schedulableApps.map((row) => row.plannedStartAt!.getTime()));
        dayKey = dateKeyOf(new Date(latestMs));
        const dayApps = schedulableApps.filter((row) => dateKeyOf(row.plannedStartAt!) === dayKey);
        const dayAppIds = new Set(dayApps.map((row) => row.id));
        const dayReservations = reservations.filter((row) => row.applicationId && dayAppIds.has(row.applicationId));
        const times = [
          ...dayApps.map((row) => row.plannedStartAt!.getTime()),
          ...dayApps.map((row) => row.plannedStartAt!.getTime() + 45 * MINUTE),
          ...dayReservations.map((row) => row.reservedFrom.getTime()),
          ...dayReservations.map((row) => row.reservedTo.getTime()),
        ];
        windowStartMs = Math.min(...times) - PAD;
        windowEndMs = Math.max(...times) + PAD;
      } else if (reservations.length > 0) {
        windowStartMs = Math.min(...reservations.map((row) => row.reservedFrom.getTime())) - PAD;
        windowEndMs = Math.max(...reservations.map((row) => row.reservedTo.getTime())) + PAD;
        dayKey = dateKeyOf(new Date(windowEndMs));
      } else {
        windowStartMs = now.getTime() - 30 * MINUTE;
        windowEndMs = now.getTime() + 4 * 60 * MINUTE;
        dayKey = dateKeyOf(now);
      }
      if (windowEndMs <= windowStartMs) windowEndMs = windowStartMs + 60 * MINUTE;

      const appById = new Map(apps.map((row) => [row.id, row]));
      const inWindowReservations = reservations.filter(
        (row) => row.reservedTo.getTime() >= windowStartMs && row.reservedFrom.getTime() <= windowEndMs,
      );

      const byResource = new Map<string, SchedulingBoardReservationDTO[]>();
      for (const row of inWindowReservations) {
        const resource = resourceMeta.get(`${row.resourceType}:${row.resourceId}`);
        if (!resource) continue;
        const app = row.applicationId ? appById.get(row.applicationId) : undefined;
        const list = byResource.get(`${resource.type}:${resource.id}`) ?? [];
        list.push({
          id: row.id,
          code: row.code,
          applicationId: row.applicationId,
          applicationCode: app?.code ?? null,
          applicationName: app?.name ?? null,
          reservedFrom: row.reservedFrom.toISOString(),
          reservedTo: row.reservedTo.toISOString(),
          status: row.status,
          capacitySlot: row.capacitySlot,
        });
        byResource.set(`${resource.type}:${resource.id}`, list);
      }

      const resources: SchedulingBoardResourceDTO[] = [...resourceMeta.values()]
        .map((row) => {
          const area = areaById.get(row.labAreaId);
          return {
            id: row.id,
            code: row.code,
            name: row.name,
            type: row.type,
            status: row.status,
            labArea: area
              ? { id: area.id, code: area.code, name: area.name }
              : { id: row.labAreaId, code: '', name: '' },
            capacity: row.capacity,
            reservations: byResource.get(`${row.type}:${row.id}`) ?? [],
          };
        })
        .sort((a, b) => {
          const order: Record<SchedulingBoardResourceType, number> = { DEVICE: 0, STATION: 1, SHARED_REGION: 2 };
          return order[a.type] - order[b.type] || a.code.localeCompare(b.code);
        });

      const relevantMaintenance = maintenanceRows.filter((row) => resourceMeta.has(`${row.resourceType}:${row.resourceId}`));
      const maintenance: SchedulingBoardMaintenanceDTO[] = relevantMaintenance.map((row) => ({
        id: row.id,
        code: row.code,
        resourceType: row.resourceType as SchedulingBoardResourceType,
        resourceId: row.resourceId,
        resourceName: row.resourceName ?? resourceMeta.get(`${row.resourceType}:${row.resourceId}`)?.name ?? null,
        status: row.status,
        plannedStartAt: row.plannedStartAt.toISOString(),
        actualStartAt: iso(row.actualStartAt),
        actualEndAt: iso(row.actualEndAt),
        reason: row.reason,
      }));

      const conflicts: SchedulingBoardConflictDTO[] = [];
      for (const upkeep of relevantMaintenance) {
        const startMs = (upkeep.actualStartAt ?? upkeep.plannedStartAt).getTime();
        const endMs = upkeep.actualEndAt ? upkeep.actualEndAt.getTime() : Number.POSITIVE_INFINITY;
        for (const reservation of inWindowReservations) {
          if (reservation.resourceType !== upkeep.resourceType || reservation.resourceId !== upkeep.resourceId) continue;
          const overlapFrom = Math.max(startMs, reservation.reservedFrom.getTime());
          const overlapTo = Math.min(endMs, reservation.reservedTo.getTime());
          if (overlapFrom >= overlapTo) continue;
          const app = reservation.applicationId ? appById.get(reservation.applicationId) : undefined;
          const resource = resourceMeta.get(`${upkeep.resourceType}:${upkeep.resourceId}`);
          conflicts.push({
            id: `${upkeep.id}:${reservation.id}`,
            resourceType: upkeep.resourceType as SchedulingBoardResourceType,
            resourceId: upkeep.resourceId,
            resourceName: upkeep.resourceName ?? resource?.name ?? upkeep.resourceId,
            reservationCode: reservation.code,
            applicationCode: app?.code ?? null,
            maintenanceCode: upkeep.code,
            message: `维护 ${upkeep.code}（${upkeep.status}）与预约 ${reservation.code}${app ? `（${app.code}）` : ''} 时间重叠`,
            overlapFrom: new Date(overlapFrom).toISOString(),
            overlapTo: Number.isFinite(overlapTo) ? new Date(overlapTo).toISOString() : null,
          });
        }
      }

      const data: SchedulingBoardDTO = {
        generatedAt: now.toISOString(),
        window: {
          startAt: new Date(windowStartMs).toISOString(),
          endAt: new Date(windowEndMs).toISOString(),
          dayKey,
        },
        resources,
        maintenance,
        conflicts,
      };
      return { data };
    },
  );
};
