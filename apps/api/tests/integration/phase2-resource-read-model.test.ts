/**
 * B-06 Phase 2 读路径切换：
 * - /twin/map 的占用/currentApplication 从 ACTIVE/HELD 预约派生，不读资源 current* 投影；
 * - 设备 PATCH 占用保护以活动预约为准（stale currentApplicationId 不阻止可维护状态变更）。
 * 临时申请/设备/预约/审计在 afterAll 清理。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { TwinMapDTO } from '@lab/shared';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const count = await prisma.user.count();
    await prisma.$disconnect();
    return count > 0;
  } catch {
    return false;
  }
})();
const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('B-06 Phase 2 资源占用读路径', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let operatorCookie = '';
  let adminCookie = '';
  let adminCsrf = '';
  let tempAppId = '';
  let tempCode = '';
  let deviceAId = '';
  let deviceBId = '';
  let deviceACode = '';
  let deviceBCode = '';
  let areaId = '';
  const suffix = Date.now();

  async function login(username: string, password: string): Promise<{ cookie: string; csrf: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password },
    });
    expect(res.statusCode).toBe(200);
    const cookies = res.cookies ?? [];
    return {
      cookie: cookies.map((item) => `${item.name}=${item.value}`).join('; '),
      csrf: cookies.find((item) => item.name === 'lab_csrf')?.value ?? '',
    };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    operatorCookie = (await login('operator', 'Operator@12345')).cookie;
    const adminSession = await login('admin', 'Admin@12345');
    adminCookie = adminSession.cookie;
    adminCsrf = adminSession.csrf;

    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    const source = await raw.experimentApplication.findFirstOrThrow({
      where: { status: 'RUNNING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const {
      id: _id,
      code: _code,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      configSnapshot: _configSnapshot,
      ...clone
    } = source;
    void _id;
    void _code;
    void _createdAt;
    void _updatedAt;
    void _configSnapshot;
    tempCode = `B06-RDM-APP-${suffix}`;
    const tempApp = await raw.experimentApplication.create({
      data: {
        ...clone,
        code: tempCode,
        name: 'B06 Phase 2 读模型测试临时申请',
        status: 'RUNNING',
        waitReasonCode: null,
        waitReasonDetail: null,
        statusUpdatedAt: new Date(),
      },
    });
    tempAppId = tempApp.id;

    deviceACode = `B06-RDM-${suffix}-A`;
    deviceBCode = `B06-RDM-${suffix}-B`;
    const deviceA = await raw.device.create({
      data: {
        code: deviceACode,
        name: 'B06 读模型测试设备A（投影停用但预约占用）',
        type: 'OTHER',
        model: 'B06ReadModel',
        labAreaId: areaId,
        status: 'DISABLED',
        connectivity: 'ONLINE',
        dispatchBlocked: false,
        currentApplicationId: null,
      },
    });
    deviceAId = deviceA.id;
    const deviceB = await raw.device.create({
      data: {
        code: deviceBCode,
        name: 'B06 读模型测试设备B（投影占用但无预约）',
        type: 'OTHER',
        model: 'B06ReadModel',
        labAreaId: areaId,
        status: 'OCCUPIED',
        connectivity: 'ONLINE',
        dispatchBlocked: false,
        currentApplicationId: tempAppId,
      },
    });
    deviceBId = deviceB.id;

    await raw.resourceReservation.create({
      data: {
        code: `RSV-B06-RDM-${suffix}`,
        applicationId: tempAppId,
        resourceType: 'DEVICE',
        resourceId: deviceAId,
        resourceName: deviceA.name,
        reservedFrom: new Date(Date.now() - 60 * 60_000),
        reservedTo: new Date(Date.now() + 60 * 60_000),
        status: 'ACTIVE',
        source: 'PLATFORM',
        capacitySlot: 1,
      },
    });
  });

  afterAll(async () => {
    if (raw) {
      if (tempAppId) await raw.resourceReservation.deleteMany({ where: { applicationId: tempAppId } });
      if (deviceBId) await raw.auditLog.deleteMany({ where: { entityType: 'Device', entityId: deviceBId } });
      if (deviceAId || deviceBId) await raw.device.deleteMany({ where: { id: { in: [deviceAId, deviceBId].filter(Boolean) } } });
      if (tempAppId) await raw.experimentApplication.deleteMany({ where: { id: tempAppId } });
    }
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('twin/map 忽略旧投影：DISABLED+ACTIVE预约→OCCUPIED；OCCUPIED+stale指针→AVAILABLE/null', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/twin/map?labAreaId=${areaId}`,
      headers: { cookie: operatorCookie },
    });
    expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
    const map = res.json().data as TwinMapDTO;
    const nodeA = map.devices.find((device) => device.id === deviceAId);
    const nodeB = map.devices.find((device) => device.id === deviceBId);
    expect(nodeA, '缺少临时设备A').toBeTruthy();
    expect(nodeB, '缺少临时设备B').toBeTruthy();
    expect(nodeA).toMatchObject({
      status: 'OCCUPIED',
      currentApplicationId: tempAppId,
      currentApplicationCode: tempCode,
    });
    expect(nodeB).toMatchObject({
      status: 'AVAILABLE',
      currentApplicationId: null,
      currentApplicationCode: null,
    });
  });

  it('设备 PATCH 占用保护以预约为准：stale currentApplicationId 指向 RUNNING 申请但无预约时允许改 AVAILABLE', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${deviceBId}`,
      headers: { cookie: adminCookie, 'x-csrf-token': adminCsrf },
      payload: { status: 'AVAILABLE' },
    });
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    expect(res.json().data.status).toBe('AVAILABLE');
    const refreshed = await raw.device.findUniqueOrThrow({ where: { id: deviceBId } });
    expect(refreshed.status).toBe('AVAILABLE');
  });
});
