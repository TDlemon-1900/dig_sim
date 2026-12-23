/**
 * T2-35 起步：Idempotency-Key 中间件（首次创建 / 同键重放 / 异载荷冲突 / 失败可重试）。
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
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

describeIfDb('T2-35 Idempotency-Key 中间件', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let fieldToken = '';
  let actorId = '';
  let deviceId = '';
  const idempotencyKeys: string[] = [];

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(res.statusCode).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    fieldToken = await login('field', 'Field@12345');
    actorId = (await raw.user.findUniqueOrThrow({ where: { username: 'field' } })).id;
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-IDEM-${suffix}`,
          name: '自动化测试-幂等设备',
          type: 'CAMERA',
          labAreaId: area.id,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      const records = await raw.maintenanceRecord.findMany({ where: { resourceId: deviceId }, select: { id: true } });
      const entityIds = [deviceId, ...records.map((row) => row.id)];
      await raw.auditLog.deleteMany({ where: { entityId: { in: entityIds } } });
      await raw.maintenanceRecord.deleteMany({ where: { resourceId: deviceId } });
      if (idempotencyKeys.length > 0) {
        await raw.idempotencyRecord.deleteMany({ where: { idempotencyKey: { in: idempotencyKeys } } });
      }
      await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('首次创建记录 → 同键同载荷重放原响应且不重复创建；同键异载荷 → 409', async () => {
    const key = `IDEM-${suffix}-A`;
    idempotencyKeys.push(key);
    const payload = { resourceType: 'DEVICE', resourceId: deviceId, reason: `自动化测试-幂等维护 ${suffix}` };
    const headers = { authorization: `Bearer ${fieldToken}`, 'idempotency-key': key };
    const first = await app.inject({ method: 'POST', url: '/api/v1/maintenance-records', payload, headers });
    expect(first.statusCode, first.body).toBe(201);
    const created = first.json().data;
    const second = await app.inject({ method: 'POST', url: '/api/v1/maintenance-records', payload, headers });
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(await raw.maintenanceRecord.count({ where: { resourceId: deviceId } })).toBe(1);

    const stored = await raw.idempotencyRecord.findMany({
      where: { actorId, idempotencyKey: key },
      select: { status: true, httpStatus: true, responseSnapshot: true },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ status: 'COMPLETED', httpStatus: 201 });
    expect(JSON.stringify(stored[0]!.responseSnapshot)).toContain(created.code);

    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/v1/maintenance-records',
      payload: { ...payload, reason: '不同载荷同键' },
      headers,
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error.code).toBe('CONFLICT');
    expect(await raw.maintenanceRecord.count({ where: { resourceId: deviceId } })).toBe(1);

    // T2-33×T2-35：会话被撤销后，旧 token 不得重放已存储的成功响应
    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${fieldToken}` },
    });
    expect(logout.statusCode).toBe(200);
    const replayAfterLogout = await app.inject({
      method: 'POST',
      url: '/api/v1/maintenance-records',
      payload,
      headers,
    });
    expect(replayAfterLogout.statusCode).toBe(401);
  });
});
