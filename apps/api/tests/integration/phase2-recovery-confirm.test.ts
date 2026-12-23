/**
 * T2-22：R4 设备恢复确认（安全联锁/人工接管阻断不得被 RESUME 或自动 heartbeat 清除）。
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

describeIfDb('T2-22 R4 设备恢复确认', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let fieldToken = '';
  let deviceId = '';
  let areaId = '';

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(res.statusCode).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    fieldToken = await login('field', 'Field@12345');
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-RCV-${suffix}`,
          name: '自动化测试-恢复确认设备',
          type: 'CAMERA',
          labAreaId: areaId,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
          dispatchBlocked: true,
          blockReason: 'SAFETY_INTERLOCK',
          blockedBy: 'system:if01',
          blockedAt: new Date(),
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      await raw.auditLog.deleteMany({ where: { entityId: deviceId } });
      await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('需要显式 confirmation=true（否则 400）；FIELD 确认后清除 SAFETY_INTERLOCK 并写审计；重复确认 409', async () => {
    const invalid = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${deviceId}/recovery-confirm`,
      headers: { authorization: `Bearer ${fieldToken}` },
      payload: { confirmation: false },
    });
    expect(invalid.statusCode).toBe(400);

    const okRes = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${deviceId}/recovery-confirm`,
      headers: { authorization: `Bearer ${fieldToken}` },
      payload: { confirmation: true, note: '现场确认联锁复位、区域内无人员' },
    });
    expect(okRes.statusCode, okRes.body).toBe(200);
    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.dispatchBlocked).toBe(false);
    expect(device.blockReason).toBeNull();
    expect(device.blockedBy).toBeNull();
    const audit = await raw.auditLog.findFirst({
      where: { entityId: deviceId, action: 'device.recovery_confirm' },
    });
    expect(audit?.actorName).toBe('李现场');
    expect(JSON.stringify(audit?.details)).toContain('SAFETY_INTERLOCK');

    const again = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${deviceId}/recovery-confirm`,
      headers: { authorization: `Bearer ${fieldToken}` },
      payload: { confirmation: true },
    });
    expect(again.statusCode).toBe(409);
  });

  it('人工接管仍 STARTED（manualTakeover=true）时不得确认恢复；仅 ENDED 后可确认', async () => {
    await raw.device.update({
      where: { id: deviceId },
      data: {
        dispatchBlocked: true,
        blockReason: 'MANUAL_TAKEOVER',
        blockedBy: 'system:if01',
        manualTakeover: true,
        takeoverBy: '现场张工',
        takeoverAt: new Date(),
      },
    });
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${deviceId}/recovery-confirm`,
      headers: { authorization: `Bearer ${fieldToken}` },
      payload: { confirmation: true },
    });
    expect(blocked.statusCode).toBe(409);
    await raw.device.update({ where: { id: deviceId }, data: { manualTakeover: false } });
    const okRes = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${deviceId}/recovery-confirm`,
      headers: { authorization: `Bearer ${fieldToken}` },
      payload: { confirmation: true },
    });
    expect(okRes.statusCode, okRes.body).toBe(200);
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).dispatchBlocked).toBe(false);
  });
});
