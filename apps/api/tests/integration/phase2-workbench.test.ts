/**
 * B-02 角色工作台：分阶段待办、单一状态口径、data_scope/实验区过滤、allowedActions。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { WorkbenchDTO } from '@lab/shared';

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

describeIfDb('B-02 角色工作台', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let cookie = '';
  let areaA = '';

  async function getWorkbench(query = ''): Promise<{ status: number; data: WorkbenchDTO }> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/workbench${query}`,
      headers: { cookie },
    });
    return { status: res.statusCode, data: (res.json() as { data?: WorkbenchDTO }).data as WorkbenchDTO };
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

  it('未登录 401；运营账号获得 5 个阶段分组、计数/责任人/下一步/允许动作，PENDING 语义为“待排期”', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/workbench' })).statusCode).toBe(401);
    const result = await getWorkbench();
    expect(result.status, JSON.stringify(result.data).slice(0, 400)).toBe(200);
    const data = result.data;
    expect(data.sections.map((section) => section.key)).toEqual([
      'PENDING',
      'SCHEDULED',
      'RUNNING',
      'INTERRUPTED',
      'CANCELLING',
    ]);
    expect(data.totalOpen).toBeGreaterThan(0);
    expect(data.totalOpen).toBe(data.sections.reduce((sum, section) => sum + section.count, 0));
    const pending = data.sections.find((section) => section.key === 'PENDING')!;
    expect(pending.title).toBe('待排期');
    expect(pending.count).toBeGreaterThan(0);
    expect(pending.owner).toContain('运营');
    expect(pending.nextStep.length).toBeGreaterThan(0);
    const item = pending.items[0]!;
    expect(item.status).toBe('PENDING');
    expect(item.allowedActions).toContain('SCHEDULE');
    expect(item.owner).toBe(pending.owner);
    expect(item.nextStep).toBe(pending.nextStep);
    expect(item.labArea.name.length).toBeGreaterThan(0);
    expect(item.updatedAt).toBeTruthy();
  });

  it('labAreaId 过滤 + limit 分页生效：仅返回该实验区申请，分组 items 不超过 limit', async () => {
    const filtered = await getWorkbench(`?labAreaId=${areaA}&limit=1`);
    expect(filtered.status).toBe(200);
    expect(filtered.data.totalOpen).toBeGreaterThan(0);
    for (const section of filtered.data.sections) {
      expect(section.items.length).toBeLessThanOrEqual(1);
      for (const item of section.items) expect(item.labArea.id).toBe(areaA);
    }
    expect(filtered.data.sections.filter((section) => section.count > 0).length).toBeGreaterThan(0);
  });
});
