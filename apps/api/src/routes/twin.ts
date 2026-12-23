/**
 * 数字孪生地图：GET /twin/map?labAreaId= → TwinMapDTO。
 * 读取当前 MapLayoutVersion（layout.positions 覆盖实体坐标，缺省回退实体 x/y）；
 * 资源 currentApplicationCode 取该资源上处于 RUNNING/INTERRUPTED 的申请（无则 null）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  twinMapQuerySchema,
  type DeviceAvailability,
  type DeviceConnectivity,
  type DeviceType,
  type ResourceStatus,
  type TwinDeviceDTO,
  type TwinLayoutDTO,
  type TwinMapDTO,
  type TwinRegionDTO,
  type TwinStationDTO,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { canReadLabArea } from '../lib/access';
import { requireActor } from '../lib/auth';
import { forbidden, notFound } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';

interface LayoutPoint {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

interface LayoutShape {
  width?: number;
  height?: number;
  positions?: {
    devices?: Record<string, LayoutPoint>;
    stations?: Record<string, LayoutPoint>;
    sharedRegions?: Record<string, LayoutPoint>;
  };
}

function parseLayout(raw: Prisma.JsonValue | null | undefined): LayoutShape {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  return raw as unknown as LayoutShape;
}

function pointFor(
  collection: Record<string, LayoutPoint> | undefined,
  code: string,
): LayoutPoint | undefined {
  const point = collection?.[code];
  if (!point || typeof point !== 'object') return undefined;
  return point;
}

const num = (value: number | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export const twinRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.twinMap,
    {
      preHandler: [app.authenticate, app.requirePermission('device:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['数字孪生'],
        summary: '数字孪生地图数据',
        description:
          '默认取第一个实验区（可按 labAreaId 指定）。返回当前生效的 MapLayoutVersion（version/width/height/updatedAt）、设备（中心点 x/y、能力编码、连接/可用状态、当前申请）、工位与共享区域（左上角 x/y + width/height、占用状态、当前申请）、serverTime。layout.positions 覆盖实体坐标，缺省回退实体 positionX/positionY 与 x/y/width/height。',
        querystring: twinMapQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const area = query.labAreaId
        ? await app.prisma.labArea.findUnique({ where: { id: query.labAreaId } })
        : await app.prisma.labArea.findFirst({ orderBy: { createdAt: 'asc' } });
      if (!area) {
        throw notFound(query.labAreaId ? '实验区不存在' : '尚未配置实验区');
      }
      if (!canReadLabArea(actor, area)) {
        throw forbidden('当前账号无权查看该实验区的数字孪生地图');
      }

      let layoutRow = area.currentLayoutVersionId
        ? await app.prisma.mapLayoutVersion.findUnique({
            where: { id: area.currentLayoutVersionId },
          })
        : null;
      if (!layoutRow) {
        layoutRow = await app.prisma.mapLayoutVersion.findFirst({
          where: { labAreaId: area.id, status: 'PUBLISHED' },
          orderBy: { effectiveFrom: 'desc' },
        });
      }

      const [devices, stations, regions, activeApps] = await Promise.all([
        app.prisma.device.findMany({
          where: { labAreaId: area.id },
          include: { capabilities: { orderBy: { code: 'asc' } } },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.station.findMany({
          where: { labAreaId: area.id },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.sharedRegion.findMany({
          where: { labAreaId: area.id },
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        }),
        app.prisma.experimentApplication.findMany({
          where: { labAreaId: area.id, status: { in: ['RUNNING', 'INTERRUPTED'] } },
          select: { id: true, code: true },
        }),
      ]);

      const layout = parseLayout(layoutRow?.layout);
      const positions = layout.positions;
      const layoutDto: TwinLayoutDTO = {
        version: layoutRow?.version ?? 'v1.0',
        width: num(layout.width, 1000),
        height: num(layout.height, 620),
        updatedAt: (layoutRow?.updatedAt ?? area.updatedAt).toISOString(),
      };

      const activeById = new Map(activeApps.map((application) => [application.id, application]));
      const fallbackApp = activeApps.length === 1 ? activeApps[0] : null;
      const resolveCurrent = (
        currentApplicationId: string | null,
        occupied: boolean,
      ): { id: string; code: string } | null => {
        if (currentApplicationId) {
          const hit = activeById.get(currentApplicationId);
          if (hit) return hit;
        }
        return occupied && fallbackApp ? fallbackApp : null;
      };

      const twinDevices: TwinDeviceDTO[] = devices.map((device) => {
        const point = pointFor(positions?.devices, device.code);
        const current = resolveCurrent(device.currentApplicationId, device.status === 'OCCUPIED');
        return {
          id: device.id,
          code: device.code,
          name: device.name,
          type: device.type as DeviceType,
          status: device.status as DeviceAvailability,
          connectivity: device.connectivity as DeviceConnectivity,
          x: num(point?.x, device.positionX ?? 0),
          y: num(point?.y, device.positionY ?? 0),
          capabilities: device.capabilities.map((capability) => capability.code),
          currentApplicationCode: current?.code ?? null,
          currentApplicationId: current?.id ?? null,
        };
      });

      const twinStations: TwinStationDTO[] = stations.map((station) => {
        const point = pointFor(positions?.stations, station.code);
        const occupied = station.status === 'OCCUPIED' || station.status === 'HELD';
        const current = resolveCurrent(station.currentApplicationId, occupied);
        return {
          id: station.id,
          code: station.code,
          name: station.name,
          status: station.status as ResourceStatus,
          x: num(point?.x, station.x),
          y: num(point?.y, station.y),
          width: num(point?.width, station.width),
          height: num(point?.height, station.height),
          currentApplicationCode: current?.code ?? null,
        };
      });

      const twinRegions: TwinRegionDTO[] = regions.map((region) => {
        const point = pointFor(positions?.sharedRegions, region.code);
        const occupied = region.status === 'OCCUPIED' || region.status === 'HELD';
        const current = resolveCurrent(region.currentApplicationId, occupied);
        return {
          id: region.id,
          code: region.code,
          name: region.name,
          status: region.status as ResourceStatus,
          x: num(point?.x, region.x),
          y: num(point?.y, region.y),
          width: num(point?.width, region.width),
          height: num(point?.height, region.height),
          currentApplicationCode: current?.code ?? null,
        };
      });

      const data: TwinMapDTO = {
        labArea: { id: area.id, code: area.code, name: area.name },
        layout: layoutDto,
        devices: twinDevices,
        stations: twinStations,
        sharedRegions: twinRegions,
        serverTime: new Date().toISOString(),
      };
      return { data };
    },
  );
};
