/**
 * B-06 单一事实来源对账：只读 API + 可控漂移检测（临时设备占用指针无预约支撑）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { DataConsistencyDTO } from '@lab/shared';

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

describeIfDb('B-06 单一事实来源对账（只读）', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let cookie = '';
  let badDeviceId = '';
  const badCode = `DEV-B06-${Date.now()}`;

  async function getConsistency(): Promise<{ status: number; data: DataConsistencyDTO }> {
    const res = await app.inject({ method: 'GET', url: '/api/v1/ops/data-consistency', headers: { cookie } });
    return { status: res.statusCode, data: (res.json() as { data?: DataConsistencyDTO }).data as DataConsistencyDTO };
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
    cookie = (login.cookies ?? []).map((item) => `${item.name}=${item.value}`).join('; ');
    const area = await raw.labArea.findFirstOrThrow();
    const device = await raw.device.create({
      data: {
        code: badCode,
        name: 'B06 对账测试临时设备',
        type: 'OTHER',
        status: 'OCCUPIED',
        labAreaId: area.id,
        currentApplicationId: '00000000-0000-4000-8000-000000000001',
      },
    });
    badDeviceId = device.id;
  });

  afterAll(async () => {
    if (badDeviceId) await raw.device.deleteMany({ where: { id: badDeviceId } });
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('未登录 401；admin 获得 5 条规则与汇总；临时漂移设备被 RESOURCE_POINTER 识别为 ERROR', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/ops/data-consistency' })).statusCode).toBe(401);
    const result = await getConsistency();
    expect(result.status, JSON.stringify(result.data).slice(0, 400)).toBe(200);
    const data = result.data;
    expect(data.rules.map((rule) => rule.key)).toEqual([
      'APPLICATION_QUEUE',
      'WAIT_REASON',
      'RESOURCE_POINTER',
      'SHARED_REGION_DERIVED',
      'RUN_RESERVATION_LIFECYCLE',
    ]);
    for (const rule of data.rules) {
      expect(rule.checked).toBeGreaterThan(0);
      expect(rule.description.length).toBeGreaterThan(0);
      expect(rule.authority.length).toBeGreaterThan(0);
    }
    expect(data.summary.rules).toBe(5);
    expect(data.summary.errors).toBeGreaterThanOrEqual(1);
    expect(data.findings.length).toBe(data.summary.errors + data.summary.warnings + data.summary.infos);
    const finding = data.findings.find((item) => item.rule === 'RESOURCE_POINTER' && item.entityCode === badCode);
    expect(finding, JSON.stringify(data.findings.map((item) => item.entityCode))).toBeTruthy();
    expect(finding).toMatchObject({ severity: 'ERROR', entityType: 'Resource' });
    expect(finding?.title).toContain('无活动预约');
    expect(data.rules.find((rule) => rule.key === 'RESOURCE_POINTER')?.status).toBe('DRIFT');
  });
});
