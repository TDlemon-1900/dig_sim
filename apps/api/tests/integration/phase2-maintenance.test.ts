/**
 * T2-16 maintenance 集成：PLANNED→IN_PROGRESS→COMPLETED；设备被阻断/恢复；数据范围与权限。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';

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

describeIfDb('T2-16 维护登记：创建→开始→完成、设备阻断与恢复', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let deviceId = '';
  let maintenanceId = '';
  let fieldToken = '';
  let operatorToken = '';
  let areaId = '';

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(res.statusCode).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }
  async function api(token: string, method: 'GET' | 'POST', url: string, payload?: unknown) {
    const res = await app.inject({ method, url, payload: payload as object | undefined, headers: { authorization: `Bearer ${token}` } });
    let body: Record<string, any> = {};
    try {
      body = res.body ? res.json() : {};
    } catch {
      body = {};
    }
    return { status: res.statusCode, body };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    fieldToken = await login('field', 'Field@12345');
    operatorToken = await login('operator', 'Operator@12345');
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-MNT-${Date.now().toString(36)}`,
          name: '自动化测试-维护设备',
          type: 'CAMERA',
          labAreaId: areaId,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
          dispatchBlocked: false,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      if (maintenanceId) {
        await raw.auditLog.deleteMany({ where: { entityId: maintenanceId } });
        await raw.outboxEvent.deleteMany({ where: { aggregateId: maintenanceId } });
        await raw.maintenanceRecord.deleteMany({ where: { id: maintenanceId } });
      }
      if (deviceId) await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('操作员（OPERATOR）无 device:write，不能登记维护', async () => {
    const res = await api(operatorToken, 'POST', '/api/v1/maintenance-records', {
      resourceType: 'DEVICE',
      resourceId: deviceId,
      reason: 'operator 越权维护测试',
    });
    expect(res.status).toBe(403);
  });

  it('FIELD：PLANNED（不立即阻断）→ start 阻断设备 → complete 恢复并可再排期', async () => {
    const created = await api(fieldToken, 'POST', '/api/v1/maintenance-records', {
      resourceType: 'DEVICE',
      resourceId: deviceId,
      reason: '自动化测试：镜头维护',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    maintenanceId = created.body.data.id;
    expect(created.body.data.status).toBe('PLANNED');
    const afterCreate = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(afterCreate.status).toBe('AVAILABLE');
    expect(afterCreate.dispatchBlocked).toBe(false);

    const started = await api(fieldToken, 'POST', `/api/v1/maintenance-records/${maintenanceId}/start`, {});
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.data.status).toBe('IN_PROGRESS');
    const afterStart = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(afterStart.status).toBe('MAINTENANCE');
    expect(afterStart.dispatchBlocked).toBe(true);
    expect(afterStart.blockReason).toBe('MAINTENANCE');

    const list = await api(fieldToken, 'GET', '/api/v1/maintenance-records?status=IN_PROGRESS');
    expect(list.status).toBe(200);
    expect(list.body.data.some((row: { id: string }) => row.id === maintenanceId)).toBe(true);

    const completed = await api(fieldToken, 'POST', `/api/v1/maintenance-records/${maintenanceId}/complete`, {});
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    expect(completed.body.data.status).toBe('COMPLETED');
    const afterComplete = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(afterComplete.status).toBe('AVAILABLE');
    expect(afterComplete.dispatchBlocked).toBe(false);
    expect(await raw.auditLog.count({ where: { entityId: maintenanceId, action: { startsWith: 'maintenance.' } } })).toBeGreaterThanOrEqual(3);
  });
});
