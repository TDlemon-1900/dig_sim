/**
 * 设备台账：列表 / 详情 / 新增 / 维护更新。
 *
 * CR-02 加固：
 *  - 设备写权限的数据范围：FIELD（R4）仅限 ProjectMember.labAreaIds；ADMIN 不受限；OPERATOR 无 device:write；
 *  - PATCH 禁止客户端直接置 OCCUPIED（占用由系统派发产生）；
 *  - 设备存在活跃占用（RUNNING/INTERRUPTED/CANCELLING 的 currentApplicationId）或在途派发时，
 *    禁止改状态为 AVAILABLE/MAINTENANCE/DISABLED、禁止改所属实验区/类型（409 提示先中断/结束/取消）；
 *    允许改 name/model/maintenanceOwner/位置；
 *  - 行锁（SELECT ... FOR UPDATE）+ 事务重试；MAINTENANCE 联动维护记录与 dispatchBlocked；审计准确。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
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
import {
  FORBIDDEN_DEVICE_AREA_MESSAGE,
  canWriteDeviceInArea,
  deviceScopeWhere,
} from '../lib/access';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import { deviceInclude, toDeviceDTO, type DeviceRow } from '../lib/dto';
import { conflict, forbidden, notFound, validationError } from '../lib/errors';
import { nextDailyCode, nextDeviceCode } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';
import { withTransactionRetry } from '../lib/tx';
import { loadResourceOccupancy, resourceOccupancyKey } from '../services/resource-occupancy';

const DEVICE_AVAILABILITY_LABEL: Record<string, string> = {
  AVAILABLE: '可用',
  OCCUPIED: '占用',
  MAINTENANCE: '维护',
  DISABLED: '停用',
};

const ACTIVE_APPLICATION_STATUSES = ['RUNNING', 'INTERRUPTED', 'CANCELLING'];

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
          '分页返回设备台账，含默认能力、所属实验区名称、位置与最后心跳时间。支持按 status（可用状态）、connectivity（连接状态）、labAreaId、search（匹配 name/code）筛选；默认按设备编号升序（code asc, id asc 稳定排序）。',
        querystring: deviceListQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const where: Prisma.DeviceWhereInput = { AND: [deviceScopeWhere(actor)] };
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
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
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
      const actor = requireActor(request);
      const device = await app.prisma.device.findUnique({
        where: { id: request.params.id },
        include: deviceInclude,
      });
      if (!device) throw notFound('设备不存在');
      const readable = await app.prisma.device.count({
        where: { AND: [{ id: device.id }, deviceScopeWhere(actor)] },
      });
      if (readable === 0) {
        throw forbidden('当前账号仅可查看所辖实验区内的设备');
      }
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
          '登记新设备（device:write）。自动生成设备编号 DEV-{实验区字母}-{序号}（如 DEV-A-07），按设备类型写入默认能力（DEVICE_TYPE_META.defaultCapabilities），默认 status=AVAILABLE、connectivity=ONLINE，位置缺省落在布局画布内；写入审计 device.create。数据范围：FIELD 仅可登记所辖实验区设备；ADMIN 不受限。',
        body: createDeviceSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const typeMeta = DEVICE_TYPE_META[body.type as DeviceType];

      // 数据范围（CR-05）：FIELD 仅限所辖实验区；ADMIN 不受限
      if (!canWriteDeviceInArea(actor, body.labAreaId)) {
        throw forbidden(FORBIDDEN_DEVICE_AREA_MESSAGE);
      }

      let created: DeviceRow | null = null;
      for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
        try {
          created = await withTransactionRetry(
            () =>
              app.prisma.$transaction(async (tx) => {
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
              }),
            { attempts: 3, baseDelayMs: 40 },
          );
        } catch (error) {
          // 编号冲突（并发登记）：重新生成编号重试；其余错误直接抛出
          const code = (error as { code?: string }).code;
          if (code === 'P2002' && attempt < 2) continue;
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
          '按 updateDeviceSchema 修改设备（至少一个字段）。约束（CR-02）：① 禁止手动置 status=OCCUPIED（400，占用由系统派发产生）；② 设备存在活跃占用（currentApplicationId 指向 RUNNING/INTERRUPTED/CANCELLING 申请）或在途派发时，禁止改状态为 AVAILABLE/MAINTENANCE/DISABLED、禁止改 labAreaId/type（409，提示先中断/结束/取消），仅允许改 name/model/maintenanceOwner/位置；③ FIELD 仅可维护所辖实验区设备（403）。status 变为 MAINTENANCE 自动写维护记录并置 dispatchBlocked；离开维护态关闭维护记录并解除对应阻断（LOST 阻断保留）；type 变更重建默认能力；写入审计 device.update。',
        params: idParamSchema,
        body: updateDeviceSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const body = request.body;
      const deviceId = request.params.id;

      const updated = await withTransactionRetry(
        () =>
          app.prisma.$transaction(
            async (tx) => {
              // 行锁：并发 PATCH / 与实验动作的占用变化串行化
              await tx.$queryRaw`SELECT id FROM "device" WHERE id = ${deviceId} FOR UPDATE`;
              const existing = await tx.device.findUnique({
                where: { id: deviceId },
                include: deviceInclude,
              });
              if (!existing) throw notFound('设备不存在');

              // 数据范围：FIELD 仅限所辖实验区（现有实验区与目标实验区均须在范围内）
              if (!canWriteDeviceInArea(actor, existing.labAreaId)) {
                throw forbidden(FORBIDDEN_DEVICE_AREA_MESSAGE);
              }
              if (body.labAreaId && body.labAreaId !== existing.labAreaId && !canWriteDeviceInArea(actor, body.labAreaId)) {
                throw forbidden(FORBIDDEN_DEVICE_AREA_MESSAGE);
              }

              // 禁止客户端直接置 OCCUPIED（占用由 START/RESUME 等系统动作产生）
              if (body.status === 'OCCUPIED') {
                throw validationError('设备「占用（OCCUPIED）」状态由系统派发/占用自动产生，不支持手动设置', [
                  { path: ['status'], message: '不允许手动设置 OCCUPIED，请使用可用/维护/停用' },
                ]);
              }

              const now = new Date();

              // 活跃占用/在途派发检查（CR-02；B-06 Phase 2：占用以 ACTIVE/HELD 预约为权威来源）
              const occupancy = await loadResourceOccupancy(tx, [existing.id], { resourceTypes: ['DEVICE'] });
              const activeEntry = (occupancy.get(resourceOccupancyKey('DEVICE', existing.id)) ?? []).find(
                (entry) =>
                  Boolean(entry.applicationId) &&
                  Boolean(entry.applicationStatus) &&
                  ACTIVE_APPLICATION_STATUSES.includes(entry.applicationStatus!),
              );
              const activeApplication = activeEntry
                ? { id: activeEntry.applicationId!, code: activeEntry.applicationCode ?? activeEntry.applicationId!, status: activeEntry.applicationStatus! }
                : null;
              const activeDispatch = await tx.dispatchTask.findFirst({
                where: {
                  deviceId: existing.id,
                  status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] },
                  run: { status: { in: ACTIVE_APPLICATION_STATUSES } },
                },
                select: { id: true, taskNo: true, runId: true },
              });
              const hasActiveOccupation = Boolean(activeApplication || activeDispatch);

              if (hasActiveOccupation) {
                const activeDesc = activeApplication
                  ? `实验 ${activeApplication.code}（${activeApplication.status}）`
                  : `在途派发 ${activeDispatch?.taskNo ?? ''}`;
                if (body.status !== undefined && body.status !== existing.status) {
                  throw conflict(
                    `设备 ${existing.code} 当前存在活跃占用（${activeDesc}），请先中断/结束/取消该实验后再变更为「${DEVICE_AVAILABILITY_LABEL[body.status] ?? body.status}」`,
                    {
                      deviceCode: existing.code,
                      currentApplicationCode: activeApplication?.code ?? null,
                      applicationStatus: activeApplication?.status ?? null,
                      activeDispatchTaskNo: activeDispatch?.taskNo ?? null,
                    },
                  );
                }
                if (body.labAreaId !== undefined && body.labAreaId !== existing.labAreaId) {
                  throw conflict(
                    `设备 ${existing.code} 当前存在活跃占用（${activeDesc}），暂不能变更所属实验区，请先中断/结束/取消该实验`,
                    {
                      deviceCode: existing.code,
                      currentApplicationCode: activeApplication?.code ?? null,
                      applicationStatus: activeApplication?.status ?? null,
                    },
                  );
                }
                if (body.type !== undefined && body.type !== existing.type) {
                  throw conflict(
                    `设备 ${existing.code} 当前存在活跃占用（${activeDesc}），暂不能变更设备类型，请先中断/结束/取消该实验`,
                    {
                      deviceCode: existing.code,
                      currentApplicationCode: activeApplication?.code ?? null,
                      applicationStatus: activeApplication?.status ?? null,
                    },
                  );
                }
              }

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
                  // AVAILABLE：关闭维护记录；仅解除因维护/停用产生的阻断（LOST 阻断保留）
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
            },
            { maxWait: 10_000, timeout: 15_000 },
          ),
        { attempts: 3, baseDelayMs: 40 },
      );

      request.log.info({ deviceId }, '更新设备完成');
      return ok(toDeviceDTO(updated));
    },
  );

  /* --------------------- R4 恢复确认（安全联锁/人工接管） --------------------- */
  app.post(
    API_ROUTES.devices + '/:id/recovery-confirm',
    {
      preHandler: [app.authenticate, app.requirePermission('device:write')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['设备'],
        summary: 'R4 设备恢复确认（安全联锁/人工接管）',
        description:
          '仅 R4（FIELD，按辖区）在安全联锁或人工接管阻断后确认恢复；必须显式 confirmation=true。清 SAFETY_INTERLOCK/MANUAL_TAKEOVER 阻断并写 device.recovery_confirm 审计；不适用于 LOST/维护/禁用阻断。',
        params: idParamSchema,
        body: z.object({
          confirmation: z.literal(true),
          note: z.string().trim().min(1).max(500).optional(),
        }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const deviceId = request.params.id;
      const body = request.body;
      const updated = await withTransactionRetry(
        () =>
          app.prisma.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT id FROM "device" WHERE id = ${deviceId} FOR UPDATE`;
              const existing = await tx.device.findUnique({
                where: { id: deviceId },
                include: deviceInclude,
              });
              if (!existing) throw notFound('设备不存在');
              if (!canWriteDeviceInArea(actor, existing.labAreaId)) {
                throw forbidden(FORBIDDEN_DEVICE_AREA_MESSAGE);
              }
              if (
                !existing.dispatchBlocked ||
                !['SAFETY_INTERLOCK', 'MANUAL_TAKEOVER'].includes(existing.blockReason ?? '')
              ) {
                throw conflict('当前设备不是可确认解除的安全联锁/人工接管阻断');
              }
              if (existing.blockReason === 'MANUAL_TAKEOVER' && existing.manualTakeover) {
                throw conflict('现场人工接管尚未结束，不能确认恢复');
              }
              const now = new Date();
              const next = await tx.device.update({
                where: { id: deviceId },
                data: {
                  dispatchBlocked: false,
                  blockReason: null,
                  blockedAt: null,
                  blockedBy: null,
                  manualTakeover: false,
                  updatedBy: actor.id,
                  version: { increment: 1 },
                },
                include: deviceInclude,
              });
              await tx.auditLog.create({
                data: buildAuditData(actor, {
                  action: 'device.recovery_confirm',
                  entityType: 'Device',
                  entityId: existing.id,
                  summary: `R4 恢复确认：解除设备 ${existing.code} 的 ${existing.blockReason} 阻断`,
                  details: {
                    previousBlockReason: existing.blockReason,
                    previousBlockedBy: existing.blockedBy,
                    note: body.note ?? null,
                    confirmedAt: now.toISOString(),
                  },
                }),
              });
              return next;
            },
            { maxWait: 10_000, timeout: 15_000 },
          ),
        { attempts: 3, baseDelayMs: 40 },
      );
      return ok(toDeviceDTO(updated));
    },
  );
};
