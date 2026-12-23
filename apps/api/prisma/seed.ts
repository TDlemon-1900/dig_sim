/* eslint-disable no-console */
/**
 * 幂等种子脚本（`pnpm --filter @lab/api db:seed`）
 *
 * - 默认：若库中已有用户则跳过（可重复执行）。
 * - `SEED_RESET=true`：按依赖顺序清空后重建（用于演示/联调重置）。
 *
 * 演示账号（密码见 README）：
 *   admin / Admin@12345、operator / Operator@12345、field / Field@12345、
 *   researcher / Researcher@12345、experimenter / Experimenter@12345、manager / Manager@12345
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client';
import { env } from '../src/config/env';
import { createRunReportAsset } from '../src/lib/report';
import {
  APP_VERSION,
  DEVICE_TYPE_META,
  PERMISSION_CODES,
  PERMISSION_META,
  ROLE_CODES,
  ROLE_META,
  ROLE_PERMISSIONS,
  type DeviceType,
  type PermissionCode,
  type RoleCode,
} from '@lab/shared';

const DATABASE_URL = process.env['DATABASE_URL'];
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL 未配置：请检查 apps/api/.env');
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });

/* ------------------------------- 时间工具 --------------------------------- */

/** 以北京时间（+08:00）构造时间，参数形如 '2026-12-22T09:05:00' 或已有 Date */
const C = (v: string | Date): Date => (v instanceof Date ? v : new Date(`${v}+08:00`));
/** 生成 YYYYMMDD 日期键 */
const dayKey = (v: string | Date): string => {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.replace(/-/g, '');
  return (v instanceof Date ? v.toISOString() : C(v).toISOString()).slice(0, 10).replace(/-/g, '');
};
const pad = (n: number, width = 4): string => String(n).padStart(width, '0');

const counters = new Map<string, number>();
/** 按「前缀 + 日期」生成业务编号，如 EXP-20261222-0001 */
function nextNo(prefix: string, dateKey: string, width = 4): string {
  const key = `${prefix}:${dateKey}`;
  const n = (counters.get(key) ?? 0) + 1;
  counters.set(key, n);
  return `${prefix}-${dateKey}-${pad(n, width)}`;
}

/* ------------------------------- 类型定义 --------------------------------- */

type FlowStep = {
  order: number;
  code: string;
  name: string;
  description?: string;
  requiredConfirmation: boolean;
};

type Actor = { id: string; displayName: string; roleCode: RoleCode };

type AppRefs = {
  labArea: { id: string; code: string; name: string };
  template: { id: string };
  flow: { id: string; version: string };
  algo: { id: string; name: string; version: string };
  sample: { id: string; code: string; name: string };
  applicant: Actor;
};

type AppInput = AppRefs & {
  name: string;
  status: string;
  priority: string;
  plannedStartAt?: string;
  createdAt: string;
  updatedAt: string;
  statusUpdatedAt?: string;
  cancelType?: string;
  cancelReason?: string;
  cancelRequestedAt?: string;
  note?: string;
  waitReasonCode?: string;
  waitReasonDetail?: string;
};

/* ------------------------------- 清空重建 --------------------------------- */

async function reset(): Promise<void> {
  console.log('[seed] SEED_RESET=true：按依赖顺序清空既有数据…');
  // 清空历史生成的本地归档报告文件（STORAGE_DIR/reports；仅报告目录，不动其它存储）
  await rm(path.join(env.STORAGE_DIR, 'reports'), { recursive: true, force: true });
  await prisma.alertNote.deleteMany();
  await prisma.accessTicketGrant.deleteMany();
  await prisma.accessTicket.deleteMany();
  await prisma.authSession.deleteMany();
  await prisma.userRole.deleteMany();
  await prisma.inboxReceipt.deleteMany();
  await prisma.outboxEvent.deleteMany();
  await prisma.idempotencyRecord.deleteMany();
  await prisma.resourceHold.deleteMany();
  await prisma.fieldLink.deleteMany();
  await prisma.retentionPolicy.deleteMany();
  await prisma.auditChainHead.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.alertRecord.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.assetLink.deleteMany();
  await prisma.experimentAsset.deleteMany();
  await prisma.baselineRecord.deleteMany();
  await prisma.dispatchTask.deleteMany();
  await prisma.fieldEvent.deleteMany();
  await prisma.stepRecord.deleteMany();
  await prisma.interruptionRecord.deleteMany();
  await prisma.resourceReservation.deleteMany();
  await prisma.queueEntry.deleteMany();
  await prisma.experimentRun.deleteMany();
  await prisma.experimentApplication.deleteMany();
  await prisma.virtualRun.deleteMany();
  await prisma.virtualBatch.deleteMany();
  await prisma.evaluationRule.deleteMany();
  await prisma.retentionRecord.deleteMany();
  await prisma.exportRecord.deleteMany();
  await prisma.maintenanceRecord.deleteMany();
  await prisma.sharedRegion.deleteMany();
  await prisma.station.deleteMany();
  await prisma.deviceCapability.deleteMany();
  await prisma.device.deleteMany();
  await prisma.mapLayoutVersion.deleteMany();
  await prisma.flowVersion.deleteMany();
  await prisma.experimentTemplate.deleteMany();
  await prisma.algorithmVersion.deleteMany();
  await prisma.scenario.deleteMany();
  await prisma.sample.deleteMany();
  await prisma.projectMember.deleteMany();
  await prisma.labArea.deleteMany();
  await prisma.project.deleteMany();
  await prisma.backupRecord.deleteMany();
  await prisma.upgradeRecord.deleteMany();
  await prisma.decommissionRecord.deleteMany();
  await prisma.rolePermission.deleteMany();
  await prisma.user.deleteMany();
  await prisma.permission.deleteMany();
  await prisma.role.deleteMany();
}

/* --------------------------------- 种子 ----------------------------------- */

