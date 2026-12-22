/**
 * 设备台账：列表 / 详情 / 新增 / 维护更新（含默认能力、自动编号、维护记录、审计）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  DEVICE_TYPE_META,
  createDeviceSchema,
  deviceListQuerySchema,
  idParamSchema,
  updateDeviceSchema,
  type DeviceType,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import { deviceInclude, toDeviceDTO, type DeviceRow } from '../lib/dto';
import { conflict, isUniqueConstraintError, notFound, validationError } from '../lib/errors';
import { nextDailyCode, nextDeviceCode } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';

export const deviceRoutes: FastifyPluginAsyncZod = async (app) => {
  /* --------------------------------- 列表 --------------------------------- */
  app.get(
    API_ROUTES.devices,
    {
      preHandler: [app.authenticate, app.requirePermission('device:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['设备'],
        summary: '设备列表（分页）',
        description:
          '分页返回设备台账，含默认能力、所属实验区名称、位置与最后心跳时间。支持按 status（可用状态）、connectivity（连接状态）、labAreaId、search（匹配 name/code）筛选；默认按设备编号升序。',
        querystring: deviceListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where: Prisma.DeviceWhereInput = {};
      if (query.status) where.status = query.status;
      if (query.connectivity) where.connectivity = query.connectivity;
      if (query.labAreaId) where.labAreaId = query.labAreaId;
      if (query.search) {
        where.OR = [
          { name: { contains: query.search, mode: 'insensitive' } },
          { code: { contains: query.search, mode: 'insensitive' } },
        ];
      }
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.device.findMany({
          where,
          include: deviceInclude,
          orderBy: { code: 'asc' },
          skip,
          take,
        }),
        app.prisma.device.count({ where }),
      ]);
      return paginated(rows.map(toDeviceDTO), total, query);
    },
  );

  /* --------------------------------- 详情 --------------------------------- */
  app.get(
    API_ROUTES.devices + '/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('device:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['设备'],
        summary: '设备详情',
        description: '按 ID 返回设备详情（含能力、所属实验区、位置、心跳）；不存在返回 404。',
        params: idParamSchema,
      },
    },
    async (request) => {
      const device = await app.prisma.device.findUnique({
        where: { id: request.params.id },
        include: deviceInclude,
      });
      if (!device) throw notFound('设备不存在');
      return ok(toDeviceDTO(device));
    },
  );

  /* --------------------------------- 新增 --------------------------------- */
  app.post(
    API_ROUTES.devices,
    {
      preHandler: [app.authenticate, app.requirePermission('device:write')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['设备'],
        summary: '登记设备',
        description:
          '登记新设备（device:write）。自动生成设备编号 DEV-{实验区字母}-{序号}（如 DEV-A-07），按设备类型写入默认能力（DEVICE_TYPE_META.defaultCapabilities），默认 status=AVAILABLE、connectivity=ONLINE，位置缺省落在布局画布内；写入审计 device.create。',
        body: createDeviceSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const typeMeta = DEVICE_TYPE_META[body.type as DeviceType];

      let created: DeviceRow | null = null;
      for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
        try {
          created = await app.prisma.$transaction(async (tx) => {
            const area = await tx.labArea.findUnique({ where: { id: body.labAreaId } });
            if (!area) {
              throw validationError('所属实验区不存在', [
                { path: ['labAreaId'], message: '所属实验区不存在' },
              ]);
            }
            const now = new Date();
            const existingCount = await tx.device.count({ where: { labAreaId: area.id } });
            const defaultX = Math.min(900, 160 + (existingCount % 5) * 150);
            const defaultY = Math.min(560, 120 + (Math.floor(existingCount / 5) % 3) * 160);
            const code = await nextDeviceCode(tx, area);

            const device = await tx.device.create({
              data: {
                code,
                name: body.name,
                type: body.type,
                model: body.model ?? null,
                status: 'AVAILABLE',
                connectivity: 'ONLINE',
                labAreaId: area.id,
                maintenanceOwner: body.maintenanceOwner ?? actor.displayName,
                positionX: body.positionX ?? defaultX,
                positionY: body.positionY ?? defaultY,
                lastHeartbeatAt: now,
                dispatchBlocked: false,
                capabilities: {
                  create: typeMeta.defaultCapabilities.map((cap) => ({
                    code: cap.code,
                    name: cap.name,
                    params: {},
                  })),
                },
              },
              include: deviceInclude,
            });

            await tx.auditLog.create({
              data: buildAuditData(actor, {
                action: 'device.create',
                entityType: 'Device',
                entityId: device.id,
                summary: `登记设备 ${device.code}「${device.name}」（${typeMeta.label}，${area.name}），写入默认能力：${typeMeta.defaultCapabilities.map((cap) => cap.name).join('、')}`,
                details: {
                  code: device.code,
                  type: device.type,
                  labAreaId: area.id,
                  capabilities: typeMeta.defaultCapabilities.map((cap) => cap.code),
                },
              }),
            });
            return device;
          });
        } catch (error) {
          if (isUniqueConstraintError(error) && attempt < 2) {
            // 编号并发生成冲突：重试生成
            continue;
          }
          throw error;
        }
      }
      if (!created) throw conflict('设备编号生成冲突，请重试');
      request.log.info({ deviceId: created.id, code: created.code }, '登记设备成功');
      return reply.code(201).send(ok(toDeviceDTO(created)));
    },
  );

  /* ------------------------------ 维护/更新 ------------------------------- */
  app.patch(
    API_ROUTES.devices + '/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('device:write')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['设备'],
        summary: '更新设备（状态/维护/位置等）',
        description:
          '按 updateDeviceSchema 修改设备（至少一个字段）：name/type/labAreaId/model/maintenanceOwner/status/positionX/positionY。status 变为 MAINTENANCE 时自动写入维护记录并置 dispatchBlocked；离开维护态时关闭进行中的维护记录并解除阻断（LOST/DISABLED 阻断保留规则见实现）；type 变更会重建默认能力；写入审计 device.update。',
        params: idParamSchema,
        body: updateDeviceSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const body = request.body;
      const deviceId = request.params.id;

      const updated = await app.prisma.$transaction(async (tx) => {
        const existing = await tx.device.findUnique({
          where: { id: deviceId },
          include: deviceInclude,
        });
        if (!existing) throw notFound('设备不存在');

        const now = new Date();
        const data: Prisma.DeviceUncheckedUpdateInput = {};
        const changes: string[] = [];
        let capabilitiesChanged = false;

        if (body.name !== undefined && body.name !== existing.name) {
          data.name = body.name;
          changes.push(`名称：${existing.name} → ${body.name}`);
        }
        if (body.type !== undefined && body.type !== existing.type) {
          data.type = body.type;
          capabilitiesChanged = true;
          changes.push(
            `类型：${DEVICE_TYPE_META[existing.type as DeviceType]?.label ?? existing.type} → ${DEVICE_TYPE_META[body.type as DeviceType]?.label ?? body.type}`,
          );
        }
        if (body.labAreaId !== undefined && body.labAreaId !== existing.labAreaId) {
          const nextArea = await tx.labArea.findUnique({ where: { id: body.labAreaId } });
          if (!nextArea) {
            throw validationError('所属实验区不存在', [
              { path: ['labAreaId'], message: '所属实验区不存在' },
            ]);
          }
          data.labAreaId = nextArea.id;
          changes.push(`实验区：${existing.labArea.name} → ${nextArea.name}`);
        }
        if (body.model !== undefined && body.model !== existing.model) {
          data.model = body.model;
          changes.push(`型号：${existing.model ?? '（空）'} → ${body.model ?? '（空）'}`);
        }
        if (body.maintenanceOwner !== undefined && body.maintenanceOwner !== existing.maintenanceOwner) {
          data.maintenanceOwner = body.maintenanceOwner;
          changes.push(`维护责任人：${existing.maintenanceOwner ?? '（空）'} → ${body.maintenanceOwner ?? '（空）'}`);
        }
        if (body.positionX !== undefined && body.positionX !== existing.positionX) {
          data.positionX = body.positionX;
          changes.push(`位置 X：${existing.positionX ?? '—'} → ${body.positionX}`);
        }
        if (body.positionY !== undefined && body.positionY !== existing.positionY) {
          data.positionY = body.positionY;
          changes.push(`位置 Y：${existing.positionY ?? '—'} → ${body.positionY}`);
        }

        const statusFrom = existing.status;
        let statusTo: string | undefined;
        let maintenanceCode: string | null = null;

        if (body.status !== undefined && body.status !== existing.status) {
          statusTo = body.status;
          data.status = body.status;
          changes.push(
            `状态：${DEVICE_AVAILABILITY_LABEL[statusFrom] ?? statusFrom} → ${DEVICE_AVAILABILITY_LABEL[body.status] ?? body.status}`,
          );
          if (body.status === 'MAINTENANCE') {
            const mntCode = await nextDailyCode(tx, 'MNT', now);
            await tx.maintenanceRecord.create({
              data: {
                code: mntCode,
                resourceType: 'DEVICE',
                resourceId: existing.id,
                resourceName: existing.name,
                type: 'MAINTENANCE',
                reason: `设备 ${existing.code} 置为维护（登记人：${actor.displayName}）`,
                status: 'IN_PROGRESS',
                plannedStartAt: now,
                actualStartAt: now,
                affectsDispatch: true,
                ownerId: actor.id,
                ownerName: actor.displayName,
              },
            });
            data.dispatchBlocked = true;
            data.blockReason = 'MAINTENANCE';
            maintenanceCode = mntCode;
            changes.push(`写入维护记录 ${mntCode} 并阻断新派发`);
          } else if (body.status === 'DISABLED') {
            data.dispatchBlocked = true;
            data.blockReason = 'DISABLED';
            await tx.maintenanceRecord.updateMany({
              where: {
                resourceType: 'DEVICE',
                resourceId: existing.id,
                status: { in: ['PLANNED', 'IN_PROGRESS'] },
              },
              data: { status: 'COMPLETED', actualEndAt: now },
            });
          } else {
            // AVAILABLE / OCCUPIED：关闭维护记录；仅解除因维护/停用产生的阻断（LOST 阻断保留）
            await tx.maintenanceRecord.updateMany({
              where: {
                resourceType: 'DEVICE',
                resourceId: existing.id,
                status: { in: ['PLANNED', 'IN_PROGRESS'] },
              },
              data: { status: 'COMPLETED', actualEndAt: now },
            });
            if (existing.blockReason === 'MAINTENANCE' || existing.blockReason === 'DISABLED') {
              data.dispatchBlocked = false;
              data.blockReason = null;
            }
          }
        }

        if (capabilitiesChanged) {
          const nextMeta = DEVICE_TYPE_META[(body.type ?? existing.type) as DeviceType];
          await tx.deviceCapability.deleteMany({ where: { deviceId: existing.id } });
          await tx.deviceCapability.createMany({
            data: nextMeta.defaultCapabilities.map((cap) => ({
              deviceId: existing.id,
              code: cap.code,
              name: cap.name,
              params: {},
            })),
          });
          changes.push(`重建默认能力：${nextMeta.defaultCapabilities.map((cap) => cap.name).join('、')}`);
        }

        if (changes.length === 0) {
          // 无实际变更：幂等返回，不写审计
          return existing;
        }

        const next = await tx.device.update({
          where: { id: existing.id },
          data,
          include: deviceInclude,
        });

        const auditDetails: Prisma.InputJsonValue = {
          changes,
          statusFrom,
          statusTo: statusTo ?? statusFrom,
          maintenanceRecordCode: maintenanceCode,
        };
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'device.update',
            entityType: 'Device',
            entityId: existing.id,
            summary: `更新设备 ${existing.code}「${next.name}」：${changes.join('；')}`,
            details: auditDetails,
          }),
        });
        return next;
      });

      request.log.info({ deviceId }, '更新设备完成');
      return ok(toDeviceDTO(updated));
    },
  );
};

const DEVICE_AVAILABILITY_LABEL: Record<string, string> = {
  AVAILABLE: '可用',
  OCCUPIED: '占用',
  MAINTENANCE: '维护',
  DISABLED: '停用',
};
