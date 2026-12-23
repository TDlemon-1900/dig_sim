/**
 * B-03 调度中心 2.0：资源预约日历读模型（预约/维护/冲突）+ 数据范围过滤。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { SchedulingBoardDTO } from '@lab/shared';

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

describeIfDb('B-03 调度中心资源预约日历', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let cookie = '';
  let areaA = '';

  async function board(query = ''): Promise<{ status: number; data: SchedulingBoardDTO }> {
    const res = await app.inject({ method: 'GET', url: `/api/v1/scheduling/board${query}`, headers: { cookie } });
    return { status: res.statusCode, data: (res.json() as { data?: SchedulingBoardDTO }).data as SchedulingBoardDTO };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'operator', password: 'Operator@12345' },
    });
    expect(login.statusCode).toBe(200);
    cookie = (login.cookies ?? []).map((item) => `${item.name}=${item.value}`).join('; ');
    areaA = (await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } })).id;
  });

  afterAll(async () => {
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('未登录 401；运营可见窗口/资源预约/维护/冲突；资源类型完整、预约落在窗口内', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/scheduling/board' })).statusCode).toBe(401);
    const result = await board();
    expect(result.status, JSON.stringify(result.data).slice(0, 400)).toBe(200);
    const data = result.data;
    expect(new Date(data.window.endAt).getTime()).toBeGreaterThan(new Date(data.window.startAt).getTime());
    expect(data.window.dayKey).toMatch(/^\d{8}$/);
    expect(data.resources.length).toBeGreaterThan(0);
    expect(new Set(data.resources.map((row) => row.type))).toEqual(new Set(['DEVICE', 'STATION', 'SHARED_REGION']));
    const reservations = data.resources.flatMap((row) => row.reservations);
    expect(reservations.length).toBeGreaterThan(0);
    for (const reservation of reservations) {
      expect(['RESERVED', 'ACTIVE', 'HELD']).toContain(reservation.status);
      expect(new Date(reservation.reservedTo).getTime()).toBeGreaterThanOrEqual(new Date(data.window.startAt).getTime());
      expect(new Date(reservation.reservedFrom).getTime()).toBeLessThanOrEqual(new Date(data.window.endAt).getTime());
    }
    for (const row of data.maintenance) {
      expect(['PLANNED', 'IN_PROGRESS']).toContain(row.status);
    }
    expect(Array.isArray(data.conflicts)).toBe(true);
    for (const conflict of data.conflicts) {
      expect(conflict.reservationCode).toBeTruthy();
      expect(conflict.message.length).toBeGreaterThan(0);
    }
  });

  it('labAreaId 过滤生效：只返回该实验区资源；空/不存在实验室返回错误', async () => {
    const filtered = await board(`?labAreaId=${areaA}`);
    expect(filtered.status).toBe(200);
    expect(filtered.data.resources.length).toBeGreaterThan(0);
    expect(filtered.data.resources.every((row) => row.labArea.id === areaA)).toBe(true);
    expect((await board('?labAreaId=00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});