async function seed(): Promise<void> {
  /* ======================= 1. 角色 / 权限 / 用户 ======================= */

  console.log('[seed] 写入角色、权限与用户…');
  const roles: Record<string, { id: string; code: RoleCode; name: string }> = {};
  for (const code of ROLE_CODES) {
    const meta = ROLE_META[code];
    const role = await prisma.role.create({
      data: {
        code,
        name: meta.name,
        description: meta.description,
        scopeType: 'GLOBAL',
        isBuiltin: true,
        status: 'ACTIVE',
        createdAt: C('2026-12-15T09:00:00'),
      },
    });
    roles[code] = { id: role.id, code, name: role.name };
  }

  const permissions: Record<string, { id: string; code: PermissionCode }> = {};
  for (const code of PERMISSION_CODES) {
    const permission = await prisma.permission.create({
      data: {
        code,
        name: PERMISSION_META[code],
        description: PERMISSION_META[code],
        createdAt: C('2026-12-15T09:00:00'),
      },
    });
    permissions[code] = { id: permission.id, code };
  }

  for (const code of ROLE_CODES) {
    for (const perm of ROLE_PERMISSIONS[code]) {
      await prisma.rolePermission.create({
        data: { roleId: roles[code]!.id, permissionId: permissions[perm]!.id },
      });
    }
  }

  const userSpecs: Array<{
    username: string;
    password: string;
    role: RoleCode;
    displayName: string;
    email: string;
    lastLoginAt: string;
  }> = [
    { username: 'admin', password: 'Admin@12345', role: 'ADMIN', displayName: '系统管理员', email: 'admin@lab-twin.local', lastLoginAt: '2026-12-22T11:30:00' },
    { username: 'operator', password: 'Operator@12345', role: 'OPERATOR', displayName: '王运营', email: 'operator@lab-twin.local', lastLoginAt: '2026-12-22T10:20:00' },
    { username: 'field', password: 'Field@12345', role: 'FIELD', displayName: '李现场', email: 'field@lab-twin.local', lastLoginAt: '2026-12-22T09:10:00' },
    { username: 'researcher', password: 'Researcher@12345', role: 'RESEARCHER', displayName: '陈研发', email: 'researcher@lab-twin.local', lastLoginAt: '2026-12-22T10:40:00' },
    { username: 'experimenter', password: 'Experimenter@12345', role: 'EXPERIMENTER', displayName: '赵实验', email: 'experimenter@lab-twin.local', lastLoginAt: '2026-12-22T08:25:00' },
    { username: 'manager', password: 'Manager@12345', role: 'MANAGER', displayName: '周负责人', email: 'manager@lab-twin.local', lastLoginAt: '2026-12-21T16:00:00' },
    { username: 'delivery_lead', password: 'Delivery@12345', role: 'DELIVERY_LEAD', displayName: '孙交付', email: 'delivery@lab-twin.local', lastLoginAt: '2026-12-22T09:00:00' },
    { username: 'implementer', password: 'Implementer@12345', role: 'IMPLEMENTER', displayName: '吴实施', email: 'implementer@lab-twin.local', lastLoginAt: '2026-12-22T09:05:00' },
  ];

  const users: Record<string, Actor> = {};
  for (const spec of userSpecs) {
    const passwordHash = await bcrypt.hash(spec.password, 10);
    const user = await prisma.user.create({
      data: {
        username: spec.username,
        displayName: spec.displayName,
        email: spec.email,
        passwordHash,
        authSource: 'LOCAL',
        status: 'ACTIVE',
        isActive: true,
        lastLoginAt: C(spec.lastLoginAt),
        roleId: roles[spec.role]!.id,
        createdAt: C('2026-12-15T09:00:00'),
      },
    });
    users[spec.username] = { id: user.id, displayName: spec.displayName, roleCode: spec.role };
  }

  /* ======================= 2. 项目 / 成员 / 实验区 / 布局 ======================= */

  console.log('[seed] 写入项目、实验区与数字孪生布局…');
  const project = await prisma.project.create({
    data: {
      code: 'PRJ-001',
      name: '具身智能实验室一期',
      description: '具身智能实验室数字孪生调度平台一期：覆盖 A/B 两个实验区的设备调度、实验执行、虚拟评测与运营治理。',
      status: 'ACTIVE',
      ownerId: users.manager!.id,
      createdAt: C('2026-12-15T09:00:00'),
    },
  });

  for (const username of Object.keys(users)) {
    const actor = users[username]!;
    await prisma.projectMember.create({
      data: {
        projectId: project.id,
        userId: actor.id,
        roleId: roles[actor.roleCode]!.id,
        labAreaIds: [],
        status: 'ACTIVE',
        validFrom: C('2026-12-15T09:00:00'),
        createdAt: C('2026-12-15T09:00:00'),
      },
    });
  }

  const areaA = await prisma.labArea.create({
    data: {
      code: 'AREA-A',
      name: 'A 区 · 抓取与复核实验区',
      description: '承担送料-抓取-复核标准流程与视觉复核专项实验，配置 2 台移动机器人、2 台机械臂、2 台相机与 3 个工位。',
      status: 'ACTIVE',
      projectId: project.id,
      createdAt: C('2026-12-15T09:10:00'),
    },
  });
  const areaB = await prisma.labArea.create({
    data: {
      code: 'AREA-B',
      name: 'B 区 · 移动操作实验区',
      description: '承担移动操作与抓取稳定性对比评测，配置移动机器人、机械臂、相机与共享交接区。',
      status: 'ACTIVE',
      projectId: project.id,
      createdAt: C('2026-12-15T09:12:00'),
    },
  });

  // 数据范围（CR-05）：FIELD（李现场）仅辖 A 区；其余成员 A+B
  await prisma.projectMember.update({
    where: { projectId_userId: { projectId: project.id, userId: users.field!.id } },
    data: { labAreaIds: [areaA.id] },
  });
  await prisma.projectMember.updateMany({
    where: { projectId: project.id, userId: { not: users.field!.id } },
    data: { labAreaIds: [areaA.id, areaB.id] },
  });

  const layoutA = {
    schema_version: '1.0',
    width: 1000,
    height: 620,
    background: 'grid',
    legend: { device: '设备（中心点坐标）', station: '工位（左上角坐标 + 宽高）', sharedRegion: '共享区域（左上角坐标 + 宽高）' },
    positions: {
      devices: {
        'AMR-01': { x: 170, y: 190 },
        'AMR-02': { x: 250, y: 470 },
        'ARM-01': { x: 500, y: 170 },
        'ARM-02': { x: 500, y: 450 },
        'CAM-01': { x: 790, y: 190 },
        'CAM-02': { x: 790, y: 450 },
      },
      stations: {
        'ST-A1': { x: 420, y: 90, width: 180, height: 140 },
        'ST-A2': { x: 700, y: 110, width: 180, height: 140 },
        'ST-A3': { x: 420, y: 390, width: 180, height: 140 },
      },
      sharedRegions: {
        'SR-A1': { x: 80, y: 70, width: 200, height: 120 },
        'SR-A2': { x: 330, y: 250, width: 150, height: 150 },
        'SR-A3': { x: 700, y: 360, width: 180, height: 140 },
      },
    },
  };
  const layoutB = {
    schema_version: '1.0',
    width: 1000,
    height: 620,
    background: 'grid',
    legend: { device: '设备（中心点坐标）', station: '工位（左上角坐标 + 宽高）', sharedRegion: '共享区域（左上角坐标 + 宽高）' },
    positions: {
      devices: {
        'AMR-03': { x: 160, y: 150 },
        'ARM-03': { x: 480, y: 140 },
        'CAM-03': { x: 780, y: 150 },
      },
      stations: {
        'ST-B1': { x: 430, y: 320, width: 200, height: 160 },
      },
      sharedRegions: {
        'SR-B1': { x: 90, y: 330, width: 220, height: 130 },
      },
    },
  };
  const checksum = (obj: unknown): string => createHash('sha256').update(JSON.stringify(obj)).digest('hex');

  const layoutVersionA = await prisma.mapLayoutVersion.create({
    data: {
      labAreaId: areaA.id,
      version: 'v1.0',
      name: 'A 区初始布局 v1.0',
      layout: layoutA,
      status: 'PUBLISHED',
      effectiveFrom: C('2026-12-17T00:00:00'),
      checksum: checksum(layoutA),
      publishedAt: C('2026-12-17T00:00:00'),
      createdBy: '陈研发',
      createdAt: C('2026-12-16T18:00:00'),
    },
  });
  const layoutVersionB = await prisma.mapLayoutVersion.create({
    data: {
      labAreaId: areaB.id,
      version: 'v1.0',
      name: 'B 区初始布局 v1.0',
      layout: layoutB,
      status: 'PUBLISHED',
      effectiveFrom: C('2026-12-17T00:00:00'),
      checksum: checksum(layoutB),
      publishedAt: C('2026-12-17T00:00:00'),
      createdBy: '陈研发',
      createdAt: C('2026-12-16T18:10:00'),
    },
  });
  await prisma.labArea.update({ where: { id: areaA.id }, data: { currentLayoutVersionId: layoutVersionA.id } });
  await prisma.labArea.update({ where: { id: areaB.id }, data: { currentLayoutVersionId: layoutVersionB.id } });

  /* ======================= 3. 设备 / 能力 / 工位 / 共享区 / 维护 ======================= */

  console.log('[seed] 写入设备、能力、工位、共享区域与维护记录…');
  const deviceSpecs: Array<{
    code: string;
    name: string;
    type: DeviceType;
    model: string;
    status: string;
    connectivity: string;
    labArea: { id: string };
    maintenanceOwner: string;
    positionX: number;
    positionY: number;
    lastHeartbeatAt: string;
    dispatchBlocked?: boolean;
    blockReason?: string;
  }> = [
    { code: 'AMR-01', name: '送料移动机器人 1 号', type: 'MOBILE_ROBOT', model: 'AgileX Scout Mini', status: 'OCCUPIED', connectivity: 'ONLINE', labArea: areaA, maintenanceOwner: '李现场', positionX: 170, positionY: 190, lastHeartbeatAt: '2026-12-22T10:42:30' },
    { code: 'AMR-02', name: '送料移动机器人 2 号', type: 'MOBILE_ROBOT', model: 'AgileX Scout Mini', status: 'OCCUPIED', connectivity: 'LOST', labArea: areaA, maintenanceOwner: '李现场', positionX: 250, positionY: 470, lastHeartbeatAt: '2026-12-22T09:04:45', dispatchBlocked: true, blockReason: 'LOST' },
    { code: 'ARM-01', name: '抓取机械臂 1 号', type: 'ROBOT_ARM', model: 'UR5e', status: 'OCCUPIED', connectivity: 'ONLINE', labArea: areaA, maintenanceOwner: '李现场', positionX: 500, positionY: 170, lastHeartbeatAt: '2026-12-22T10:42:25' },
    { code: 'ARM-02', name: '抓取机械臂 2 号', type: 'ROBOT_ARM', model: 'UR5e', status: 'OCCUPIED', connectivity: 'ONLINE', labArea: areaA, maintenanceOwner: '李现场', positionX: 500, positionY: 450, lastHeartbeatAt: '2026-12-22T09:04:50', dispatchBlocked: true, blockReason: 'INTERRUPTED' },
    { code: 'CAM-01', name: '复核相机 1 号', type: 'CAMERA', model: 'Intel RealSense D435i', status: 'AVAILABLE', connectivity: 'ONLINE', labArea: areaA, maintenanceOwner: '李现场', positionX: 790, positionY: 190, lastHeartbeatAt: '2026-12-22T10:42:20' },
    { code: 'CAM-02', name: '复核相机 2 号', type: 'CAMERA', model: 'Intel RealSense D435i', status: 'OCCUPIED', connectivity: 'ONLINE', labArea: areaA, maintenanceOwner: '李现场', positionX: 790, positionY: 450, lastHeartbeatAt: '2026-12-22T10:42:18' },
    { code: 'AMR-03', name: '移动操作机器人 1 号', type: 'MOBILE_ROBOT', model: 'Hello Robot Stretch', status: 'OCCUPIED', connectivity: 'ONLINE', labArea: areaB, maintenanceOwner: '李现场', positionX: 160, positionY: 150, lastHeartbeatAt: '2026-12-22T10:42:15' },
    { code: 'ARM-03', name: '移动机械臂 1 号', type: 'ROBOT_ARM', model: 'Kinova Gen3', status: 'OCCUPIED', connectivity: 'ONLINE', labArea: areaB, maintenanceOwner: '李现场', positionX: 480, positionY: 140, lastHeartbeatAt: '2026-12-22T10:42:10' },
    { code: 'CAM-03', name: '移动操作相机 1 号', type: 'CAMERA', model: 'Intel RealSense D405', status: 'MAINTENANCE', connectivity: 'OFFLINE', labArea: areaB, maintenanceOwner: '李现场', positionX: 780, positionY: 150, lastHeartbeatAt: '2026-12-22T08:05:00', dispatchBlocked: true, blockReason: 'MAINTENANCE' },
    { code: 'AMR-04', name: '备用移动机器人', type: 'MOBILE_ROBOT', model: 'AgileX Scout Mini', status: 'DISABLED', connectivity: 'OFFLINE', labArea: areaB, maintenanceOwner: '王运营', positionX: 160, positionY: 540, lastHeartbeatAt: '2026-12-19T17:28:00', dispatchBlocked: true, blockReason: 'DISABLED' },
  ];

  const deviceIdByCode: Record<string, string> = {};
  const deviceNameByCode: Record<string, string> = {};
  for (const spec of deviceSpecs) {
    const device = await prisma.device.create({
      data: {
        code: spec.code,
        name: spec.name,
        type: spec.type,
        model: spec.model,
        status: spec.status,
        connectivity: spec.connectivity,
        labAreaId: spec.labArea.id,
        maintenanceOwner: spec.maintenanceOwner,
        positionX: spec.positionX,
        positionY: spec.positionY,
        lastHeartbeatAt: C(spec.lastHeartbeatAt),
        dispatchBlocked: spec.dispatchBlocked ?? false,
        blockReason: spec.blockReason ?? null,
        createdAt: C('2026-12-16T09:00:00'),
      },
    });
    deviceIdByCode[spec.code] = device.id;
    deviceNameByCode[spec.code] = device.name;

    const caps = DEVICE_TYPE_META[spec.type].defaultCapabilities;
    for (const cap of caps) {
      await prisma.deviceCapability.create({
        data: { deviceId: device.id, code: cap.code, name: cap.name, params: {} },
      });
    }
  }

  const stationSpecs: Array<{
    code: string;
    name: string;
    labArea: { id: string };
    status: string;
    x: number;
    y: number;
    width: number;
    height: number;
    description: string;
    holdReason?: string;
  }> = [
    { code: 'ST-A1', name: '抓取工位', labArea: areaA, status: 'OCCUPIED', x: 420, y: 90, width: 180, height: 140, description: 'A 区标准抓取工位，配合 ARM-01 / CAM-01 使用' },
    { code: 'ST-A2', name: '复核工位', labArea: areaA, status: 'HELD', x: 700, y: 110, width: 180, height: 140, description: 'A 区复核工位，当前因 AMR-02 失联保留占用待核实', holdReason: 'INTERRUPTED_LOST' },
    { code: 'ST-A3', name: '装配工位', labArea: areaA, status: 'OCCUPIED', x: 420, y: 390, width: 180, height: 140, description: 'A 区装配/视觉复核备用工位' },
    { code: 'ST-B1', name: 'B 区抓取工位', labArea: areaB, status: 'OCCUPIED', x: 430, y: 320, width: 200, height: 160, description: 'B 区移动操作抓取工位' },
    { code: 'ST-B2', name: 'B 区校准工位', labArea: areaB, status: 'MAINTENANCE', x: 700, y: 460, width: 180, height: 140, description: '相机标定/校准工位，维护中' },
    { code: 'ST-B3', name: 'B 区复核工位', labArea: areaB, status: 'FREE', x: 650, y: 300, width: 180, height: 140, description: 'B 区补充复核工位，空闲' },
  ];
  const stationIdByCode: Record<string, string> = {};
  const stationNameByCode: Record<string, string> = {};
  for (const spec of stationSpecs) {
    const station = await prisma.station.create({
      data: {
        code: spec.code,
        name: spec.name,
        labAreaId: spec.labArea.id,
        status: spec.status,
        x: spec.x,
        y: spec.y,
        width: spec.width,
        height: spec.height,
        holdReason: spec.holdReason ?? null,
        description: spec.description,
        createdAt: C('2026-12-16T09:20:00'),
      },
    });
    stationIdByCode[spec.code] = station.id;
    stationNameByCode[spec.code] = station.name;
  }

  const regionSpecs: Array<{
    code: string;
    name: string;
    labArea: { id: string };
    status: string;
    x: number;
    y: number;
    width: number;
    height: number;
    capacity: number;
    occupantCount: number;
    description: string;
    holdReason?: string;
  }> = [
    { code: 'SR-A1', name: '送料交接区', labArea: areaA, status: 'OCCUPIED', x: 80, y: 70, width: 200, height: 120, capacity: 1, occupantCount: 1, description: '移动机器人送料与样件交接区域' },
    { code: 'SR-A2', name: '共享通道', labArea: areaA, status: 'OCCUPIED', x: 330, y: 250, width: 150, height: 150, capacity: 1, occupantCount: 1, description: 'A 区设备通行共享通道' },
    { code: 'SR-A3', name: '复核共享区', labArea: areaA, status: 'HELD', x: 700, y: 360, width: 180, height: 140, capacity: 1, occupantCount: 1, description: '复核样件暂存区，当前保留占用待核实', holdReason: 'INTERRUPTED_LOST' },
    { code: 'SR-B1', name: 'B 区交接区', labArea: areaB, status: 'OCCUPIED', x: 90, y: 330, width: 220, height: 130, capacity: 1, occupantCount: 1, description: 'B 区移动操作送料交接区域' },
    { code: 'SR-B2', name: 'B 区暂存区', labArea: areaB, status: 'FREE', x: 700, y: 80, width: 200, height: 130, capacity: 2, occupantCount: 0, description: 'B 区样件暂存区，容量 2' },
  ];
  const regionIdByCode: Record<string, string> = {};
  const regionNameByCode: Record<string, string> = {};
  for (const spec of regionSpecs) {
    const region = await prisma.sharedRegion.create({
      data: {
        code: spec.code,
        name: spec.name,
        labAreaId: spec.labArea.id,
        status: spec.status,
        x: spec.x,
        y: spec.y,
        width: spec.width,
        height: spec.height,
        capacity: spec.capacity,
        // B-06 Phase 3：occupantCount/currentRunIds 为废弃派生缓存，seed 不再写入
        occupantCount: 0,
        holdReason: spec.holdReason ?? null,
        description: spec.description,
        createdAt: C('2026-12-16T09:30:00'),
      },
    });
    regionIdByCode[spec.code] = region.id;
    regionNameByCode[spec.code] = region.name;
  }

  const mnt1 = await prisma.maintenanceRecord.create({
    data: {
      code: 'MNT-20261222-0001',
      resourceType: 'DEVICE',
      resourceId: deviceIdByCode['CAM-03']!,
      resourceName: '移动操作相机 1 号',
      type: 'MAINTENANCE',
      reason: '镜头标定与固件升级（B 区相机 CAM-03）',
      status: 'IN_PROGRESS',
      plannedStartAt: C('2026-12-22T08:00:00'),
      actualStartAt: C('2026-12-22T08:05:00'),
      affectsDispatch: true,
      ownerId: users.field!.id,
      ownerName: '李现场',
      createdAt: C('2026-12-21T17:05:00'),
    },
  });
  await prisma.maintenanceRecord.create({
    data: {
      code: 'MNT-20261219-0001',
      resourceType: 'DEVICE',
      resourceId: deviceIdByCode['AMR-04']!,
      resourceName: '备用移动机器人',
      type: 'DISABLE',
      reason: '电池组老化，按停用流程退出（待更换电池后重新启用）',
      status: 'COMPLETED',
      plannedStartAt: C('2026-12-19T16:00:00'),
      actualStartAt: C('2026-12-19T16:10:00'),
      actualEndAt: C('2026-12-19T17:30:00'),
      affectsDispatch: true,
      ownerId: users.operator!.id,
      ownerName: '王运营',
      createdAt: C('2026-12-19T15:50:00'),
    },
  });

  /* ======================= 4. 算法版本 ======================= */

  console.log('[seed] 写入算法版本、样件、场景与评测规则…');
  const alg1 = await prisma.algorithmVersion.create({
    data: {
      code: 'ALG-001',
      name: '抓取策略',
      version: '1.2.0',
      framework: 'PyTorch 2.4',
      status: 'APPROVED',
      description: '基于视觉定位的抓取策略，支持标准/异形/反光样件；v1.2.0 优化夹爪闭合时序与到位检测。',
      evaluationBasis: '虚拟评测 24 次运行成功率 92.5%（2026-12-17）；评测报告与失败明细已归档；现场复核 3 次通过。',
      approvalScope: '全部实验区（A 区 · 抓取与复核实验区、B 区 · 移动操作实验区）；用途：实机复核。',
      projectId: project.id,
      submittedById: users.researcher!.id,
      submittedAt: C('2026-12-18T08:00:00'),
      approvedById: users.operator!.id,
      approvedAt: C('2026-12-18T08:40:00'),
      reviewComment: '评测依据充分，适用范围覆盖两个实验区，同意批准用于实机复核。',
      createdAt: C('2026-12-18T07:50:00'),
    },
  });
  const alg2 = await prisma.algorithmVersion.create({
    data: {
      code: 'ALG-002',
      name: '抓取策略',
      version: '1.3.0',
      framework: 'PyTorch 2.4',
      status: 'PENDING_REVIEW',
      description: '增加反光样件与遮挡场景的抓取策略；对比评测部分失败，提交运营审核。',
      evaluationBasis: '对比评测 BATCH-20261220-0001：8 次运行 6 成功 2 失败（样件滑落、定位超时），成功率 75%；遮挡场景评测 BATCH-20261222-0001 进行中。',
      approvalScope: null,
      projectId: project.id,
      submittedById: users.researcher!.id,
      submittedAt: C('2026-12-22T09:20:00'),
      createdAt: C('2026-12-22T09:15:00'),
    },
  });
  const alg3 = await prisma.algorithmVersion.create({
    data: {
      code: 'ALG-003',
      name: '视觉复核模型',
      version: '0.9.1',
      framework: 'PyTorch 2.4 + ONNX Runtime',
      status: 'APPROVED',
      description: '视觉复核分类模型，用于标准样件与反光样件的外观复核。',
      evaluationBasis: '回归评测 BATCH-20261218-0001：6 次运行全部成功，复核准确率 100%，误检率 0%。',
      approvalScope: 'A 区 · 抓取与复核实验区；用途：视觉复核。',
      projectId: project.id,
      submittedById: users.researcher!.id,
      submittedAt: C('2026-12-19T08:00:00'),
      approvedById: users.operator!.id,
      approvedAt: C('2026-12-19T08:30:00'),
      reviewComment: '回归评测全部通过，批准在 A 区视觉复核场景使用。',
      createdAt: C('2026-12-19T07:50:00'),
    },
  });
  const alg4 = await prisma.algorithmVersion.create({
    data: {
      code: 'ALG-004',
      name: '抓取策略',
      version: '1.1.0',
      framework: 'PyTorch 2.3',
      status: 'RETIRED',
      description: '旧版抓取策略；因夹爪闭合时序缺陷已被 v1.2.0 替代，历史运行保留关联。',
      evaluationBasis: '历史虚拟评测 20 次运行成功率 85%；经现场复核确认稳定性不足，已停用。',
      approvalScope: '全部实验区；用途：实机复核。',
      projectId: project.id,
      submittedById: users.researcher!.id,
      submittedAt: C('2026-11-20T10:00:00'),
      approvedById: users.operator!.id,
      approvedAt: C('2026-11-21T09:00:00'),
      reviewComment: '已停用，历史运行与批次保留关联。',
      createdAt: C('2026-11-20T09:50:00'),
    },
  });
  const alg5 = await prisma.algorithmVersion.create({
    data: {
      code: 'ALG-005',
      name: '新算法',
      version: '2.0.0',
      framework: 'PyTorch 2.5',
      status: 'DRAFT',
      description: '下一代抓取+复核一体化算法草稿，尚未提交审核。',
      evaluationBasis: '虚拟评测批次 BATCH-20261222-0002 排队中，尚无评测结果。',
      approvalScope: null,
      projectId: project.id,
      submittedById: users.researcher!.id,
      submittedAt: C('2026-12-22T10:45:00'),
      createdAt: C('2026-12-22T10:44:00'),
    },
  });

  /* ======================= 5. 模板 / 流程版本 ======================= */

  const stdV10: FlowStep[] = [
    { order: 1, code: 'FEED', name: '送料', description: '移动机器人将样件送至送料交接区', requiredConfirmation: false },
    { order: 2, code: 'GRASP', name: '抓取', description: '机械臂抓取样件', requiredConfirmation: false },
    { order: 3, code: 'VISUAL_REVIEW', name: '相机复核', description: '相机采集并复核样件', requiredConfirmation: false },
    { order: 4, code: 'ARCHIVE', name: '归档', description: '归档实验资料与结果', requiredConfirmation: false },
  ];
  const stdV12: FlowStep[] = [
    { order: 1, code: 'FEED', name: '送料', description: '移动机器人将样件送至送料交接区 SR-A1', requiredConfirmation: false },
    { order: 2, code: 'HANDOVER_CONFIRM', name: '样件交接确认', description: '现场人员确认样件已交接至抓取工位', requiredConfirmation: true },
    { order: 3, code: 'GRASP', name: '抓取', description: '机械臂按算法执行抓取并反馈结果', requiredConfirmation: false },
    { order: 4, code: 'VISUAL_REVIEW', name: '相机复核', description: '相机采集图像并完成视觉复核', requiredConfirmation: false },
    { order: 5, code: 'ARCHIVE', name: '归档', description: '归档实验资料与结果，确认记录完整', requiredConfirmation: false },
  ];
  const evalSteps: FlowStep[] = [
    { order: 1, code: 'PREPARE', name: '样件准备', description: '样件就位并由现场确认', requiredConfirmation: true },
    { order: 2, code: 'GRASP', name: '抓取', description: '机械臂执行第 1 次抓取', requiredConfirmation: false },
    { order: 3, code: 'REPEAT_GRASP', name: '重复抓取', description: '机械臂执行第 2 次重复抓取，验证稳定性', requiredConfirmation: false },
    { order: 4, code: 'RESULT_RECORD', name: '结果记录', description: '记录抓取成功率与耗时并归档', requiredConfirmation: false },
  ];
  const visualSteps: FlowStep[] = [
    { order: 1, code: 'LOAD', name: '样件上料', description: '样件上料至复核工位', requiredConfirmation: false },
    { order: 2, code: 'CAMERA_REVIEW', name: '相机复核', description: '相机采集图像并完成视觉复核，需现场确认', requiredConfirmation: true },
    { order: 3, code: 'RESULT_ARCHIVE', name: '结果归档', description: '归档复核图像、日志与结论', requiredConfirmation: false },
  ];

  const tpl1 = await prisma.experimentTemplate.create({
    data: {
      code: 'TPL-001',
      name: '送料-抓取-复核标准流程',
      description: '标准五步流程：送料 → 样件交接确认 → 抓取 → 相机复核 → 归档；用于常规抓取与复核实验。',
      category: 'STANDARD',
      status: 'ACTIVE',
      projectId: project.id,
      createdAt: C('2026-12-10T09:00:00'),
    },
  });
  const tpl2 = await prisma.experimentTemplate.create({
    data: {
      code: 'TPL-002',
      name: '抓取稳定性对比评测',
      description: '用于对比不同算法版本抓取稳定性的流程：样件准备 → 抓取 → 重复抓取 → 结果记录。',
      category: 'EVALUATION',
      status: 'ACTIVE',
      projectId: project.id,
      createdAt: C('2026-12-12T09:00:00'),
    },
  });
  const tpl3 = await prisma.experimentTemplate.create({
    data: {
      code: 'TPL-003',
      name: '视觉复核专项流程',
      description: '面向反光/遮挡样件的视觉复核流程：样件上料 → 相机复核 → 结果归档。',
      category: 'VISUAL',
      status: 'ACTIVE',
      projectId: project.id,
      createdAt: C('2026-12-14T09:00:00'),
    },
  });

  const fv1 = await prisma.flowVersion.create({
    data: {
      code: 'FV-001',
      templateId: tpl1.id,
      version: '1.0',
      name: '标准流程 v1.0',
      description: '初版标准流程（4 步，无交接确认）；已被 v1.2 替代，仅历史追溯。',
      status: 'RETIRED',
      steps: stdV10,
      definition: { schema_version: '1.0', steps: stdV10 },
      publishedAt: C('2026-11-15T10:00:00'),
      createdBy: '陈研发',
      createdAt: C('2026-11-14T09:00:00'),
    },
  });
  const fv2 = await prisma.flowVersion.create({
    data: {
      code: 'FV-002',
      templateId: tpl1.id,
      version: '1.2',
      name: '标准流程 v1.2',
      description: '现行标准流程：增加「样件交接确认」人工确认步骤（5 步）。',
      status: 'PUBLISHED',
      steps: stdV12,
      definition: { schema_version: '1.0', steps: stdV12 },
      previousVersionId: fv1.id,
      publishedAt: C('2026-12-17T10:00:00'),
      createdBy: '陈研发',
      createdAt: C('2026-12-16T14:00:00'),
    },
  });
  await prisma.experimentTemplate.update({ where: { id: tpl1.id }, data: { currentFlowVersionId: fv2.id } });

  const fv3 = await prisma.flowVersion.create({
    data: {
      code: 'FV-003',
      templateId: tpl2.id,
      version: '1.1',
      name: '对比评测流程 v1.1',
      description: '抓取稳定性对比评测流程（4 步，含样件准备人工确认与重复抓取）。',
      status: 'PUBLISHED',
      steps: evalSteps,
      definition: { schema_version: '1.0', steps: evalSteps },
      publishedAt: C('2026-12-16T15:00:00'),
      createdBy: '陈研发',
      createdAt: C('2026-12-15T14:00:00'),
    },
  });
  await prisma.experimentTemplate.update({ where: { id: tpl2.id }, data: { currentFlowVersionId: fv3.id } });

  const fv4 = await prisma.flowVersion.create({
    data: {
      code: 'FV-004',
      templateId: tpl3.id,
      version: '1.0',
      name: '视觉复核流程 v1.0',
      description: '视觉复核专项流程（3 步，相机复核需现场确认）。',
      status: 'PUBLISHED',
      steps: visualSteps,
      definition: { schema_version: '1.0', steps: visualSteps },
      publishedAt: C('2026-12-17T11:00:00'),
      createdBy: '陈研发',
      createdAt: C('2026-12-16T16:00:00'),
    },
  });
  await prisma.experimentTemplate.update({ where: { id: tpl3.id }, data: { currentFlowVersionId: fv4.id } });

  const stepsByFlowVersionId: Record<string, FlowStep[]> = {
    [fv1.id]: stdV10,
    [fv2.id]: stdV12,
    [fv3.id]: evalSteps,
    [fv4.id]: visualSteps,
  };

  /* ======================= 6. 样件 / 场景 / 评测规则 ======================= */

  const smp1 = await prisma.sample.create({
    data: {
      code: 'SMP-001',
      name: '标准样件',
      type: '标准件',
      description: '50mm 标准方块样件，用于常规抓取与复核实验。',
      attributes: { size_mm: 50, material: 'ABS', batch: 'B01', color: 'red' },
      projectId: project.id,
      status: 'AVAILABLE',
      createdAt: C('2026-12-10T10:00:00'),
    },
  });
  const smp2 = await prisma.sample.create({
    data: {
      code: 'SMP-002',
      name: '异形样件',
      type: '异形件',
      description: '曲面异形样件，用于抓取稳定性对比与异常核实。',
      attributes: { size_mm: 65, material: 'PLA', batch: 'B02', shape: 'curved' },
      projectId: project.id,
      status: 'AVAILABLE',
      createdAt: C('2026-12-10T10:05:00'),
    },
  });
  const smp3 = await prisma.sample.create({
    data: {
      code: 'SMP-003',
      name: '反光样件',
      type: '反光件',
      description: '高反光表面样件，用于视觉复核专项实验。',
      attributes: { size_mm: 55, material: '铝+镜面涂层', batch: 'B03', reflective: true },
      projectId: project.id,
      status: 'AVAILABLE',
      createdAt: C('2026-12-10T10:10:00'),
    },
  });
  const smp4 = await prisma.sample.create({
    data: {
      code: 'SMP-004',
      name: '柔性样件',
      type: '柔性件',
      description: '柔性易变形样件，用于移动操作实验区抓取验证。',
      attributes: { size_mm: 70, material: '硅胶', batch: 'B04', flexible: true },
      projectId: project.id,
      status: 'AVAILABLE',
      createdAt: C('2026-12-10T10:15:00'),
    },
  });

  const scn1 = await prisma.scenario.create({
    data: {
      code: 'SCN-001',
      name: '标准送料抓取',
      description: '标准光照、标准送料位姿下的抓取场景。',
      definition: { schema_version: '1.0', lighting: 'A', pick_pose: 'standard', seed: 42 },
      projectId: project.id,
      status: 'ACTIVE',
      createdAt: C('2026-12-10T11:00:00'),
    },
  });
  const scn2 = await prisma.scenario.create({
    data: {
      code: 'SCN-002',
      name: '遮挡复核',
      description: '相机视野部分遮挡（约 30%）下的复核场景。',
      definition: { schema_version: '1.0', occlusion: '30%', lighting: 'B', seed: 43 },
      projectId: project.id,
      status: 'ACTIVE',
      createdAt: C('2026-12-10T11:05:00'),
    },
  });
  const scn3 = await prisma.scenario.create({
    data: {
      code: 'SCN-003',
      name: '多目标分拣',
      description: '多目标同场分拣场景（3 个目标）。',
      definition: { schema_version: '1.0', targets: 3, lighting: 'A', seed: 44 },
      projectId: project.id,
      status: 'ACTIVE',
      createdAt: C('2026-12-10T11:10:00'),
    },
  });

  const rule1 = await prisma.evaluationRule.create({
    data: {
      code: 'EVAL-001',
      name: '抓取评测规则 v1',
      description: '抓取成功率 ≥ 90% 且平均耗时 ≤ 5s 判为通过。',
      projectId: project.id,
      version: 'v1',
      metrics: [
        { key: 'success_rate', name: '成功率', unit: '%' },
        { key: 'duration_ms', name: '平均耗时', unit: 'ms' },
      ],
      passConditions: { successRate: 0.9, maxAvgDurationMs: 5000 },
      scoringFormula: 'weighted_sum(success_rate * 0.8 + duration_score * 0.2)',
      status: 'ACTIVE',
      submittedBy: '陈研发',
      approvedBy: '王运营',
      approvedAt: C('2026-12-17T09:00:00'),
      createdAt: C('2026-12-16T09:00:00'),
    },
  });
  const rule2 = await prisma.evaluationRule.create({
    data: {
      code: 'EVAL-002',
      name: '复核评测规则 v1',
      description: '复核准确率 ≥ 98% 且无漏检判为通过。',
      projectId: project.id,
      version: 'v1',
      metrics: [{ key: 'accuracy', name: '复核准确率', unit: '%' }],
      passConditions: { accuracy: 0.98, missedDetection: 0 },
      scoringFormula: 'accuracy',
      status: 'ACTIVE',
      submittedBy: '陈研发',
      approvedBy: '王运营',
      approvedAt: C('2026-12-17T09:10:00'),
      createdAt: C('2026-12-16T09:10:00'),
    },
  });

  /* ======================= 7. 实验申请（12 条） ======================= */

  console.log('[seed] 写入实验申请与运行记录…');

  const createApp = async (input: AppInput) => {
    const app = await prisma.experimentApplication.create({
      data: {
        code: nextNo('EXP', dayKey(input.createdAt)),
        name: input.name,
        status: input.status,
        priority: input.priority,
        cancelType: input.cancelType ?? null,
        cancelReason: input.cancelReason ?? null,
        cancelRequestedAt: input.cancelRequestedAt ? C(input.cancelRequestedAt) : null,
        note: input.note ?? null,
        plannedStartAt: input.plannedStartAt ? C(input.plannedStartAt) : null,
        waitReasonCode: input.waitReasonCode ?? null,
        waitReasonDetail: input.waitReasonDetail ?? null,
        projectId: project.id,
        labAreaId: input.labArea.id,
        templateId: input.template.id,
        flowVersionId: input.flow.id,
        algorithmVersionId: input.algo.id,
        sampleId: input.sample.id,
        applicantId: input.applicant.id,
        configSnapshot: {
          schema_version: '1.0',
          project: project.code,
          labArea: input.labArea.code,
          template: input.template.id,
          flowVersion: input.flow.version,
          algorithmVersion: `${input.algo.name} v${input.algo.version}`,
          sample: input.sample.code,
          priority: input.priority,
          plannedStartAt: input.plannedStartAt ?? null,
        },
        statusUpdatedAt: input.statusUpdatedAt ? C(input.statusUpdatedAt) : null,
        createdAt: C(input.createdAt),
        updatedAt: C(input.updatedAt),
      },
    });
    return app;
  };

  const addQueue = async (
    app: { id: string; priority: string; createdAt: Date; updatedAt: Date },
    input: { status: string; waitReasonCode?: string; waitReasonDetail?: string; enqueuedAt?: string | Date; updatedAt?: string | Date },
  ) => {
    await prisma.queueEntry.create({
      data: {
        applicationId: app.id,
        priority: app.priority,
        status: input.status,
        waitReasonCode: input.waitReasonCode ?? null,
        waitReasonDetail: input.waitReasonDetail ?? null,
        enqueuedAt: C(input.enqueuedAt ?? app.createdAt),
        createdAt: C(input.enqueuedAt ?? app.createdAt),
        updatedAt: C(input.updatedAt ?? app.updatedAt),
      },
    });
  };

  type RunInput = {
    startedAt: string;
    endedAt?: string;
    lastEventAt?: string;
    lastEventReceivedAt?: string;
    archiveStatus?: string;
    dataCompleteness?: number;
    resultSummary?: Prisma.InputJsonValue;
  };

  // 运行状态由申请状态决定（RUN/INTERRUPTED/COMPLETED/CANCELLING/FAILED）
  const appStatusByRun = new Map<string, string>();

  const createRun = async (app: { id: string; labAreaId: string; flowVersionId: string; algorithmVersionId: string }, input: RunInput) => {
    const run = await prisma.experimentRun.create({
      data: {
        runNo: nextNo('RUN', dayKey(input.startedAt)),
        applicationId: app.id,
        labAreaId: app.labAreaId,
        flowVersionId: app.flowVersionId,
        algorithmVersionId: app.algorithmVersionId,
        status: appStatusByRun.get(app.id) ?? 'RUNNING',
        startedAt: C(input.startedAt),
        endedAt: input.endedAt ? C(input.endedAt) : null,
        lastEventAt: input.lastEventAt ? C(input.lastEventAt) : null,
        lastEventReceivedAt: input.lastEventReceivedAt ? C(input.lastEventReceivedAt) : null,
        archiveStatus: input.archiveStatus ?? 'NOT_ARCHIVED',
        dataCompleteness: input.dataCompleteness ?? null,
        resultSummary: input.resultSummary ?? undefined,
        configSnapshot: {
          schema_version: '1.0',
          flowVersionId: app.flowVersionId,
          algorithmVersionId: app.algorithmVersionId,
          frozenAt: input.startedAt,
        },
        createdAt: C(input.startedAt),
      },
    });
    return run;
  };

  const addSteps = async (
    run: { id: string; flowVersionId: string },
    overrides: Record<
      number,
      {
        status?: string;
        startedAt?: string | Date;
        endedAt?: string | Date;
        result?: string;
        deviceCode?: string;
        handover?: { by: string; at: string; result: string };
      }
    >,
  ) => {
    const flowSteps = stepsByFlowVersionId[run.flowVersionId] ?? [];
    const stepIds: Record<number, string> = {};
    for (const step of flowSteps) {
      const o = overrides[step.order] ?? {};
      const row = await prisma.stepRecord.create({
        data: {
          runId: run.id,
          order: step.order,
          code: step.code,
          name: step.name,
          description: step.description ?? null,
          status: o.status ?? 'PENDING',
          requiredConfirmation: step.requiredConfirmation,
          startedAt: o.startedAt ? C(o.startedAt) : null,
          endedAt: o.endedAt ? C(o.endedAt) : null,
          result: o.result ?? null,
          assignedDeviceId: o.deviceCode ? deviceIdByCode[o.deviceCode] : null,
          handoverConfirmedBy: o.handover?.by ?? null,
          handoverConfirmedAt: o.handover?.at ? C(o.handover.at) : null,
          handoverConfirmResult: o.handover?.result ?? null,
          createdAt: C(o.startedAt ?? '2026-12-22T00:00:00'),
          updatedAt: C(o.endedAt ?? o.startedAt ?? '2026-12-22T00:00:00'),
        },
      });
      stepIds[step.order] = row.id;
    }
    return stepIds;
  };

  const addEvents = async (
    run: { id: string; runNo: string },
    items: Array<{ type: string; message: string; at: string; deviceCode?: string; source?: string; payload?: Prisma.InputJsonValue }>,
  ) => {
    let i = 0;
    for (const item of items) {
      i += 1;
      const occurredAt = C(item.at);
      const receivedAt = new Date(occurredAt.getTime() + 1500);
      await prisma.fieldEvent.create({
        data: {
          eventId: `evt-${run.runNo}-${pad(i, 2)}`,
          sourceSystem: item.source ?? 'FCS',
          eventType: item.type,
          message: item.message,
          runId: run.id,
          deviceId: item.deviceCode ? deviceIdByCode[item.deviceCode] : null,
          deviceName: item.deviceCode ? deviceNameByCode[item.deviceCode] : null,
          occurredAt,
          receivedAt,
          payload: item.payload ?? { runNo: run.runNo, eventType: item.type },
          processedStatus: 'PROCESSED',
          createdAt: occurredAt,
        },
      });
    }
  };

  const addDispatchTasks = async (
    run: { id: string },
    stepIds: Record<number, string>,
    items: Array<{
      at: string;
      stepOrder?: number;
      action?: string;
      deviceCode?: string;
      status: string;
      ackStatus?: string;
      verificationRequired?: boolean;
      dispatchedAt?: string;
      stopRequestedAt?: string;
      stopReason?: string;
      stopConfirm?: string;
      updatedAt?: string;
    }>,
  ) => {
    for (const item of items) {
      const day = dayKey(item.at);
      const taskNo = nextNo('DSP', day);
      await prisma.dispatchTask.create({
        data: {
          taskNo,
          runId: run.id,
          stepRecordId: item.stepOrder ? stepIds[item.stepOrder] : null,
          action: item.action ?? 'DISPATCH',
          deviceId: item.deviceCode ? deviceIdByCode[item.deviceCode] : null,
          deviceName: item.deviceCode ? deviceNameByCode[item.deviceCode] : null,
          status: item.status,
          attemptNo: 1,
          dispatchKey: `${taskNo}-a1`,
          commandPayload: { action: item.action ?? 'DISPATCH', stepOrder: item.stepOrder ?? null, runNo: run.id },
          ackStatus: item.ackStatus ?? 'ACKED',
          verificationRequired: item.verificationRequired ?? false,
          dispatchedAt: C(item.dispatchedAt ?? item.at),
          stopRequestedAt: item.stopRequestedAt ? C(item.stopRequestedAt) : null,
          stopReason: item.stopReason ?? null,
          stopConfirm: item.stopConfirm ?? null,
          createdAt: C(item.at),
          updatedAt: C(item.updatedAt ?? item.at),
        },
      });
    }
  };

  const addAssets = async (
    run: { id: string },
    day: string,
    items: Array<{
      name: string;
      assetType: 'IMAGE' | 'LOG' | 'RESULT' | 'REPORT' | 'OTHER';
      fileName: string;
      sizeBytes?: number;
      status?: string;
      missingReasonCode?: string;
      missingSince?: string;
      capturedAt?: string;
      sourceSystem?: string;
    }>,
  ) => {
    for (const item of items) {
      const code = nextNo('AST', dayKey(day));
      const asset = await prisma.experimentAsset.create({
        data: {
          code,
          name: item.name,
          assetType: item.assetType,
          fileName: item.fileName,
          sizeBytes: item.sizeBytes ?? null,
          mimeType: item.assetType === 'IMAGE' ? 'image/jpeg' : item.assetType === 'LOG' ? 'text/plain' : 'application/pdf',
          storageUri: item.status === 'MISSING' ? null : `s3://lab-assets/${dayKey(day)}/${code}_${item.fileName}`,
          checksum: item.status === 'MISSING' ? null : createHash('sha256').update(`${code}:${item.fileName}`).digest('hex'),
          status: item.status ?? 'AVAILABLE',
          missingReasonCode: item.missingReasonCode ?? null,
          missingSince: item.missingSince ? C(item.missingSince) : null,
          requiredForArchive: true,
          classification: 'INTERNAL',
          sourceSystem: item.sourceSystem ?? 'FCS',
          capturedAt: item.capturedAt ? C(item.capturedAt) : null,
          runId: run.id,
          createdAt: C(item.capturedAt ?? `${day}T12:00:00`),
        },
      });
      await prisma.assetLink.create({
        data: {
          assetId: asset.id,
          targetType: 'EXPERIMENT_RUN',
          targetId: run.id,
          linkRole: item.assetType === 'IMAGE' ? 'EVIDENCE' : item.assetType === 'LOG' ? 'LOG' : 'REPORT',
        },
      });
    }
  };

  const addAudit = async (
    actor: Actor,
    action: string,
    entityType: string,
    entityId: string | null,
    summary: string,
    at: string | Date,
    details?: Prisma.InputJsonValue,
  ) => {
    await prisma.auditLog.create({
      data: {
        actorId: actor.id,
        actorName: actor.displayName,
        actorRole: ROLE_META[actor.roleCode].name,
        action,
        entityType,
        entityId,
        summary,
        details: details ?? undefined,
        createdAt: C(at),
      },
    });
  };

  /**
   * 为已完成的种子运行生成真实本地报告文件 + RESULT 资产（CR-11），并回写归档完整率/状态。
   * 报告文件写入 STORAGE_DIR/reports/report-<runNo>.md，sha256/字节数为真实值。
   */
  const finalizeSeedReport = async (
    run: { id: string },
    conclusion: 'PASS' | 'FAILED' | 'CANCELLED',
    at: string,
  ) => {
    const result = await createRunReportAsset(prisma as unknown as Prisma.TransactionClient, {
      runId: run.id,
      conclusion,
      forcedCompletedSteps: [],
      archivedBy: null,
      now: C(at),
    });
    await prisma.experimentRun.update({
      where: { id: run.id },
      data: { archiveStatus: result.archiveStatus, dataCompleteness: result.dataCompleteness },
    });
    return result;
  };

  /* ------------------------------ 12 条申请 ------------------------------ */

  // (1) 12-18 A 区标准流程 COMPLETED（完整闭环 + 基线参考运行）
  const app1 = await createApp({
    name: '标准流程送料-抓取-复核实验（SMP-001）',
    status: 'COMPLETED',
    priority: 'P2',
    labArea: areaA,
    template: tpl1,
    flow: fv2,
    algo: alg1,
    sample: smp1,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-18T09:30:00',
    createdAt: '2026-12-18T09:10:00',
    updatedAt: '2026-12-18T10:08:00',
    statusUpdatedAt: '2026-12-18T10:05:00',
    note: '标准流程首次完整走查，用于 QM-07 基线测量。',
  });
  appStatusByRun.set(app1.id, 'COMPLETED');
  await addQueue(app1, { status: 'CANCELLED', enqueuedAt: '2026-12-18T09:10:00', updatedAt: '2026-12-18T10:08:00' });
  const run1 = await createRun(app1, {
    startedAt: '2026-12-18T09:31:00',
    endedAt: '2026-12-18T10:05:30',
    lastEventAt: '2026-12-18T10:05:00',
    lastEventReceivedAt: '2026-12-18T10:05:02',
    archiveStatus: 'COMPLETE',
    dataCompleteness: 100,
    resultSummary: { conclusion: 'PASS', steps: 5, assets: 4, missingAssets: 0 },
  });
  const run1Steps = await addSteps(run1, {
    1: { status: 'COMPLETED', startedAt: '2026-12-18T09:31:00', endedAt: '2026-12-18T09:37:00', result: '送料到位：AMR-01 将 SMP-001 送至送料交接区 SR-A1', deviceCode: 'AMR-01' },
    2: { status: 'COMPLETED', startedAt: '2026-12-18T09:38:00', endedAt: '2026-12-18T09:45:00', result: '现场确认：样件 SMP-001 已交接至抓取工位 ST-A1', handover: { by: '李现场', at: '2026-12-18T09:45:00', result: 'APPROVED' } },
    3: { status: 'COMPLETED', startedAt: '2026-12-18T09:46:00', endedAt: '2026-12-18T09:55:00', result: '抓取成功：抓取力 12.4N，样件无滑移', deviceCode: 'ARM-01' },
    4: { status: 'COMPLETED', startedAt: '2026-12-18T09:56:00', endedAt: '2026-12-18T10:02:00', result: '复核通过：外观完整，定位偏差 0.8mm，在允许范围内', deviceCode: 'CAM-01' },
    5: { status: 'COMPLETED', startedAt: '2026-12-18T10:03:00', endedAt: '2026-12-18T10:05:00', result: '归档完成：图像 2 份、日志 1 份、报告 1 份已归档' },
  });
  await addEvents(run1, [
    { type: 'FEED_ARRIVED', message: '移动机器人 AMR-01 送料到位（SR-A1）', at: '2026-12-18T09:37:10', deviceCode: 'AMR-01' },
    { type: 'HANDOVER_CONFIRMED', message: '现场确认：样件 SMP-001 已交接至抓取工位 ST-A1', at: '2026-12-18T09:45:00' },
    { type: 'GRASP_COMPLETED', message: '抓取完成：抓取力 12.4N，样件无滑移', at: '2026-12-18T09:55:20', deviceCode: 'ARM-01' },
    { type: 'REVIEW_COMPLETED', message: '视觉复核完成：通过，定位偏差 0.8mm', at: '2026-12-18T10:02:10', deviceCode: 'CAM-01' },
    { type: 'ARCHIVE_COMPLETED', message: '实验资料归档完成，记录完整', at: '2026-12-18T10:05:00' },
  ]);
  await addDispatchTasks(run1, run1Steps, [
    { at: '2026-12-18T09:31:00', stepOrder: 1, deviceCode: 'AMR-01', status: 'COMPLETED' },
    { at: '2026-12-18T09:38:00', stepOrder: 2, status: 'COMPLETED' },
    { at: '2026-12-18T09:46:00', stepOrder: 3, deviceCode: 'ARM-01', status: 'COMPLETED' },
    { at: '2026-12-18T09:56:00', stepOrder: 4, deviceCode: 'CAM-01', status: 'COMPLETED' },
    { at: '2026-12-18T10:03:00', stepOrder: 5, status: 'COMPLETED' },
  ]);
  await addAssets(run1, '2026-12-18', [
    { name: '视觉复核图像 review_001.jpg', assetType: 'IMAGE', fileName: 'review_001.jpg', sizeBytes: 245760, capturedAt: '2026-12-18T10:00:00' },
    { name: '视觉复核图像 review_002.jpg', assetType: 'IMAGE', fileName: 'review_002.jpg', sizeBytes: 198320, capturedAt: '2026-12-18T10:01:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 52480, capturedAt: '2026-12-18T10:05:00' },
  ]);
  await finalizeSeedReport(run1, 'PASS', '2026-12-18T10:05:30');
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app1.id, `提交实验申请 ${app1.code}「${app1.name}」（A 区，P2）`, '2026-12-18T09:10:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app1.id, `排期实验申请 ${app1.code}：资源已锁定，计划 2026-12-18 09:30 开工`, '2026-12-18T09:15:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app1.id, `开工实验申请 ${app1.code}：创建运行 ${run1.runNo}，首步已派发`, '2026-12-18T09:30:00');
  await addAudit(users.operator!, 'experiment.complete', 'ExperimentApplication', app1.id, `完成实验申请 ${app1.code}：5 个步骤全部完成并归档，资料完整`, '2026-12-18T10:05:00');

  // (2) 12-19 A 区视觉复核专项 COMPLETED
  const app2 = await createApp({
    name: '视觉复核专项：反光样件复核实验（SMP-003）',
    status: 'COMPLETED',
    priority: 'P2',
    labArea: areaA,
    template: tpl3,
    flow: fv4,
    algo: alg3,
    sample: smp3,
    applicant: users.researcher!,
    plannedStartAt: '2026-12-19T10:30:00',
    createdAt: '2026-12-19T10:00:00',
    updatedAt: '2026-12-19T11:02:00',
    statusUpdatedAt: '2026-12-19T10:58:00',
    note: '反光样件视觉复核专项验证，评估 v0.9.1 复核准确率。',
  });
  appStatusByRun.set(app2.id, 'COMPLETED');
  await addQueue(app2, { status: 'CANCELLED', enqueuedAt: '2026-12-19T10:00:00', updatedAt: '2026-12-19T11:02:00' });
  const run2 = await createRun(app2, {
    startedAt: '2026-12-19T10:31:00',
    endedAt: '2026-12-19T10:58:20',
    lastEventAt: '2026-12-19T10:58:00',
    lastEventReceivedAt: '2026-12-19T10:58:02',
    archiveStatus: 'COMPLETE',
    dataCompleteness: 100,
    resultSummary: { conclusion: 'PASS', accuracy: 0.97, steps: 3, assets: 4, missingAssets: 0 },
  });
  const run2Steps = await addSteps(run2, {
    1: { status: 'COMPLETED', startedAt: '2026-12-19T10:32:00', endedAt: '2026-12-19T10:38:00', result: '样件上料完成：SMP-003 反光样件已就位', deviceCode: 'AMR-01' },
    2: { status: 'COMPLETED', startedAt: '2026-12-19T10:40:00', endedAt: '2026-12-19T10:52:00', result: '复核通过：反光区域识别正确，置信度 0.97', deviceCode: 'CAM-01', handover: { by: '李现场', at: '2026-12-19T10:52:00', result: 'APPROVED' } },
    3: { status: 'COMPLETED', startedAt: '2026-12-19T10:53:00', endedAt: '2026-12-19T10:58:00', result: '结果归档完成：图像 2 份、日志 1 份、报告 1 份' },
  });
  await addEvents(run2, [
    { type: 'LOAD_COMPLETED', message: '样件上料完成（SMP-003 反光样件）', at: '2026-12-19T10:38:10', deviceCode: 'AMR-01' },
    { type: 'REVIEW_COMPLETED', message: '视觉复核完成：通过，置信度 0.97', at: '2026-12-19T10:52:10', deviceCode: 'CAM-01' },
    { type: 'ARCHIVE_COMPLETED', message: '视觉复核结果归档完成，记录完整', at: '2026-12-19T10:58:00' },
  ]);
  await addDispatchTasks(run2, run2Steps, [
    { at: '2026-12-19T10:32:00', stepOrder: 1, deviceCode: 'AMR-01', status: 'COMPLETED' },
    { at: '2026-12-19T10:40:00', stepOrder: 2, deviceCode: 'CAM-01', status: 'COMPLETED' },
    { at: '2026-12-19T10:53:00', stepOrder: 3, status: 'COMPLETED' },
  ]);
  await addAssets(run2, '2026-12-19', [
    { name: '反光样件复核图像 review_reflective_001.jpg', assetType: 'IMAGE', fileName: 'review_reflective_001.jpg', sizeBytes: 312400, capturedAt: '2026-12-19T10:48:00' },
    { name: '反光样件复核图像 review_reflective_002.jpg', assetType: 'IMAGE', fileName: 'review_reflective_002.jpg', sizeBytes: 288100, capturedAt: '2026-12-19T10:50:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 47120, capturedAt: '2026-12-19T10:58:00' },
  ]);
  await finalizeSeedReport(run2, 'PASS', '2026-12-19T10:58:20');
  await addAudit(users.researcher!, 'experiment.create', 'ExperimentApplication', app2.id, `提交实验申请 ${app2.code}「${app2.name}」（A 区，P2）`, '2026-12-19T10:00:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app2.id, `排期实验申请 ${app2.code}：计划 2026-12-19 10:30 开工`, '2026-12-19T10:10:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app2.id, `开工实验申请 ${app2.code}：创建运行 ${run2.runNo}`, '2026-12-19T10:30:00');
  await addAudit(users.operator!, 'experiment.complete', 'ExperimentApplication', app2.id, `完成实验申请 ${app2.code}：3 个步骤完成，复核通过并归档`, '2026-12-19T10:58:00');

  // (3) 12-20 A 区 FAILED（经 INTERRUPTED 核实后异常结束）
  const app3 = await createApp({
    name: '标准流程抓取异常核实实验（SMP-002）',
    status: 'FAILED',
    priority: 'P1',
    labArea: areaA,
    template: tpl1,
    flow: fv2,
    algo: alg1,
    sample: smp2,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-20T09:10:00',
    createdAt: '2026-12-20T09:00:00',
    updatedAt: '2026-12-20T09:52:00',
    statusUpdatedAt: '2026-12-20T09:50:00',
    note: '异形样件抓取稳定性验证；执行中发生样件滑落，经现场核实后异常结束。',
  });
  appStatusByRun.set(app3.id, 'FAILED');
  await addQueue(app3, { status: 'CANCELLED', enqueuedAt: '2026-12-20T09:00:00', updatedAt: '2026-12-20T09:52:00' });
  const run3 = await createRun(app3, {
    startedAt: '2026-12-20T09:11:00',
    endedAt: '2026-12-20T09:50:00',
    lastEventAt: '2026-12-20T09:47:00',
    lastEventReceivedAt: '2026-12-20T09:47:02',
    archiveStatus: 'INCOMPLETE',
    dataCompleteness: 66.67,
    resultSummary: { conclusion: 'FAILED', failureReason: '样件滑落', verifiedBy: '李现场', failedStep: 'GRASP' },
  });
  const run3Steps = await addSteps(run3, {
    1: { status: 'COMPLETED', startedAt: '2026-12-20T09:12:00', endedAt: '2026-12-20T09:17:00', result: '送料到位：AMR-01 将 SMP-002 送至 SR-A1', deviceCode: 'AMR-01' },
    2: { status: 'COMPLETED', startedAt: '2026-12-20T09:18:00', endedAt: '2026-12-20T09:24:00', result: '交接确认：样件 SMP-002 已交接至 ST-A1', handover: { by: '李现场', at: '2026-12-20T09:24:00', result: 'APPROVED' } },
    3: { status: 'FAILED', startedAt: '2026-12-20T09:25:00', endedAt: '2026-12-20T09:35:00', result: '抓取失败：异形样件滑落，夹爪闭合异常；经现场核实无法继续', deviceCode: 'ARM-01' },
    4: { status: 'CANCELLED', startedAt: '2026-12-20T09:35:00', endedAt: '2026-12-20T09:35:00', result: '因异常结束，相机复核步骤取消' },
    5: { status: 'CANCELLED', startedAt: '2026-12-20T09:35:00', endedAt: '2026-12-20T09:35:00', result: '流程归档步骤取消；异常结束报告由平台生成' },
  });
  await addEvents(run3, [
    { type: 'FEED_ARRIVED', message: '移动机器人 AMR-01 送料到位（SR-A1）', at: '2026-12-20T09:17:10', deviceCode: 'AMR-01' },
    { type: 'HANDOVER_CONFIRMED', message: '现场确认：样件 SMP-002 已交接至抓取工位 ST-A1', at: '2026-12-20T09:24:00' },
    { type: 'STEP_FAILED', message: '抓取失败：样件滑落，夹爪闭合异常', at: '2026-12-20T09:35:20', deviceCode: 'ARM-01' },
    { type: 'ON_SITE_VERIFIED', message: '现场核实：样件滑落，设备无损伤，确认异常结束', at: '2026-12-20T09:47:00', source: 'MANUAL' },
  ]);
  await addDispatchTasks(run3, run3Steps, [
    { at: '2026-12-20T09:12:00', stepOrder: 1, deviceCode: 'AMR-01', status: 'COMPLETED' },
    { at: '2026-12-20T09:18:00', stepOrder: 2, status: 'COMPLETED' },
    { at: '2026-12-20T09:25:00', stepOrder: 3, deviceCode: 'ARM-01', status: 'FAILED', updatedAt: '2026-12-20T09:35:00' },
  ]);
  await addAssets(run3, '2026-12-20', [
    { name: '抓取现场抓拍 image_001.jpg', assetType: 'IMAGE', fileName: 'grasp_fail_001.jpg', status: 'MISSING', missingReasonCode: 'SOURCE_UNAVAILABLE', missingSince: '2026-12-20T09:40:00', capturedAt: '2026-12-20T09:35:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 41200, capturedAt: '2026-12-20T09:50:00' },
  ]);
  const int1 = await prisma.interruptionRecord.create({
    data: {
      code: 'INT-20261220-0001',
      runId: run3.id,
      type: 'STEP_FAILED',
      severity: 'HIGH',
      reason: '抓取失败：异形样件滑落，经现场核实无法继续',
      status: 'RESOLVED',
      startedAt: C('2026-12-20T09:35:20'),
      resolvedAt: C('2026-12-20T09:50:00'),
      handlerId: users.field!.id,
      handlerName: '李现场',
      verifiedAt: C('2026-12-20T09:47:00'),
      verifyResult: { position_ok: true, sample_state: 'DROPPED', can_continue: false, device_damage: false },
      resumeDecision: 'END',
      lastKnownState: { step: 'GRASP', device: 'ARM-01', sample: 'DROPPED', station: 'ST-A1' },
      affectedResources: [
        { type: 'DEVICE', code: 'ARM-01' },
        { type: 'STATION', code: 'ST-A1' },
        { type: 'SHARED_REGION', code: 'SR-A1' },
      ],
      resourceHoldFlag: false,
      createdAt: C('2026-12-20T09:35:20'),
      updatedAt: C('2026-12-20T09:50:00'),
    },
  });
  const alert1 = await prisma.alertRecord.create({
    data: {
      code: 'ALT-20261220-0001',
      level: 'WARNING',
      title: '实验 EXP-20261220-0001 异常结束待核对',
      message: '抓取步骤执行失败（样件滑落），已保留现场占用并等待现场核实；核实后按异常结束处理。',
      status: 'RESOLVED',
      source: 'EXPERIMENT',
      deviceId: deviceIdByCode['ARM-01']!,
      applicationId: app3.id,
      interruptionId: int1.id,
      dedupeKey: 'EXPERIMENT:EXP-20261220-0001:STEP_FAILED',
      occurrenceCount: 1,
      detectedAt: C('2026-12-20T09:36:00'),
      lastOccurredAt: C('2026-12-20T09:36:00'),
      resolvedById: users.operator!.id,
      resolvedByName: '王运营',
      resolvedAt: C('2026-12-20T09:50:00'),
      resolutionNote: '现场核实为样件滑落导致抓取失败，已确认异常结束并归档。',
      createdAt: C('2026-12-20T09:36:00'),
      updatedAt: C('2026-12-20T09:50:00'),
    },
  });
  await finalizeSeedReport(run3, 'FAILED', '2026-12-20T09:50:00');
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app3.id, `提交实验申请 ${app3.code}「${app3.name}」（A 区，P1）`, '2026-12-20T09:00:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app3.id, `排期实验申请 ${app3.code}：计划 2026-12-20 09:10 开工`, '2026-12-20T09:05:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app3.id, `开工实验申请 ${app3.code}：创建运行 ${run3.runNo}`, '2026-12-20T09:10:00');
  await addAudit(users.field!, 'experiment.interrupt', 'ExperimentApplication', app3.id, `标记实验 ${app3.code} 中断：抓取步骤失败（样件滑落），保留现场占用待核实`, '2026-12-20T09:35:20');
  await addAudit(users.field!, 'alert.update', 'AlertRecord', alert1.id, `告警 ${alert1.code} 转为处理中：已接单并开始现场核实`, '2026-12-20T09:40:00');
  await addAudit(users.field!, 'experiment.fail', 'ExperimentApplication', app3.id, `核实后异常结束实验 ${app3.code}：样件滑落不可继续，保留全过程记录`, '2026-12-20T09:50:00');
  await addAudit(users.operator!, 'alert.update', 'AlertRecord', alert1.id, `告警 ${alert1.code} 标记已解决：现场核实为样件滑落，实验已异常结束并归档`, '2026-12-20T09:50:00');

  // (4) 12-21 A 区 CANCELLED（驳回，cancelType=REJECTED）
  const app4 = await createApp({
    name: '抓取稳定性对比评测（SMP-001，排期冲突）',
    status: 'CANCELLED',
    priority: 'P3',
    labArea: areaA,
    template: tpl2,
    flow: fv3,
    algo: alg1,
    sample: smp1,
    applicant: users.researcher!,
    plannedStartAt: '2026-12-21T14:00:00',
    createdAt: '2026-12-21T10:00:00',
    updatedAt: '2026-12-21T10:20:00',
    statusUpdatedAt: '2026-12-21T10:20:00',
    cancelType: 'REJECTED',
    cancelReason: '样件 SMP-001 尚未回收，且 A 区资源冲突；建议改期后重新提交。',
    note: '拟对抓取策略 v1.2.0 做稳定性复核。',
  });
  await addQueue(app4, {
    status: 'CANCELLED',
    waitReasonCode: 'RESOURCE_OCCUPIED',
    waitReasonDetail: 'A 区抓取工位 ST-A1 被占用，等待排期',
    enqueuedAt: '2026-12-21T10:00:00',
    updatedAt: '2026-12-21T10:20:00',
  });
  await addAudit(users.researcher!, 'experiment.create', 'ExperimentApplication', app4.id, `提交实验申请 ${app4.code}「${app4.name}」（A 区，P3）`, '2026-12-21T10:00:00');
  await addAudit(users.operator!, 'experiment.reject', 'ExperimentApplication', app4.id, `驳回实验申请 ${app4.code}：样件未回收且资源冲突，计入已取消（REJECTED）`, '2026-12-21T10:20:00');

  // (5) 12-21 B 区抓取稳定性对比评测 COMPLETED
  const app5 = await createApp({
    name: '抓取稳定性对比评测（SMP-004，B 区）',
    status: 'COMPLETED',
    priority: 'P2',
    labArea: areaB,
    template: tpl2,
    flow: fv3,
    algo: alg1,
    sample: smp4,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-21T14:00:00',
    createdAt: '2026-12-21T13:40:00',
    updatedAt: '2026-12-21T15:12:00',
    statusUpdatedAt: '2026-12-21T15:10:00',
    note: 'B 区抓取稳定性对比评测（v1.2.0 基线），两次抓取均成功。',
  });
  appStatusByRun.set(app5.id, 'COMPLETED');
  await addQueue(app5, { status: 'CANCELLED', enqueuedAt: '2026-12-21T13:40:00', updatedAt: '2026-12-21T15:12:00' });
  const run5 = await createRun(app5, {
    startedAt: '2026-12-21T14:01:00',
    endedAt: '2026-12-21T15:10:20',
    lastEventAt: '2026-12-21T15:10:00',
    lastEventReceivedAt: '2026-12-21T15:10:02',
    archiveStatus: 'COMPLETE',
    dataCompleteness: 100,
    resultSummary: { conclusion: 'PASS', successRate: 100, grasps: 2, steps: 4, assets: 4 },
  });
  const run5Steps = await addSteps(run5, {
    1: { status: 'COMPLETED', startedAt: '2026-12-21T14:02:00', endedAt: '2026-12-21T14:06:00', result: '样件准备完成：SMP-004 柔性样件已就位', deviceCode: 'AMR-03', handover: { by: '李现场', at: '2026-12-21T14:06:00', result: 'APPROVED' } },
    2: { status: 'COMPLETED', startedAt: '2026-12-21T14:07:00', endedAt: '2026-12-21T14:22:00', result: '第 1 次抓取完成：抓取力 9.8N，样件无变形', deviceCode: 'ARM-03' },
    3: { status: 'COMPLETED', startedAt: '2026-12-21T14:24:00', endedAt: '2026-12-21T14:45:00', result: '第 2 次重复抓取完成：抓取力 9.6N，一致性良好', deviceCode: 'ARM-03' },
    4: { status: 'COMPLETED', startedAt: '2026-12-21T14:46:00', endedAt: '2026-12-21T15:10:00', result: '结果记录完成：两次抓取均成功，成功率 100%' },
  });
  await addEvents(run5, [
    { type: 'SAMPLE_PREPARED', message: '样件 SMP-004 准备就绪并完成现场确认', at: '2026-12-21T14:06:10', deviceCode: 'AMR-03' },
    { type: 'GRASP_COMPLETED', message: '第 1 次抓取完成：抓取力 9.8N，样件无变形', at: '2026-12-21T14:22:10', deviceCode: 'ARM-03' },
    { type: 'GRASP_COMPLETED', message: '第 2 次重复抓取完成：抓取力 9.6N，一致性良好', at: '2026-12-21T14:45:10', deviceCode: 'ARM-03' },
    { type: 'ARCHIVE_COMPLETED', message: '结果记录与归档完成', at: '2026-12-21T15:10:00' },
  ]);
  await addDispatchTasks(run5, run5Steps, [
    { at: '2026-12-21T14:02:00', stepOrder: 1, deviceCode: 'AMR-03', status: 'COMPLETED' },
    { at: '2026-12-21T14:07:00', stepOrder: 2, deviceCode: 'ARM-03', status: 'COMPLETED' },
    { at: '2026-12-21T14:24:00', stepOrder: 3, deviceCode: 'ARM-03', status: 'COMPLETED' },
    { at: '2026-12-21T14:46:00', stepOrder: 4, status: 'COMPLETED' },
  ]);
  await addAssets(run5, '2026-12-21', [
    { name: '抓取过程图像 grasp_b_001.jpg', assetType: 'IMAGE', fileName: 'grasp_b_001.jpg', sizeBytes: 264200, capturedAt: '2026-12-21T14:22:00' },
    { name: '重复抓取图像 grasp_b_002.jpg', assetType: 'IMAGE', fileName: 'grasp_b_002.jpg', sizeBytes: 251900, capturedAt: '2026-12-21T14:45:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 57800, capturedAt: '2026-12-21T15:10:00' },
  ]);
  await finalizeSeedReport(run5, 'PASS', '2026-12-21T15:10:20');
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app5.id, `提交实验申请 ${app5.code}「${app5.name}」（B 区，P2）`, '2026-12-21T13:40:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app5.id, `排期实验申请 ${app5.code}：计划 2026-12-21 14:00 开工`, '2026-12-21T13:50:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app5.id, `开工实验申请 ${app5.code}：创建运行 ${run5.runNo}`, '2026-12-21T14:00:00');
  await addAudit(users.operator!, 'experiment.complete', 'ExperimentApplication', app5.id, `完成实验申请 ${app5.code}：4 个步骤完成，两次抓取均成功并归档`, '2026-12-21T15:10:00');

  // (6) 12-22 A 区 INTERRUPTED（AMR-02 失联）
  const app6 = await createApp({
    name: '标准流程抓取中断核实实验（SMP-002）',
    status: 'INTERRUPTED',
    priority: 'P2',
    labArea: areaA,
    template: tpl1,
    flow: fv2,
    algo: alg1,
    sample: smp2,
    applicant: users.researcher!,
    plannedStartAt: '2026-12-22T08:20:00',
    createdAt: '2026-12-22T08:00:00',
    updatedAt: '2026-12-22T09:07:00',
    statusUpdatedAt: '2026-12-22T09:05:00',
    note: '异形样件标准流程复测；执行中 AMR-02 失联，已保留占用等待现场核实。',
  });
  appStatusByRun.set(app6.id, 'INTERRUPTED');
  await addQueue(app6, { status: 'SCHEDULED', enqueuedAt: '2026-12-22T08:00:00', updatedAt: '2026-12-22T08:10:00' });
  const run6 = await createRun(app6, {
    startedAt: '2026-12-22T08:21:00',
    lastEventAt: '2026-12-22T09:05:10',
    lastEventReceivedAt: '2026-12-22T09:05:11',
    archiveStatus: 'NOT_ARCHIVED',
  });
  const run6Steps = await addSteps(run6, {
    1: { status: 'COMPLETED', startedAt: '2026-12-22T08:22:00', endedAt: '2026-12-22T08:28:00', result: '送料到位：AMR-02 将 SMP-002 送至 SR-A1', deviceCode: 'AMR-02' },
    2: { status: 'COMPLETED', startedAt: '2026-12-22T08:30:00', endedAt: '2026-12-22T08:36:00', result: '交接确认：样件 SMP-002 已交接至 ST-A2', handover: { by: '李现场', at: '2026-12-22T08:36:00', result: 'APPROVED' } },
    3: { status: 'WAITING_CONFIRM', startedAt: '2026-12-22T08:40:00', result: '抓取过程中 AMR-02 失联，动作结果待现场核实', deviceCode: 'ARM-02' },
    4: { status: 'PENDING' },
    5: { status: 'PENDING' },
  });
  await addEvents(run6, [
    { type: 'FEED_ARRIVED', message: '移动机器人 AMR-02 送料到位（SR-A1）', at: '2026-12-22T08:28:10', deviceCode: 'AMR-02' },
    { type: 'HANDOVER_CONFIRMED', message: '现场确认：样件 SMP-002 已交接至抓取工位 ST-A2', at: '2026-12-22T08:36:00' },
    { type: 'DEVICE_LOST', message: 'AMR-02 心跳/反馈超时，判定失联', at: '2026-12-22T09:04:45', deviceCode: 'AMR-02' },
    { type: 'FEEDBACK_TIMEOUT', message: '抓取步骤反馈超时，已保留现场占用并触发中断待核对', at: '2026-12-22T09:05:10' },
  ]);
  await addDispatchTasks(run6, run6Steps, [
    { at: '2026-12-22T08:22:00', stepOrder: 1, deviceCode: 'AMR-02', status: 'COMPLETED' },
    { at: '2026-12-22T08:30:00', stepOrder: 2, status: 'COMPLETED' },
    { at: '2026-12-22T08:40:00', stepOrder: 3, deviceCode: 'ARM-02', status: 'DISPATCHED', ackStatus: 'UNKNOWN', verificationRequired: true, updatedAt: '2026-12-22T09:05:00' },
  ]);
  await addAssets(run6, '2026-12-22', [
    { name: '抓取前定位图像 pre_grasp_001.jpg', assetType: 'IMAGE', fileName: 'pre_grasp_001.jpg', sizeBytes: 180224, capturedAt: '2026-12-22T08:41:00' },
    { name: '抓取过程图像 grasp_001.jpg', assetType: 'IMAGE', fileName: 'grasp_001.jpg', status: 'MISSING', missingReasonCode: 'SOURCE_UNAVAILABLE', missingSince: '2026-12-22T09:06:00', capturedAt: '2026-12-22T08:42:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 38912, capturedAt: '2026-12-22T09:05:00' },
  ]);
  const int2 = await prisma.interruptionRecord.create({
    data: {
      code: 'INT-20261222-0001',
      runId: run6.id,
      type: 'LINK_LOST',
      severity: 'HIGH',
      reason: 'AMR-02 心跳丢失，抓取动作结果待现场核实',
      status: 'PENDING_VERIFY',
      startedAt: C('2026-12-22T09:05:00'),
      handlerId: users.field!.id,
      handlerName: '李现场',
      lastKnownState: { device: 'LOST', sample: 'IN_GRASP', station: 'ST-A2', region: 'SR-A3', last_event_at: '2026-12-22T09:04:45+08:00' },
      affectedResources: [
        { type: 'DEVICE', code: 'AMR-02' },
        { type: 'DEVICE', code: 'ARM-02' },
        { type: 'STATION', code: 'ST-A2' },
        { type: 'SHARED_REGION', code: 'SR-A3' },
      ],
      resourceHoldFlag: true,
      createdAt: C('2026-12-22T09:05:00'),
      updatedAt: C('2026-12-22T09:05:00'),
    },
  });
  const alert2 = await prisma.alertRecord.create({
    data: {
      code: 'ALT-20261222-0001',
      level: 'CRITICAL',
      title: '设备失联：AMR-02 心跳超时',
      message: 'AMR-02 于 09:04:45 心跳/反馈超时，已判定失联；实验 EXP-20261222-0001 已中断并保留现场占用，等待现场核实。',
      status: 'OPEN',
      source: 'DEVICE',
      deviceId: deviceIdByCode['AMR-02']!,
      applicationId: app6.id,
      interruptionId: int2.id,
      dedupeKey: 'DEVICE:AMR-02:LINK_LOST',
      occurrenceCount: 1,
      detectedAt: C('2026-12-22T09:05:00'),
      lastOccurredAt: C('2026-12-22T09:05:00'),
      createdAt: C('2026-12-22T09:05:00'),
      updatedAt: C('2026-12-22T09:05:00'),
    },
  });
  const alert3 = await prisma.alertRecord.create({
    data: {
      code: 'ALT-20261222-0002',
      level: 'WARNING',
      title: '实验 EXP-20261222-0001 中断待核对',
      message: '抓取步骤执行中 AMR-02 失联（原因：心跳/反馈超时），当前停留步骤 3「抓取」；已保留 ST-A2 / SR-A3 占用，等待现场核实。',
      status: 'OPEN',
      source: 'EXPERIMENT',
      applicationId: app6.id,
      interruptionId: int2.id,
      dedupeKey: 'EXPERIMENT:EXP-20261222-0001:INTERRUPTED',
      occurrenceCount: 1,
      detectedAt: C('2026-12-22T09:05:05'),
      lastOccurredAt: C('2026-12-22T09:05:05'),
      createdAt: C('2026-12-22T09:05:05'),
      updatedAt: C('2026-12-22T09:05:05'),
    },
  });
  await addAudit(users.researcher!, 'experiment.create', 'ExperimentApplication', app6.id, `提交实验申请 ${app6.code}「${app6.name}」（A 区，P2）`, '2026-12-22T08:00:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app6.id, `排期实验申请 ${app6.code}：计划 2026-12-22 08:20 开工`, '2026-12-22T08:10:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app6.id, `开工实验申请 ${app6.code}：创建运行 ${run6.runNo}，首步派发至 AMR-02`, '2026-12-22T08:20:00');
  await addAudit(users.field!, 'device.update', 'Device', deviceIdByCode['AMR-02']!, '设备 AMR-02 心跳超时置为失联（LOST），阻断新派发并保留占用', '2026-12-22T09:06:00');
  await addAudit(users.field!, 'experiment.interrupt', 'ExperimentApplication', app6.id, `标记实验 ${app6.code} 中断：AMR-02 失联，保留 ST-A2/SR-A3 占用；生成告警 ${alert2.code}、${alert3.code}`, '2026-12-22T09:05:00');

  // (7) 12-22 A 区 RUNNING
  const app7 = await createApp({
    name: '标准流程抓取-复核实验（SMP-001，v1.2.0）',
    status: 'RUNNING',
    priority: 'P1',
    labArea: areaA,
    template: tpl1,
    flow: fv2,
    algo: alg1,
    sample: smp1,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-22T09:50:00',
    createdAt: '2026-12-22T08:30:00',
    updatedAt: '2026-12-22T10:40:00',
    statusUpdatedAt: '2026-12-22T09:49:00',
    note: '优先排期，验证标准流程在 A 区的连续执行与复核。',
  });
  appStatusByRun.set(app7.id, 'RUNNING');
  await addQueue(app7, { status: 'SCHEDULED', enqueuedAt: '2026-12-22T08:30:00', updatedAt: '2026-12-22T09:30:00' });
  const run7 = await createRun(app7, {
    startedAt: '2026-12-22T09:49:00',
    lastEventAt: '2026-12-22T10:02:10',
    lastEventReceivedAt: '2026-12-22T10:02:11',
    archiveStatus: 'NOT_ARCHIVED',
  });
  const run7Steps = await addSteps(run7, {
    1: { status: 'COMPLETED', startedAt: '2026-12-22T09:50:00', endedAt: '2026-12-22T09:55:00', result: '送料到位：AMR-01 将 SMP-001 送至 SR-A1', deviceCode: 'AMR-01' },
    2: { status: 'COMPLETED', startedAt: '2026-12-22T09:56:00', endedAt: '2026-12-22T10:00:00', result: '交接确认：样件 SMP-001 已交接至 ST-A1', handover: { by: '李现场', at: '2026-12-22T10:00:00', result: 'APPROVED' } },
    3: { status: 'RUNNING', startedAt: '2026-12-22T10:02:00', deviceCode: 'ARM-01' },
    4: { status: 'PENDING' },
    5: { status: 'PENDING' },
  });
  await addEvents(run7, [
    { type: 'FEED_ARRIVED', message: '移动机器人 AMR-01 送料到位（SR-A1）', at: '2026-12-22T09:55:10', deviceCode: 'AMR-01' },
    { type: 'HANDOVER_CONFIRMED', message: '现场确认：样件 SMP-001 已交接至抓取工位 ST-A1', at: '2026-12-22T10:00:00' },
    { type: 'STEP_STARTED', message: '抓取步骤开始执行（ARM-01）', at: '2026-12-22T10:02:10', deviceCode: 'ARM-01' },
  ]);
  await addDispatchTasks(run7, run7Steps, [
    { at: '2026-12-22T09:50:00', stepOrder: 1, deviceCode: 'AMR-01', status: 'COMPLETED' },
    { at: '2026-12-22T09:56:00', stepOrder: 2, status: 'COMPLETED' },
    { at: '2026-12-22T10:02:00', stepOrder: 3, deviceCode: 'ARM-01', status: 'RUNNING' },
  ]);
  await addAssets(run7, '2026-12-22', [
    { name: '送料到位图像 feed_001.jpg', assetType: 'IMAGE', fileName: 'feed_001.jpg', sizeBytes: 167936, capturedAt: '2026-12-22T09:55:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 20480, capturedAt: '2026-12-22T10:00:00' },
  ]);
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app7.id, `提交实验申请 ${app7.code}「${app7.name}」（A 区，P1）`, '2026-12-22T08:30:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app7.id, `排期实验申请 ${app7.code}：优先排期，计划 2026-12-22 09:50 开工`, '2026-12-22T09:30:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app7.id, `开工实验申请 ${app7.code}：创建运行 ${run7.runNo}，首步派发至 AMR-01`, '2026-12-22T09:48:00');

  // (8) 12-22 B 区 RUNNING
  const app8 = await createApp({
    name: '标准流程抓取实验（SMP-004 柔性样件，B 区）',
    status: 'RUNNING',
    priority: 'P2',
    labArea: areaB,
    template: tpl1,
    flow: fv2,
    algo: alg1,
    sample: smp4,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-22T09:00:00',
    createdAt: '2026-12-22T08:40:00',
    updatedAt: '2026-12-22T10:40:00',
    statusUpdatedAt: '2026-12-22T09:00:00',
    note: 'B 区移动操作实验区，柔性样件抓取验证。',
  });
  appStatusByRun.set(app8.id, 'RUNNING');
  await addQueue(app8, { status: 'SCHEDULED', enqueuedAt: '2026-12-22T08:40:00', updatedAt: '2026-12-22T08:50:00' });
  const run8 = await createRun(app8, {
    startedAt: '2026-12-22T09:01:00',
    lastEventAt: '2026-12-22T09:10:00',
    lastEventReceivedAt: '2026-12-22T09:10:02',
    archiveStatus: 'NOT_ARCHIVED',
  });
  const run8Steps = await addSteps(run8, {
    1: { status: 'COMPLETED', startedAt: '2026-12-22T09:02:00', endedAt: '2026-12-22T09:08:00', result: '送料到位：AMR-03 将 SMP-004 送至 ST-B1', deviceCode: 'AMR-03' },
    2: { status: 'RUNNING', startedAt: '2026-12-22T09:10:00', deviceCode: 'AMR-03' },
    3: { status: 'PENDING' },
    4: { status: 'PENDING' },
    5: { status: 'PENDING' },
  });
  await addEvents(run8, [
    { type: 'FEED_ARRIVED', message: '移动机器人 AMR-03 送料到位（SR-B1）', at: '2026-12-22T09:08:10', deviceCode: 'AMR-03' },
    { type: 'STEP_STARTED', message: '样件交接确认开始，等待现场人员确认', at: '2026-12-22T09:10:00' },
  ]);
  await addDispatchTasks(run8, run8Steps, [
    { at: '2026-12-22T09:02:00', stepOrder: 1, deviceCode: 'AMR-03', status: 'COMPLETED' },
    { at: '2026-12-22T09:10:00', stepOrder: 2, deviceCode: 'AMR-03', status: 'RUNNING' },
  ]);
  await addAssets(run8, '2026-12-22', [
    { name: '送料到位图像 feed_b_001.jpg', assetType: 'IMAGE', fileName: 'feed_b_001.jpg', sizeBytes: 154112, capturedAt: '2026-12-22T09:08:00' },
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 18432, capturedAt: '2026-12-22T09:10:00' },
  ]);
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app8.id, `提交实验申请 ${app8.code}「${app8.name}」（B 区，P2）`, '2026-12-22T08:40:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app8.id, `排期实验申请 ${app8.code}：计划 2026-12-22 09:00 开工`, '2026-12-22T08:50:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app8.id, `开工实验申请 ${app8.code}：创建运行 ${run8.runNo}，首步派发至 AMR-03`, '2026-12-22T09:00:00');

  // (9) 12-22 B 区 SCHEDULED
  const app9 = await createApp({
    name: '标准流程抓取-复核实验（SMP-001，B 区排期）',
    status: 'SCHEDULED',
    priority: 'P2',
    labArea: areaB,
    template: tpl1,
    flow: fv2,
    algo: alg1,
    sample: smp1,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-22T13:00:00',
    createdAt: '2026-12-22T09:00:00',
    updatedAt: '2026-12-22T09:30:00',
    statusUpdatedAt: '2026-12-22T09:30:00',
    note: 'B 区 13:00 排期，待当前实验完成后开工。',
  });
  await addQueue(app9, { status: 'SCHEDULED', enqueuedAt: '2026-12-22T09:00:00', updatedAt: '2026-12-22T09:30:00' });
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app9.id, `提交实验申请 ${app9.code}「${app9.name}」（B 区，P2）`, '2026-12-22T09:00:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app9.id, `排期实验申请 ${app9.code}：计划 2026-12-22 13:00 开工，已预留 B 区资源`, '2026-12-22T09:30:00');

  // (10) 12-22 A 区 CANCELLING（申请取消，等待现场停止确认）
  const app10 = await createApp({
    name: '视觉复核专项：反光样件复核（SMP-003，取消处理中）',
    status: 'CANCELLING',
    priority: 'P3',
    labArea: areaA,
    template: tpl3,
    flow: fv4,
    algo: alg3,
    sample: smp3,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-22T09:35:00',
    createdAt: '2026-12-22T09:15:00',
    updatedAt: '2026-12-22T09:56:00',
    statusUpdatedAt: '2026-12-22T09:55:00',
    cancelType: 'REQUESTED',
    cancelReason: '实验人员临时调整复核计划，申请取消。',
    cancelRequestedAt: '2026-12-22T09:55:00',
    note: '执行中申请取消，等待现场停止确认。',
  });
  appStatusByRun.set(app10.id, 'CANCELLING');
  await addQueue(app10, { status: 'CANCELLED', enqueuedAt: '2026-12-22T09:15:00', updatedAt: '2026-12-22T09:56:00' });
  const run10 = await createRun(app10, {
    startedAt: '2026-12-22T09:36:00',
    lastEventAt: '2026-12-22T09:55:10',
    lastEventReceivedAt: '2026-12-22T09:55:11',
    archiveStatus: 'NOT_ARCHIVED',
  });
  const run10Steps = await addSteps(run10, {
    1: { status: 'COMPLETED', startedAt: '2026-12-22T09:37:00', endedAt: '2026-12-22T09:43:00', result: '样件上料完成：SMP-003 已就位（人工上料）' },
    2: { status: 'WAITING_CONFIRM', startedAt: '2026-12-22T09:45:00', deviceCode: 'CAM-02', result: '取消待确认：实验人员临时调整复核计划，等待现场停止确认' },
    3: { status: 'PENDING' },
  });
  await addEvents(run10, [
    { type: 'LOAD_COMPLETED', message: '样件上料完成（SMP-003 反光样件）', at: '2026-12-22T09:43:10' },
    { type: 'STEP_STARTED', message: '相机复核步骤开始（CAM-02）', at: '2026-12-22T09:45:00', deviceCode: 'CAM-02' },
    { type: 'CANCEL_REQUESTED', message: '实验人员申请取消；已停止后续派发并发送停止指令，等待现场停止确认', at: '2026-12-22T09:55:10', source: 'PLATFORM' },
  ]);
  await addDispatchTasks(run10, run10Steps, [
    { at: '2026-12-22T09:37:00', stepOrder: 1, status: 'COMPLETED' },
    { at: '2026-12-22T09:45:00', stepOrder: 2, deviceCode: 'CAM-02', status: 'RUNNING', stopRequestedAt: '2026-12-22T09:55:00', stopReason: 'CANCEL', stopConfirm: 'UNCONFIRMED', verificationRequired: true, updatedAt: '2026-12-22T09:55:00' },
    { at: '2026-12-22T09:55:00', stepOrder: 2, action: 'STOP', deviceCode: 'CAM-02', status: 'DISPATCHED', ackStatus: 'UNKNOWN', stopRequestedAt: '2026-12-22T09:55:00', stopReason: 'CANCEL', stopConfirm: 'UNCONFIRMED', verificationRequired: true, updatedAt: '2026-12-22T09:55:00' },
  ]);
  await addAssets(run10, '2026-12-22', [
    { name: '运行日志 run.log', assetType: 'LOG', fileName: 'run.log', sizeBytes: 16384, capturedAt: '2026-12-22T09:55:00' },
    { name: '相机复核图像 review_cancel_001.jpg', assetType: 'IMAGE', fileName: 'review_cancel_001.jpg', status: 'MISSING', missingReasonCode: 'PENDING_COLLECTION', missingSince: '2026-12-22T09:56:00', capturedAt: '2026-12-22T09:46:00' },
  ]);
  const int3 = await prisma.interruptionRecord.create({
    data: {
      code: 'INT-20261222-0002',
      runId: run10.id,
      type: 'CANCEL_PENDING',
      severity: 'MEDIUM',
      reason: '用户申请取消，等待现场停止确认',
      status: 'OPEN',
      startedAt: C('2026-12-22T09:55:00'),
      handlerId: users.field!.id,
      handlerName: '李现场',
      lastKnownState: { phase: 'STOP_PENDING', step: 'CAMERA_REVIEW', device: 'CAM-02', station: 'ST-A3' },
      affectedResources: [
        { type: 'DEVICE', code: 'CAM-02' },
        { type: 'STATION', code: 'ST-A3' },
        { type: 'SHARED_REGION', code: 'SR-A2' },
      ],
      resourceHoldFlag: true,
      createdAt: C('2026-12-22T09:55:00'),
      updatedAt: C('2026-12-22T09:55:00'),
    },
  });
  const alert4 = await prisma.alertRecord.create({
    data: {
      code: 'ALT-20261222-0004',
      level: 'WARNING',
      title: '实验 EXP-20261222-0005 取消处理中，等待现场停止确认',
      message: '实验人员于 09:55 申请取消，当前停留在步骤 2「相机复核」；已发送停止指令，等待现场回填停止确认后确认取消。',
      status: 'IN_PROGRESS',
      source: 'EXPERIMENT',
      deviceId: deviceIdByCode['CAM-02']!,
      applicationId: app10.id,
      interruptionId: int3.id,
      dedupeKey: 'EXPERIMENT:EXP-20261222-0005:CANCEL_PENDING',
      occurrenceCount: 1,
      detectedAt: C('2026-12-22T09:55:10'),
      lastOccurredAt: C('2026-12-22T09:55:10'),
      createdAt: C('2026-12-22T09:55:10'),
      updatedAt: C('2026-12-22T09:56:00'),
    },
  });
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app10.id, `提交实验申请 ${app10.code}「${app10.name}」（A 区，P3）`, '2026-12-22T09:15:00');
  await addAudit(users.operator!, 'experiment.schedule', 'ExperimentApplication', app10.id, `排期实验申请 ${app10.code}：计划 2026-12-22 09:35 开工`, '2026-12-22T09:25:00');
  await addAudit(users.operator!, 'experiment.start', 'ExperimentApplication', app10.id, `开工实验申请 ${app10.code}：创建运行 ${run10.runNo}`, '2026-12-22T09:35:00');
  await addAudit(users.experimenter!, 'experiment.request_cancel', 'ExperimentApplication', app10.id, `申请取消实验 ${app10.code}：实验人员临时调整复核计划，进入取消处理中`, '2026-12-22T09:55:00');
  await addAudit(users.field!, 'alert.update', 'AlertRecord', alert4.id, `告警 ${alert4.code} 转为处理中：现场已接单，停止确认处理中`, '2026-12-22T09:56:00');

  // (11) 12-22 A 区 PENDING
  const app11 = await createApp({
    name: '视觉复核专项：反光样件二次复核（SMP-003）',
    status: 'PENDING',
    priority: 'P3',
    labArea: areaA,
    template: tpl3,
    flow: fv4,
    algo: alg3,
    sample: smp3,
    applicant: users.researcher!,
    plannedStartAt: '2026-12-22T15:00:00',
    createdAt: '2026-12-22T10:15:00',
    updatedAt: '2026-12-22T10:15:00',
    statusUpdatedAt: '2026-12-22T10:15:00',
    note: '等待 A 区资源空闲后排期。',
    waitReasonCode: 'RESOURCE_OCCUPIED',
    waitReasonDetail: 'A 区抓取工位与复核共享区被占用，等待排期',
  });
  await addQueue(app11, {
    status: 'WAITING',
    waitReasonCode: 'RESOURCE_OCCUPIED',
    waitReasonDetail: 'A 区抓取工位与复核共享区被占用，等待排期',
    enqueuedAt: '2026-12-22T10:15:00',
    updatedAt: '2026-12-22T10:15:00',
  });
  await addAudit(users.researcher!, 'experiment.create', 'ExperimentApplication', app11.id, `提交实验申请 ${app11.code}「${app11.name}」（A 区，P3，待开工）`, '2026-12-22T10:15:00');

  // (12) 12-22 B 区 PENDING
  const app12 = await createApp({
    name: '抓取稳定性对比评测（SMP-004，B 区待排期）',
    status: 'PENDING',
    priority: 'P2',
    labArea: areaB,
    template: tpl2,
    flow: fv3,
    algo: alg1,
    sample: smp4,
    applicant: users.experimenter!,
    plannedStartAt: '2026-12-22T16:00:00',
    createdAt: '2026-12-22T10:30:00',
    updatedAt: '2026-12-22T10:30:00',
    statusUpdatedAt: '2026-12-22T10:30:00',
    note: '等待 B 区相机维护完成及工位空闲。',
    waitReasonCode: 'DEVICE_MAINTENANCE',
    waitReasonDetail: 'B 区相机 CAM-03 维护中，且 ST-B1 被占用，等待恢复后安排',
  });
  await addQueue(app12, {
    status: 'WAITING',
    waitReasonCode: 'DEVICE_MAINTENANCE',
    waitReasonDetail: 'B 区相机 CAM-03 维护中，且 ST-B1 被占用，等待恢复后安排',
    enqueuedAt: '2026-12-22T10:30:00',
    updatedAt: '2026-12-22T10:30:00',
  });
  await addAudit(users.experimenter!, 'experiment.create', 'ExperimentApplication', app12.id, `提交实验申请 ${app12.code}「${app12.name}」（B 区，P2，待开工）`, '2026-12-22T10:30:00');

  /* ======================= 8. 资源占用/保留状态回填 ======================= */

  console.log('[seed] 回填设备/工位/共享区域当前占用与预留…');
  const assignApp = async (codes: string[], appId: string) => {
    await prisma.device.updateMany({ where: { code: { in: codes } }, data: { currentApplicationId: appId } });
  };
  await assignApp(['AMR-01', 'ARM-01'], app7.id);
  await assignApp(['AMR-02', 'ARM-02'], app6.id);
  await assignApp(['CAM-02'], app10.id);
  await assignApp(['AMR-03', 'ARM-03'], app8.id);

  await prisma.station.update({ where: { code: 'ST-A1' }, data: { currentApplicationId: app7.id, currentRunId: run7.id } });
  await prisma.station.update({ where: { code: 'ST-A2' }, data: { currentApplicationId: app6.id, currentRunId: run6.id } });
  await prisma.station.update({ where: { code: 'ST-A3' }, data: { currentApplicationId: app10.id, currentRunId: run10.id } });
  await prisma.station.update({ where: { code: 'ST-B1' }, data: { currentApplicationId: app8.id, currentRunId: run8.id } });

  // B-06 Phase 3：currentRunIds 已停止写入（占用/run 集合以 ACTIVE/HELD 预约派生）；仅保留 currentApplicationId 兼容投影
  await prisma.sharedRegion.update({ where: { code: 'SR-A1' }, data: { currentApplicationId: app7.id } });
  await prisma.sharedRegion.update({ where: { code: 'SR-A2' }, data: { currentApplicationId: app10.id } });
  await prisma.sharedRegion.update({ where: { code: 'SR-A3' }, data: { currentApplicationId: app6.id } });
  await prisma.sharedRegion.update({ where: { code: 'SR-B1' }, data: { currentApplicationId: app8.id } });

  /* ======================= 9. 资源预约 ResourceReservation ======================= */

  const addReservation = async (
    app: { id: string },
    run: { id: string } | null,
    day: string,
    items: Array<{ resourceType: 'DEVICE' | 'STATION' | 'SHARED_REGION'; code: string; status: string; from: string; to: string }>,
  ) => {
    for (const item of items) {
      let resourceId = '';
      let resourceName = '';
      if (item.resourceType === 'DEVICE') {
        resourceId = deviceIdByCode[item.code]!;
        resourceName = deviceNameByCode[item.code]!;
      } else if (item.resourceType === 'STATION') {
        resourceId = stationIdByCode[item.code]!;
        resourceName = stationNameByCode[item.code]!;
      } else {
        resourceId = regionIdByCode[item.code]!;
        resourceName = regionNameByCode[item.code]!;
      }
      await prisma.resourceReservation.create({
        data: {
          code: nextNo('RSV', dayKey(day)),
          runId: run?.id ?? null,
          applicationId: app.id,
          resourceType: item.resourceType,
          resourceId,
          resourceName,
          reservedFrom: C(item.from),
          reservedTo: C(item.to),
          status: item.status,
          source: 'PLATFORM',
          createdAt: C(item.from),
          updatedAt: C(item.to),
        },
      });
    }
  };

  await addReservation(app1, run1, '2026-12-18', [
    { resourceType: 'DEVICE', code: 'AMR-01', status: 'RELEASED', from: '2026-12-18T09:30:00', to: '2026-12-18T10:10:00' },
    { resourceType: 'STATION', code: 'ST-A1', status: 'RELEASED', from: '2026-12-18T09:30:00', to: '2026-12-18T10:10:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-A1', status: 'RELEASED', from: '2026-12-18T09:30:00', to: '2026-12-18T10:10:00' },
  ]);
  await addReservation(app2, run2, '2026-12-19', [
    { resourceType: 'DEVICE', code: 'AMR-01', status: 'RELEASED', from: '2026-12-19T10:25:00', to: '2026-12-19T11:05:00' },
    { resourceType: 'STATION', code: 'ST-A3', status: 'RELEASED', from: '2026-12-19T10:25:00', to: '2026-12-19T11:05:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-A1', status: 'RELEASED', from: '2026-12-19T10:25:00', to: '2026-12-19T11:05:00' },
  ]);
  await addReservation(app3, run3, '2026-12-20', [
    { resourceType: 'DEVICE', code: 'AMR-01', status: 'RELEASED', from: '2026-12-20T09:10:00', to: '2026-12-20T09:55:00' },
    { resourceType: 'STATION', code: 'ST-A1', status: 'RELEASED', from: '2026-12-20T09:10:00', to: '2026-12-20T09:55:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-A1', status: 'RELEASED', from: '2026-12-20T09:10:00', to: '2026-12-20T09:55:00' },
  ]);
  await addReservation(app5, run5, '2026-12-21', [
    { resourceType: 'DEVICE', code: 'AMR-03', status: 'RELEASED', from: '2026-12-21T14:00:00', to: '2026-12-21T15:15:00' },
    { resourceType: 'DEVICE', code: 'ARM-03', status: 'RELEASED', from: '2026-12-21T14:00:00', to: '2026-12-21T15:15:00' },
    { resourceType: 'STATION', code: 'ST-B1', status: 'RELEASED', from: '2026-12-21T14:00:00', to: '2026-12-21T15:15:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-B1', status: 'RELEASED', from: '2026-12-21T14:00:00', to: '2026-12-21T15:15:00' },
  ]);
  await addReservation(app6, run6, '2026-12-22', [
    { resourceType: 'DEVICE', code: 'AMR-02', status: 'HELD', from: '2026-12-22T08:15:00', to: '2026-12-22T09:30:00' },
    { resourceType: 'DEVICE', code: 'ARM-02', status: 'HELD', from: '2026-12-22T08:15:00', to: '2026-12-22T09:30:00' },
    { resourceType: 'STATION', code: 'ST-A2', status: 'HELD', from: '2026-12-22T08:15:00', to: '2026-12-22T09:30:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-A3', status: 'HELD', from: '2026-12-22T08:15:00', to: '2026-12-22T09:30:00' },
  ]);
  await addReservation(app8, run8, '2026-12-22', [
    { resourceType: 'DEVICE', code: 'AMR-03', status: 'ACTIVE', from: '2026-12-22T08:55:00', to: '2026-12-22T10:00:00' },
    { resourceType: 'DEVICE', code: 'ARM-03', status: 'ACTIVE', from: '2026-12-22T08:55:00', to: '2026-12-22T10:00:00' },
    { resourceType: 'STATION', code: 'ST-B1', status: 'ACTIVE', from: '2026-12-22T08:55:00', to: '2026-12-22T10:00:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-B1', status: 'ACTIVE', from: '2026-12-22T08:55:00', to: '2026-12-22T10:00:00' },
  ]);
  await addReservation(app10, run10, '2026-12-22', [
    { resourceType: 'DEVICE', code: 'CAM-02', status: 'HELD', from: '2026-12-22T09:30:00', to: '2026-12-22T10:30:00' },
    { resourceType: 'STATION', code: 'ST-A3', status: 'HELD', from: '2026-12-22T09:30:00', to: '2026-12-22T10:30:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-A2', status: 'HELD', from: '2026-12-22T09:30:00', to: '2026-12-22T10:30:00' },
  ]);
  await addReservation(app7, run7, '2026-12-22', [
    { resourceType: 'DEVICE', code: 'AMR-01', status: 'ACTIVE', from: '2026-12-22T09:45:00', to: '2026-12-22T10:50:00' },
    { resourceType: 'DEVICE', code: 'ARM-01', status: 'ACTIVE', from: '2026-12-22T09:45:00', to: '2026-12-22T10:50:00' },
    { resourceType: 'STATION', code: 'ST-A1', status: 'ACTIVE', from: '2026-12-22T09:45:00', to: '2026-12-22T10:50:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-A1', status: 'ACTIVE', from: '2026-12-22T09:45:00', to: '2026-12-22T10:50:00' },
  ]);
  await addReservation(app9, null, '2026-12-22', [
    { resourceType: 'DEVICE', code: 'AMR-03', status: 'RESERVED', from: '2026-12-22T13:00:00', to: '2026-12-22T14:00:00' },
    { resourceType: 'STATION', code: 'ST-B1', status: 'RESERVED', from: '2026-12-22T13:00:00', to: '2026-12-22T14:00:00' },
    { resourceType: 'SHARED_REGION', code: 'SR-B1', status: 'RESERVED', from: '2026-12-22T13:00:00', to: '2026-12-22T14:00:00' },
  ]);

  /* ======================= 10. 基线记录（4 条） ======================= */

  console.log('[seed] 写入基线记录与虚拟评测批次…');
  const baselineSpecs: Array<{ code: string; name: string; metricKey: string; value: number; unit: string; description: string }> = [
    { code: 'B-01', name: '开工等待时间', metricKey: 'wait_minutes', value: 12.5, unit: '分钟', description: '从计划开始到实际开工的平均等待时间（3 次标准流程走查样本）' },
    { code: 'B-02', name: '人工确认次数', metricKey: 'manual_confirm_count', value: 3, unit: '次', description: '单次标准流程走查中的人工确认次数（3 次样本均值）' },
    { code: 'B-03', name: '交接耗时', metricKey: 'handover_seconds', value: 95, unit: '秒', description: '样件交接确认平均耗时（3 次样本均值）' },
    { code: 'B-04', name: '结果查询耗时', metricKey: 'result_query_seconds', value: 180, unit: '秒', description: '从实验结束到查齐全部结果资料的平均耗时（3 次样本均值）' },
  ];
  for (const spec of baselineSpecs) {
    await prisma.baselineRecord.create({
      data: {
        code: spec.code,
        name: spec.name,
        metricKey: spec.metricKey,
        baselineType: 'NORMAL_RUN',
        value: spec.value,
        unit: spec.unit,
        sampleSize: 3,
        description: spec.description,
        measuredAt: C('2026-12-18T10:30:00'),
        projectId: project.id,
        referenceRunId: run1.id,
        confirmedBy: '周负责人',
        confirmedAt: C('2026-12-18T11:00:00'),
        status: 'CONFIRMED',
        createdAt: C('2026-12-18T10:30:00'),
        updatedAt: C('2026-12-18T11:00:00'),
      },
    });
  }

  /* ======================= 11. 虚拟评测批次（4 个）与虚拟运行 ======================= */

  const makeVRun = async (
    batch: { id: string; algorithmVersionId: string },
    input: {
      day: string;
      scenario: { id: string };
      sample: { id: string };
      repeatIndex: number;
      status: string;
      durationMs?: number;
      failureReason?: string;
      failureCode?: string;
      startOffsetSec?: number;
    },
  ) => {
    const base = C(`${input.day}T00:00:00`);
    const startedAt = input.startOffsetSec != null ? new Date(base.getTime() + input.startOffsetSec * 1000) : null;
    const endedAt = startedAt && input.durationMs != null ? new Date(startedAt.getTime() + input.durationMs) : null;
    await prisma.virtualRun.create({
      data: {
        runNo: nextNo('VRUN', dayKey(input.day)),
        batchId: batch.id,
        scenarioId: input.scenario.id,
        sampleId: input.sample.id,
        algorithmVersionId: batch.algorithmVersionId,
        repeatIndex: input.repeatIndex,
        attempt: 1,
        status: input.status,
        durationMs: input.durationMs ?? null,
        failureReason: input.failureReason ?? null,
        failureCode: input.failureCode ?? null,
        metrics: input.durationMs ? { duration_ms: input.durationMs, success: input.status === 'SUCCEEDED' } : undefined,
        resultAssetIds: [],
        startedAt,
        endedAt,
        createdAt: startedAt ?? C(`${input.day}T00:00:00`),
      },
    });
  };

  // 批次 1：抓取策略 v1.2.0 vs v1.3.0 对比（PARTIAL_FAILED，8 runs：6 成功 / 2 失败）
  const batch1 = await prisma.virtualBatch.create({
    data: {
      batchNo: 'BATCH-20261220-0001',
      name: '抓取策略 v1.2.0 vs v1.3.0 对比',
      description: '对比候选版本 v1.3.0 在标准送料抓取与多目标分拣场景下的抓取成功率与耗时（对照 v1.2.0 基线）。',
      status: 'PARTIAL_FAILED',
      projectId: project.id,
      algorithmVersionId: alg2.id,
      evaluationRuleId: rule1.id,
      configSnapshot: { schema_version: '1.0', scenarios: ['SCN-001', 'SCN-003'], samples: ['SMP-001', 'SMP-002'], repeat: 2, rule: 'EVAL-001', baseline: '抓取策略 v1.2.0' },
      summary: { successRate: 75, totalRuns: 8, succeededRuns: 6, failedRuns: 2, topFailure: '样件滑落' },
      startedAt: C('2026-12-20T14:00:00'),
      endedAt: C('2026-12-20T14:35:00'),
      createdById: users.researcher!.id,
      createdAt: C('2026-12-20T13:58:00'),
      updatedAt: C('2026-12-20T14:35:00'),
    },
  });
  const b1Start = C('2026-12-20T14:00:00').getTime() / 1000;
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn1, sample: smp1, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1240, startOffsetSec: b1Start + 60 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn1, sample: smp1, repeatIndex: 2, status: 'SUCCEEDED', durationMs: 1180, startOffsetSec: b1Start + 180 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn1, sample: smp2, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1360, startOffsetSec: b1Start + 300 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn1, sample: smp2, repeatIndex: 2, status: 'FAILED', durationMs: 2100, failureReason: '定位超时', failureCode: 'LOCALIZATION_TIMEOUT', startOffsetSec: b1Start + 420 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn3, sample: smp1, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1520, startOffsetSec: b1Start + 700 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn3, sample: smp1, repeatIndex: 2, status: 'SUCCEEDED', durationMs: 1490, startOffsetSec: b1Start + 820 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn3, sample: smp2, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1610, startOffsetSec: b1Start + 940 });
  await makeVRun(batch1, { day: '2026-12-20', scenario: scn3, sample: smp2, repeatIndex: 2, status: 'FAILED', durationMs: 1890, failureReason: '样件滑落', failureCode: 'GRASP_SLIP', startOffsetSec: b1Start + 1060 });

  // 批次 2：视觉复核模型回归评测（COMPLETED，6 runs 全成功）
  const batch2 = await prisma.virtualBatch.create({
    data: {
      batchNo: 'BATCH-20261218-0001',
      name: '视觉复核模型回归评测',
      description: '视觉复核模型 v0.9.1 在标准/遮挡/多目标场景与标准/反光样件上的回归评测。',
      status: 'COMPLETED',
      projectId: project.id,
      algorithmVersionId: alg3.id,
      evaluationRuleId: rule2.id,
      configSnapshot: { schema_version: '1.0', scenarios: ['SCN-001', 'SCN-002', 'SCN-003'], samples: ['SMP-001', 'SMP-003'], repeat: 1, rule: 'EVAL-002' },
      summary: { successRate: 100, totalRuns: 6, succeededRuns: 6, failedRuns: 0 },
      startedAt: C('2026-12-18T16:00:00'),
      endedAt: C('2026-12-18T16:30:00'),
      createdById: users.researcher!.id,
      createdAt: C('2026-12-18T15:58:00'),
      updatedAt: C('2026-12-18T16:30:00'),
    },
  });
  const b2Start = C('2026-12-18T16:00:00').getTime() / 1000;
  await makeVRun(batch2, { day: '2026-12-18', scenario: scn1, sample: smp1, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 860, startOffsetSec: b2Start + 60 });
  await makeVRun(batch2, { day: '2026-12-18', scenario: scn1, sample: smp3, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 910, startOffsetSec: b2Start + 150 });
  await makeVRun(batch2, { day: '2026-12-18', scenario: scn2, sample: smp1, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1020, startOffsetSec: b2Start + 240 });
  await makeVRun(batch2, { day: '2026-12-18', scenario: scn2, sample: smp3, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 980, startOffsetSec: b2Start + 330 });
  await makeVRun(batch2, { day: '2026-12-18', scenario: scn3, sample: smp1, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1120, startOffsetSec: b2Start + 420 });
  await makeVRun(batch2, { day: '2026-12-18', scenario: scn3, sample: smp3, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1050, startOffsetSec: b2Start + 510 });

  // 批次 3：遮挡场景鲁棒性评测（RUNNING，5 runs：3 成功 / 1 运行中 / 1 排队）
  const batch3 = await prisma.virtualBatch.create({
    data: {
      batchNo: 'BATCH-20261222-0001',
      name: '遮挡场景鲁棒性评测',
      description: '抓取策略 v1.3.0 在遮挡复核场景下的鲁棒性评测（4 个样件 + 1 次重复）。',
      status: 'RUNNING',
      projectId: project.id,
      algorithmVersionId: alg2.id,
      evaluationRuleId: rule1.id,
      configSnapshot: { schema_version: '1.0', scenarios: ['SCN-002'], samples: ['SMP-001', 'SMP-002', 'SMP-003', 'SMP-004'], repeat: 2, rule: 'EVAL-001' },
      summary: { totalRuns: 5, succeededRuns: 3, failedRuns: 0, runningRuns: 1, queuedRuns: 1 },
      startedAt: C('2026-12-22T10:40:00'),
      endedAt: null,
      createdById: users.researcher!.id,
      createdAt: C('2026-12-22T10:38:00'),
      updatedAt: C('2026-12-22T10:52:00'),
    },
  });
  const b3Start = C('2026-12-22T10:40:00').getTime() / 1000;
  await makeVRun(batch3, { day: '2026-12-22', scenario: scn2, sample: smp1, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1310, startOffsetSec: b3Start + 30 });
  await makeVRun(batch3, { day: '2026-12-22', scenario: scn2, sample: smp2, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1420, startOffsetSec: b3Start + 120 });
  await makeVRun(batch3, { day: '2026-12-22', scenario: scn2, sample: smp3, repeatIndex: 1, status: 'SUCCEEDED', durationMs: 1560, startOffsetSec: b3Start + 240 });
  await makeVRun(batch3, { day: '2026-12-22', scenario: scn2, sample: smp4, repeatIndex: 1, status: 'RUNNING', startOffsetSec: b3Start + 720 });
  await makeVRun(batch3, { day: '2026-12-22', scenario: scn2, sample: smp1, repeatIndex: 2, status: 'QUEUED' });

  // 批次 4：新算法 v2.0.0 冒烟评测（QUEUED，尚无运行；用于演示 total=0 → successRate=null 与活跃批次列表）
  const batch4 = await prisma.virtualBatch.create({
    data: {
      batchNo: 'BATCH-20261222-0002',
      name: '新算法 v2.0.0 冒烟评测',
      description: '新算法 v2.0.0 草稿的冒烟评测，等待虚拟执行环境；当前尚未生成子运行。',
      status: 'QUEUED',
      projectId: project.id,
      algorithmVersionId: alg5.id,
      evaluationRuleId: rule1.id,
      configSnapshot: { schema_version: '1.0', scenarios: ['SCN-001'], samples: ['SMP-001'], repeat: 1, rule: 'EVAL-001' },
      startedAt: null,
      endedAt: null,
      createdById: users.researcher!.id,
      createdAt: C('2026-12-22T10:50:00'),
      updatedAt: C('2026-12-22T10:50:00'),
    },
  });
  void batch4;

  /* ======================= 12. 算法 / 设备 / 告警审计（补全） ======================= */

  console.log('[seed] 写入算法/设备/告警审计与运营记录…');
  await addAudit(users.researcher!, 'algorithm.submit', 'AlgorithmVersion', alg1.id, '提交算法版本「抓取策略 v1.2.0」审核（评测依据：虚拟评测 24 次成功率 92.5%）', '2026-12-18T08:00:00');
  await addAudit(users.operator!, 'algorithm.approve', 'AlgorithmVersion', alg1.id, '批准算法版本「抓取策略 v1.2.0」：适用范围覆盖 A/B 两区，可用于实机复核', '2026-12-18T08:40:00');
  await addAudit(users.researcher!, 'algorithm.submit', 'AlgorithmVersion', alg3.id, '提交算法版本「视觉复核模型 v0.9.1」审核（回归评测 6/6 通过）', '2026-12-19T08:00:00');
  await addAudit(users.operator!, 'algorithm.approve', 'AlgorithmVersion', alg3.id, '批准算法版本「视觉复核模型 v0.9.1」：适用范围 A 区视觉复核', '2026-12-19T08:30:00');
  await addAudit(users.researcher!, 'algorithm.submit', 'AlgorithmVersion', alg4.id, '提交算法版本「抓取策略 v1.1.0」审核', '2026-11-20T10:00:00');
  await addAudit(users.operator!, 'algorithm.approve', 'AlgorithmVersion', alg4.id, '批准算法版本「抓取策略 v1.1.0」', '2026-11-21T09:00:00');
  await addAudit(users.researcher!, 'algorithm.submit', 'AlgorithmVersion', alg2.id, '提交算法版本「抓取策略 v1.3.0」审核（对比评测 6/8 成功，待运营审核）', '2026-12-22T09:20:00');

  await addAudit(users.operator!, 'device.create', 'Device', deviceIdByCode['AMR-04']!, '登记备用移动机器人 AMR-04（B 区，按类型写入默认能力：送料/搬运、到位反馈）', '2026-12-19T15:30:00');
  await addAudit(users.operator!, 'device.update', 'Device', deviceIdByCode['AMR-04']!, '设备 AMR-04 置为停用（DISABLED）：电池组老化，按停用流程退出', '2026-12-19T17:30:00');
  await addAudit(users.field!, 'device.update', 'Device', deviceIdByCode['CAM-03']!, '设备 CAM-03 进入维护（MAINTENANCE）：镜头标定与固件升级，不参与新排期', '2026-12-22T08:05:00');

  const alert5 = await prisma.alertRecord.create({
    data: {
      code: 'ALT-20261221-0001',
      level: 'INFO',
      title: '维护计划提醒：CAM-03 相机标定',
      message: 'B 区相机 CAM-03 计划于 2026-12-22 08:00–10:00 进行镜头标定与固件升级，期间不参与新排期；请提前安排在途实验。',
      status: 'CLOSED',
      source: 'MAINTENANCE',
      deviceId: deviceIdByCode['CAM-03']!,
      dedupeKey: 'MAINTENANCE:CAM-03:PLANNED',
      occurrenceCount: 1,
      detectedAt: C('2026-12-21T17:00:00'),
      lastOccurredAt: C('2026-12-21T17:00:00'),
      resolvedById: users.field!.id,
      resolvedByName: '李现场',
      resolvedAt: C('2026-12-22T08:05:00'),
      resolutionNote: '维护已按计划于 08:05 开始执行，提醒关闭。',
      closedAt: C('2026-12-22T08:05:00'),
      closedById: users.field!.id,
      closedByName: '李现场',
      closeNote: '维护已开始，提醒确认关闭。',
      createdAt: C('2026-12-21T17:00:00'),
      updatedAt: C('2026-12-22T08:05:00'),
    },
  });
  const alert6 = await prisma.alertRecord.create({
    data: {
      code: 'ALT-20261222-0003',
      level: 'INFO',
      title: '维护提醒：CAM-03 相机标定进行中',
      message: 'CAM-03 维护中（预计 10:00 完成），期间不参与新排期；B 区相关复核步骤等待恢复。',
      status: 'OPEN',
      source: 'MAINTENANCE',
      deviceId: deviceIdByCode['CAM-03']!,
      dedupeKey: 'MAINTENANCE:CAM-03:IN_PROGRESS',
      occurrenceCount: 1,
      detectedAt: C('2026-12-22T08:05:00'),
      lastOccurredAt: C('2026-12-22T08:05:00'),
      createdAt: C('2026-12-22T08:05:00'),
      updatedAt: C('2026-12-22T08:05:00'),
    },
  });
  await addAudit(users.field!, 'alert.update', 'AlertRecord', alert5.id, `告警 ${alert5.code} 关闭：CAM-03 维护已按计划开始执行`, '2026-12-22T08:05:00');
  void alert6;

  /* ======================= 13. 通知 / 导出 / 留存 / 备份 / 升级 / 停用 ======================= */

  await prisma.notification.create({
    data: {
      userId: users.operator!.id,
      userName: '王运营',
      channel: 'IN_APP',
      eventType: 'experiment.interrupted',
      title: '实验 EXP-20261222-0001 中断待核对',
      content: '抓取步骤执行中 AMR-02 失联，已保留现场占用，请安排现场核实并决定继续或异常结束。',
      refType: 'ExperimentApplication',
      refId: app6.id,
      status: 'READ',
      sentAt: C('2026-12-22T09:05:30'),
      readAt: C('2026-12-22T09:20:00'),
      createdAt: C('2026-12-22T09:05:20'),
    },
  });
  await prisma.notification.create({
    data: {
      userId: users.field!.id,
      userName: '李现场',
      channel: 'IN_APP',
      eventType: 'alert.device_lost',
      title: '设备失联告警：AMR-02',
      content: 'AMR-02 心跳/反馈超时，已阻断新派发并保留现场占用；请到现场核实设备、样件与工位/区域状态。',
      refType: 'AlertRecord',
      refId: alert2.id,
      status: 'SENT',
      sentAt: C('2026-12-22T09:05:10'),
      createdAt: C('2026-12-22T09:05:05'),
    },
  });
  await prisma.notification.create({
    data: {
      userId: users.operator!.id,
      userName: '王运营',
      channel: 'IN_APP',
      eventType: 'algorithm.submitted',
      title: '算法版本待审核：抓取策略 v1.3.0',
      content: '陈研发 提交了「抓取策略 v1.3.0」审核，请核对评测依据与适用范围（提交人不得自审）。',
      refType: 'AlgorithmVersion',
      refId: alg2.id,
      status: 'SENT',
      sentAt: C('2026-12-22T09:20:10'),
      createdAt: C('2026-12-22T09:20:05'),
    },
  });

  const export1 = await prisma.exportRecord.create({
    data: {
      code: 'EXPORT-20261222-0001',
      exportType: 'RUN',
      scope: { runIds: [run1.id], includeAssets: true, includeAudit: true },
      status: 'READY',
      format: 'ZIP',
      fileCount: 5,
      packageUri: 's3://lab-exports/EXPORT-20261222-0001/package.zip',
      manifestUri: 's3://lab-exports/EXPORT-20261222-0001/manifest.json',
      checksum: createHash('sha256').update('EXPORT-20261222-0001').digest('hex'),
      purpose: '项目周度复盘与验收证据',
      authorizedBy: '周负责人',
      requestedByName: '王运营',
      downloadExpiresAt: C('2026-12-29T10:00:00'),
      createdAt: C('2026-12-22T10:00:00'),
      updatedAt: C('2026-12-22T10:05:00'),
    },
  });
  await prisma.exportRecord.create({
    data: {
      code: 'EXPORT-20261221-0001',
      exportType: 'BATCH',
      scope: { batchIds: [batch2.id], includeRuns: true },
      status: 'READY',
      format: 'ZIP',
      fileCount: 7,
      packageUri: 's3://lab-exports/EXPORT-20261221-0001/package.zip',
      manifestUri: 's3://lab-exports/EXPORT-20261221-0001/manifest.json',
      checksum: createHash('sha256').update('EXPORT-20261221-0001').digest('hex'),
      purpose: '视觉复核模型回归评测归档',
      authorizedBy: '陈研发',
      requestedByName: '陈研发',
      downloadExpiresAt: C('2026-12-28T11:00:00'),
      createdAt: C('2026-12-21T11:00:00'),
      updatedAt: C('2026-12-21T11:05:00'),
    },
  });
  void export1;

  await prisma.retentionRecord.create({
    data: {
      code: 'RETAIN-20261222-0001',
      targetType: 'EXPERIMENT_RUN',
      targetId: run1.id,
      targetName: run1.runNo,
      policyCode: 'RP-001',
      retainUntil: C('2029-12-18T00:00:00'),
      status: 'ACTIVE',
      disposition: 'RETAIN',
      legalHoldFlag: false,
      createdAt: C('2026-12-22T10:10:00'),
    },
  });
  await prisma.retentionRecord.create({
    data: {
      code: 'RETAIN-20261222-0002',
      targetType: 'VIRTUAL_BATCH',
      targetId: batch2.id,
      targetName: 'BATCH-20261218-0001',
      policyCode: 'RP-001',
      retainUntil: C('2029-12-18T00:00:00'),
      status: 'ACTIVE',
      disposition: 'ARCHIVE',
      legalHoldFlag: false,
      createdAt: C('2026-12-22T10:12:00'),
    },
  });

  const backup1 = await prisma.backupRecord.create({
    data: {
      code: 'BAK-20261222-0001',
      backupType: 'FULL',
      scope: 'DB',
      status: 'SUCCEEDED',
      startedAt: C('2026-12-22T02:00:00'),
      endedAt: C('2026-12-22T02:06:00'),
      sizeBytes: 52428800,
      checksum: createHash('sha256').update('BAK-20261222-0001').digest('hex'),
      storageUri: 's3://lab-backups/full/BAK-20261222-0001.dump',
      encrypted: true,
      retentionUntil: C('2027-03-22T00:00:00'),
      verifiedAt: C('2026-12-22T02:20:00'),
      restoreTestAt: C('2026-12-22T03:00:00'),
      operatorName: '系统管理员',
      operatorId: users.admin!.id,
      notes: '每日全量备份；恢复演练通过，历史实验记录与资料索引可读。',
      createdAt: C('2026-12-22T02:00:00'),
      updatedAt: C('2026-12-22T03:10:00'),
    },
  });
  await prisma.backupRecord.create({
    data: {
      code: 'BAK-20261221-0001',
      backupType: 'INCREMENTAL',
      scope: 'DB',
      status: 'SUCCEEDED',
      startedAt: C('2026-12-21T02:00:00'),
      endedAt: C('2026-12-21T02:02:00'),
      sizeBytes: 10485760,
      checksum: createHash('sha256').update('BAK-20261221-0001').digest('hex'),
      storageUri: 's3://lab-backups/incr/BAK-20261221-0001.dump',
      encrypted: true,
      retentionUntil: C('2027-03-21T00:00:00'),
      verifiedAt: C('2026-12-21T02:15:00'),
      operatorName: '系统管理员',
      operatorId: users.admin!.id,
      createdAt: C('2026-12-21T02:00:00'),
      updatedAt: C('2026-12-21T02:15:00'),
    },
  });

  await prisma.upgradeRecord.create({
    data: {
      code: 'UPG-20261222-0001',
      fromVersion: '0.1.0',
      toVersion: '0.1.1',
      type: 'PATCH',
      status: 'SUCCEEDED',
      windowStart: C('2026-12-22T02:30:00'),
      windowEnd: C('2026-12-22T02:50:00'),
      backupRecordId: backup1.id,
      preCheckResult: '通过：数据库连接正常、备份完成、无在途派发任务',
      postCheckResult: '通过：历史实验记录与资料索引可读，审计日志完整',
      approvedByName: '周负责人',
      executedByName: '系统管理员',
      notes: '修复实验列表排序与告警分页细节；升级窗口内暂停写操作。',
      createdAt: C('2026-12-21T18:00:00'),
      updatedAt: C('2026-12-22T02:55:00'),
    },
  });

  await prisma.decommissionRecord.create({
    data: {
      code: 'DEC-20261222-0001',
      scope: { devices: ['AMR-04'], labAreas: ['AREA-B'], accounts: [] },
      reason: 'AMR-04 电池组老化，按停用退出流程处理；B 区移动操作后续由 AMR-03 承担。',
      status: 'IN_PROGRESS',
      plannedAt: C('2026-12-19T16:00:00'),
      permissionsRevokedAt: null,
      deviceConnectionsClosedAt: C('2026-12-19T17:30:00'),
      completedAt: null,
      signedBy: [
        { role: 'R5', name: '系统管理员', signedAt: '2026-12-19T15:40:00+08:00' },
        { role: 'R4', name: '李现场', signedAt: '2026-12-19T15:45:00+08:00' },
      ],
      notes: '待完成数据导出与最终签认后关闭停用记录。',
      createdAt: C('2026-12-19T15:40:00'),
      updatedAt: C('2026-12-19T17:30:00'),
    },
  });

  /* ======================= 14. 完成 ======================= */

  const counts = {
    users: await prisma.user.count(),
    roles: await prisma.role.count(),
    permissions: await prisma.permission.count(),
    projects: await prisma.project.count(),
    labAreas: await prisma.labArea.count(),
    mapLayoutVersions: await prisma.mapLayoutVersion.count(),
    devices: await prisma.device.count(),
    deviceCapabilities: await prisma.deviceCapability.count(),
    stations: await prisma.station.count(),
    sharedRegions: await prisma.sharedRegion.count(),
    maintenanceRecords: await prisma.maintenanceRecord.count(),
    experimentTemplates: await prisma.experimentTemplate.count(),
    flowVersions: await prisma.flowVersion.count(),
    algorithmVersions: await prisma.algorithmVersion.count(),
    samples: await prisma.sample.count(),
    scenarios: await prisma.scenario.count(),
    evaluationRules: await prisma.evaluationRule.count(),
    experimentApplications: await prisma.experimentApplication.count(),
    experimentRuns: await prisma.experimentRun.count(),
    stepRecords: await prisma.stepRecord.count(),
    fieldEvents: await prisma.fieldEvent.count(),
    interruptionRecords: await prisma.interruptionRecord.count(),
    dispatchTasks: await prisma.dispatchTask.count(),
    resourceReservations: await prisma.resourceReservation.count(),
    queueEntries: await prisma.queueEntry.count(),
    baselineRecords: await prisma.baselineRecord.count(),
    virtualBatches: await prisma.virtualBatch.count(),
    virtualRuns: await prisma.virtualRun.count(),
    experimentAssets: await prisma.experimentAsset.count(),
    assetLinks: await prisma.assetLink.count(),
    exportRecords: await prisma.exportRecord.count(),
    retentionRecords: await prisma.retentionRecord.count(),
    auditLogs: await prisma.auditLog.count(),
    alertRecords: await prisma.alertRecord.count(),
    notifications: await prisma.notification.count(),
    backupRecords: await prisma.backupRecord.count(),
    upgradeRecords: await prisma.upgradeRecord.count(),
    decommissionRecords: await prisma.decommissionRecord.count(),
  };
  console.log(`[seed] 完成（平台版本 ${APP_VERSION}）。数据量：`, counts);
  const byStatus: Record<string, number> = {};
  for (const app of await prisma.experimentApplication.findMany({ select: { status: true } })) {
    byStatus[app.status] = (byStatus[app.status] ?? 0) + 1;
  }
  console.log('[seed] 实验申请状态分布：', byStatus);
  if (env.NODE_ENV === 'production') {
    // CR-08：生产环境不打印演示口令（仅打印账号名与提示）
    console.log('[seed] 已创建/校验账号：admin、operator、field、researcher、experimenter、manager（生产环境不打印口令；请以交付文档/初始化记录为准，并在首次登录后更换）');
  } else {
    console.log('[seed] 演示账号：admin/Admin@12345、operator/Operator@12345、field/Field@12345、researcher/Researcher@12345、experimenter/Experimenter@12345、manager/Manager@12345');
  }
}

async function main(): Promise<void> {
  if (process.env['SEED_RESET'] === 'true') {
    await reset();
  }
  const existingUsers = await prisma.user.count();
  if (existingUsers > 0) {
    console.log(`[seed] 数据库已有 ${existingUsers} 个用户，跳过种子（幂等）。如需重建：SEED_RESET=true pnpm --filter @lab/api db:seed`);
    return;
  }
  await seed();
}

main()
  .catch((error) => {
    console.error('[seed] 失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
