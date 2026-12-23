/**
 * B-04 实验执行工作台数据：详情 DTO 增加 reservations（预约资源），供阶段化工作台展示。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { ExperimentApplicationDetailDTO } from '@lab/shared';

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

describeIfDb('B-04 实验执行工作台详情', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let cookie = '';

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
  });

  afterAll(async () => {
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('详情返回 reservations 预约资源（code/resourceType/resourceName/time/status/capacitySlot），并保留 allowedActions/steps', async () => {
    const reservation = await raw.resourceReservation.findFirst({
      where: { applicationId: { not: null } },
      orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
    });
    expect(reservation?.applicationId).toBeTruthy();
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/experiment-applications/${reservation!.applicationId}`,
      headers: { cookie },
    });
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    const detail = res.json().data as ExperimentApplicationDetailDTO;
    expect(Array.isArray(detail.reservations)).toBe(true);
    expect(detail.reservations.length).toBeGreaterThan(0);
    const matched = detail.reservations.find((row) => row.id === reservation!.id);
    expect(matched).toBeTruthy();
    expect(matched).toMatchObject({
      code: reservation!.code,
      resourceId: reservation!.resourceId,
      resourceType: reservation!.resourceType,
      status: reservation!.status,
      capacitySlot: reservation!.capacitySlot,
    });
    expect(matched?.reservedFrom).toBe(reservation!.reservedFrom.toISOString());
    expect(matched?.reservedTo).toBe(reservation!.reservedTo.toISOString());
    expect(Array.isArray(detail.allowedActions)).toBe(true);
    expect(Array.isArray(detail.steps)).toBe(true);
  });
});
