/**
 * 数字孪生地图：GET /twin/map?labAreaId= → TwinMapDTO。
 * 读取当前 MapLayoutVersion（layout.positions 覆盖实体坐标，缺省回退实体 x/y）；
 * 资源 currentApplicationCode 取该资源上处于 RUNNING/INTERRUPTED 的申请（无则 null）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  API_ROUTES,
  API_PREFIX,
  twinMapQuerySchema,
  twinSimulationQuerySchema,
  type DeviceAvailability,
  type DeviceConnectivity,
  type DeviceType,
  type ResourceStatus,
  type TwinDeviceDTO,
  type TwinLayoutDTO,
  type TwinMapDTO,
  type TwinRegionDTO,
  type TwinStationDTO,
  type TwinSimulationDTO,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { canReadLabArea } from '../lib/access';
import { requireActor } from '../lib/auth';
import { forbidden, notFound } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { buildTwinSimulation, type SimulationFlowStepInput, type SimulationSource } from '../services/twin-simulation';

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

function parseFlowSteps(raw: unknown): SimulationFlowStepInput[] {
  if (!Array.isArray(raw)) return [];
  const steps: SimulationFlowStepInput[] = [];
  raw.forEach((value, index) => {
    if (typeof value !== 'object' || value === null) return;
    const step = value as Record<string, unknown>;
    const code = typeof step.code === 'string' && step.code.length > 0 ? step.code : `STEP-${index + 1}`;
    steps.push({
      order: typeof step.order === 'number' ? step.order : index + 1,
      code,
      name: typeof step.name === 'string' && step.name.length > 0 ? step.name : code,
      ...(typeof step.requiredConfirmation === 'boolean'
        ? { requiredConfirmation: step.requiredConfirmation }
        : {}),
    });
  });
  return steps;
}

const twinSimulationStreamQuerySchema = twinSimulationQuerySchema.extend({
  speed: z.coerce.number().int().min(1).max(3600).default(300),
  loop: z.enum(['0', '1']).default('1'),
});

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

  app.get(
    API_ROUTES.twinSimulation,
    {
      preHandler: [app.authenticate, app.requirePermission('device:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['数字孪生'],
        summary: '数字孪生调度实时仿真快照（虚拟时钟）',
        description:
          '按平台最新排期日的申请/预约/流程定义，在虚拟时刻 at 推演状态、步骤进度、设备/工位/共享区占用、等待队列与事件时间线。只读，不读取现场遥测、不写回业务状态。at 缺省为仿真窗口起点；越界自动夹到窗口。',
        querystring: twinSimulationQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const area = query.labAreaId
        ? await app.prisma.labArea.findUnique({ where: { id: query.labAreaId } })
        : await app.prisma.labArea.findFirst({ orderBy: { createdAt: 'asc' } });
      if (!area) throw notFound(query.labAreaId ? '实验区不存在' : '尚未配置实验区');
      if (!canReadLabArea(actor, area)) throw forbidden('当前账号无权查看该实验区的数字孪生仿真');

      let layoutRow = area.currentLayoutVersionId
        ? await app.prisma.mapLayoutVersion.findUnique({ where: { id: area.currentLayoutVersionId } })
        : null;
      if (!layoutRow) {
        layoutRow = await app.prisma.mapLayoutVersion.findFirst({
          where: { labAreaId: area.id, status: 'PUBLISHED' },
          orderBy: { effectiveFrom: 'desc' },
        });
      }

      const [devices, stations, regions, apps] = await Promise.all([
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
          where: { labAreaId: area.id, plannedStartAt: { not: null } },
          select: {
            id: true,
            code: true,
            name: true,
            priority: true,
            status: true,
            plannedStartAt: true,
            waitReasonCode: true,
            waitReasonDetail: true,
            createdAt: true,
            flowVersion: { select: { steps: true } },
            run: {
              select: {
                startedAt: true,
                endedAt: true,
                interruptions: {
                  select: { startedAt: true },
                  orderBy: { startedAt: 'asc' },
                  take: 1,
                },
              },
            },
          },
          orderBy: [{ plannedStartAt: 'asc' }, { id: 'asc' }],
        }),
      ]);

      const reservations = apps.length
        ? await app.prisma.resourceReservation.findMany({
            where: { applicationId: { in: apps.map((row) => row.id) } },
            orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
          })
        : [];

      const layout = parseLayout(layoutRow?.layout);
      const positions = layout.positions;
      const layoutDto: TwinLayoutDTO = {
        version: layoutRow?.version ?? 'v1.0',
        width: num(layout.width, 1000),
        height: num(layout.height, 620),
        updatedAt: (layoutRow?.updatedAt ?? area.updatedAt).toISOString(),
      };

      const source: SimulationSource = {
        labArea: { id: area.id, code: area.code, name: area.name },
        layout: layoutDto,
        devices: devices.map((device) => {
          const point = pointFor(positions?.devices, device.code);
          return {
            id: device.id,
            code: device.code,
            name: device.name,
            type: device.type,
            status: device.status,
            connectivity: device.connectivity,
            x: num(point?.x, device.positionX ?? 0),
            y: num(point?.y, device.positionY ?? 0),
            capabilities: device.capabilities.map((capability) => capability.code),
          };
        }),
        stations: stations.map((station) => {
          const point = pointFor(positions?.stations, station.code);
          return {
            id: station.id,
            code: station.code,
            name: station.name,
            status: station.status,
            x: num(point?.x, station.x),
            y: num(point?.y, station.y),
            width: num(point?.width, station.width),
            height: num(point?.height, station.height),
          };
        }),
        sharedRegions: regions.map((region) => {
          const point = pointFor(positions?.sharedRegions, region.code);
          return {
            id: region.id,
            code: region.code,
            name: region.name,
            status: region.status,
            x: num(point?.x, region.x),
            y: num(point?.y, region.y),
            width: num(point?.width, region.width),
            height: num(point?.height, region.height),
          };
        }),
        applications: apps.map((row) => ({
          id: row.id,
          code: row.code,
          name: row.name,
          priority: row.priority,
          status: row.status,
          plannedStartAt: row.plannedStartAt,
          startedAt: row.run?.startedAt ?? null,
          endedAt: row.run?.endedAt ?? null,
          createdAt: row.createdAt,
          waitReasonCode: row.waitReasonCode,
          waitReasonDetail: row.waitReasonDetail,
          steps: parseFlowSteps(row.flowVersion.steps),
          interruptionStartedAt: row.run?.interruptions[0]?.startedAt ?? null,
        })),
        reservations: reservations.map((row) => ({
          id: row.id,
          applicationId: row.applicationId,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          reservedFrom: row.reservedFrom,
          reservedTo: row.reservedTo,
          status: row.status,
        })),
      };
      const data: TwinSimulationDTO = buildTwinSimulation(
        source,
        query.at ? new Date(query.at) : null,
      );
      return { data };
    },
  );

  app.get(
    '/twin/simulation/stream',
    {
      preHandler: [app.authenticate, app.requirePermission('device:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['数字孪生'],
        summary: '数字孪生调度实时仿真 SSE 推送（虚拟时钟）',
        description:
          'EventSource 同源 Cookie 鉴权；连接后立即发送 snapshot 事件，然后按 tickMs（1000ms）虚拟时钟 × speed 推进并持续推送 snapshot；loop=1 到窗口终点回到起点，loop=0 到终点关闭；客户端断开自动清理定时器。只读，不写回业务状态。',
        querystring: twinSimulationStreamQuerySchema,
      },
    },
    async (request, reply) => {
      const query = request.query;
      const baseParams = new URLSearchParams();
      if (query.labAreaId) baseParams.set('labAreaId', query.labAreaId);
      const forwardHeaders: Record<string, string> = {};
      if (typeof request.headers.authorization === 'string') {
        forwardHeaders.authorization = request.headers.authorization;
      }
      if (typeof request.headers.cookie === 'string') {
        forwardHeaders.cookie = request.headers.cookie;
      }
      const fetchAt = async (at?: string) => {
        const params = new URLSearchParams(baseParams);
        if (at) params.set('at', at);
        return app.inject({
          method: 'GET',
          url: `${API_PREFIX}${API_ROUTES.twinSimulation}?${params.toString()}`,
          headers: forwardHeaders,
        });
      };
      const firstRes = await fetchAt(query.at);
      if (firstRes.statusCode !== 200) {
        reply.code(firstRes.statusCode).type('application/json');
        return reply.send(firstRes.body);
      }
      let first: TwinSimulationDTO;
      try {
        first = (JSON.parse(firstRes.body) as { data: TwinSimulationDTO }).data;
      } catch {
        reply.code(500).type('application/json');
        return reply.send({ error: { code: 'INTERNAL_ERROR', message: '仿真快照解析失败' } });
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const writeEvent = (event: string, payload: unknown) => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return;
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      writeEvent('snapshot', { data: first });

      const tickMs = first.simulation.tickMs;
      const speed = query.speed;
      const loop = query.loop === '1';
      const startMs = new Date(first.simulation.window.startAt).getTime();
      const endMs = new Date(first.simulation.window.endAt).getTime();
      let atMs = new Date(first.simulation.virtualAt).getTime();
      let timer: NodeJS.Timeout | undefined;
      let closed = false;
      const cleanup = () => {
        if (timer) clearInterval(timer);
        timer = undefined;
      };
      request.raw.on('close', () => {
        closed = true;
        cleanup();
      });
      const tick = async () => {
        if (closed) return;
        const next = atMs + tickMs * speed;
        let targetMs = next;
        let stopAfter = false;
        if (next >= endMs) {
          if (loop) targetMs = startMs;
          else {
            targetMs = endMs;
            stopAfter = true;
          }
        }
        const res = await fetchAt(new Date(targetMs).toISOString());
        if (closed) return;
        if (res.statusCode !== 200) {
          writeEvent('error', { message: '仿真快照生成失败', status: res.statusCode });
          closed = true;
          cleanup();
          if (!reply.raw.writableEnded) reply.raw.end();
          return;
        }
        const data = (JSON.parse(res.body) as { data: TwinSimulationDTO }).data;
        atMs = new Date(data.simulation.virtualAt).getTime();
        writeEvent('snapshot', { data });
        if (stopAfter) {
          closed = true;
          cleanup();
          if (!reply.raw.writableEnded) reply.raw.end();
        }
      };
      timer = setInterval(() => {
        void tick();
      }, tickMs);
      return reply;
    },
  );
};
