/**
 * 数字孪生实时仿真：虚拟时钟推演窗口、状态随时间变化、只读接口。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { TwinSimulationDTO } from '@lab/shared';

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

describeIfDb('数字孪生调度实时仿真 API', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let token = '';
  let areaId = '';
  let areaCode = '';

  async function getSim(query = ''): Promise<{ status: number; body: Record<string, unknown>; data: TwinSimulationDTO }> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/twin/simulation?labAreaId=${encodeURIComponent(areaId)}${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const json = res.json() as { data?: TwinSimulationDTO; error?: unknown };
    return { status: res.statusCode, body: json as Record<string, unknown>, data: json.data as TwinSimulationDTO };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'Admin@12345' },
    });
    expect(login.statusCode).toBe(200);
    token = (login.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    areaCode = area.code;
  });

  afterAll(async () => {
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('未登录 401；管理员获得窗口/应用/队列/规则；缺省 at=窗口起点；非法 at 400', async () => {
    const unauth = await app.inject({
      method: 'GET',
      url: `/api/v1/twin/simulation?labAreaId=${areaId}`,
    });
    expect(unauth.statusCode).toBe(401);
    const first = await getSim();
    expect(first.status, JSON.stringify(first.body).slice(0, 500)).toBe(200);
    const data = first.data;
    expect(data.labArea.code).toBe(areaCode);
    expect(data.simulation.boundary).toContain('非现场');
    expect(data.simulation.window.endAt > data.simulation.window.startAt).toBe(true);
    expect(data.simulation.virtualAt).toBe(data.simulation.window.startAt);
    expect(data.applications.length).toBeGreaterThan(0);
    expect(data.rules.length).toBeGreaterThanOrEqual(4);
    expect(data.queue.length).toBe(data.metrics.waiting);
    expect(data.metrics.total).toBe(data.applications.length);
    expect(data.devices.length).toBeGreaterThan(0);
    expect(data.events.length).toBeGreaterThan(0);
    const bad = await app.inject({
      method: 'GET',
      url: `/api/v1/twin/simulation?labAreaId=${areaId}&at=not-a-date`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('虚拟时钟推进：窗口起点无运行申请 → RUNNING 申请在开始时间后推演为 RUNNING，设备占用同步变化；越界 at 夹到窗口', async () => {
    const first = await getSim();
    expect(first.status).toBe(200);
    const data = first.data;
    const running = data.applications.find(
      (row) => row.sourceStatus === 'RUNNING' && row.startAt && row.endAt,
    );
    expect(running, '种子数据中应有 RUNNING 申请以验证仿真推进').toBeTruthy();
    expect(running!.simulatedStatus).not.toBe('RUNNING');
    const duringAt = new Date(new Date(running!.startAt!).getTime() + 60_000).toISOString();
    const during = await getSim(`&at=${encodeURIComponent(duringAt)}`);
    expect(during.status, JSON.stringify(during.body).slice(0, 500)).toBe(200);
    const after = during.data.applications.find((row) => row.id === running!.id);
    expect(after?.simulatedStatus).toBe('RUNNING');
    expect(after?.progress).toBeGreaterThan(0);
    expect(during.data.metrics.running).toBeGreaterThanOrEqual(1);
    expect(during.data.metrics.occupiedDevices).toBeGreaterThan(0);
    expect(during.data.devices.some((device) => device.currentApplicationCode === running!.code)).toBe(true);
    expect(during.data.queue.some((item) => item.code === running!.code)).toBe(false);

    const beforeAll = await getSim('&at=1999-01-01T00:00:00.000Z');
    expect(beforeAll.data.simulation.virtualAt).toBe(beforeAll.data.simulation.window.startAt);
    const afterAll = await getSim('&at=2099-01-01T00:00:00.000Z');
    expect(afterAll.data.simulation.virtualAt).toBe(afterAll.data.simulation.window.endAt);
    expect(afterAll.data.metrics.completed).toBeGreaterThanOrEqual(1);
  });
});
