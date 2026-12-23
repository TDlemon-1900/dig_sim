/**
 * T2-30 集成测试：认证上下文按 DB（user_role / project_member / 活动工单）计算 data_scope，
 * 列表、详情、仪表盘统一口径；FIELD 辖区、R1 仅本人、R7 项目只读、R8 无工单 403。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const users = await prisma.user.count();
    await prisma.$disconnect();
    return users > 0;
  } catch {
    return false;
  }
})();
const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('T2-30 集成：统一 data_scope（列表/详情/仪表盘）', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  const tokens: Record<string, string> = {};
  let areaA: { id: string };
  let areaB: { id: string };
  let appA: { id: string };
  let appB: { id: string };
  let experimenterId: string;

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password },
    });
    expect(res.statusCode, `login ${username}: ${res.body}`).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  async function get(token: string, url: string) {
    const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.json() };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const [a, b] = await Promise.all([
      raw.labArea.findFirstOrThrow({ where: { code: 'AREA-A' } }),
      raw.labArea.findFirstOrThrow({ where: { code: 'AREA-B' } }),
    ]);
    areaA = a;
    areaB = b;
    appA = await raw.experimentApplication.findFirstOrThrow({ where: { labAreaId: a.id } });
    appB = await raw.experimentApplication.findFirstOrThrow({ where: { labAreaId: b.id } });
    experimenterId = (await raw.user.findUniqueOrThrow({ where: { username: 'experimenter' } })).id;
    for (const [username, password] of [
      ['field', 'Field@12345'],
      ['researcher', 'Researcher@12345'],
      ['experimenter', 'Experimenter@12345'],
      ['delivery_lead', 'Delivery@12345'],
      ['implementer', 'Implementer@12345'],
    ] as const) {
      tokens[username] = await login(username, password);
    }
  });

  afterAll(async () => {
    await app.close();
    await raw.$disconnect();
  });

  it('FIELD：列表仅辖区 A 区，B 区详情 403，A 区详情 200', async () => {
    const list = await get(tokens['field']!, '/api/v1/experiment-applications?page=1&pageSize=100');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);
    expect(
      list.body.data.every((row: { labArea: { id: string } }) => row.labArea.id === areaA.id),
    ).toBe(true);
    expect(list.body.meta.total).toBe(await raw.experimentApplication.count({ where: { labAreaId: areaA.id } }));

    expect((await get(tokens['field']!, `/api/v1/experiment-applications/${appA.id}`)).status).toBe(200);
    const bDetail = await get(tokens['field']!, `/api/v1/experiment-applications/${appB.id}`);
    expect(bDetail.status).toBe(403);
    expect(bDetail.body.error.code).toBe('FORBIDDEN');
  });

  it('RESEARCHER：项目内可读 A/B 两区；EXPERIMENTER：仅本人申请', async () => {
    const researcher = await get(tokens['researcher']!, '/api/v1/experiment-applications?page=1&pageSize=100');
    expect(researcher.status).toBe(200);
    expect(researcher.body.meta.total).toBe(await raw.experimentApplication.count());
    expect((await get(tokens['researcher']!, `/api/v1/experiment-applications/${appB.id}`)).status).toBe(200);

    const exp = await get(tokens['experimenter']!, '/api/v1/experiment-applications?page=1&pageSize=100');
    expect(exp.status).toBe(200);
    expect(exp.body.data.length).toBeGreaterThan(0);
    expect(
      exp.body.data.every((row: { applicant: { id: string } }) => row.applicant.id === experimenterId),
    ).toBe(true);
    expect(exp.body.meta.total).toBe(
      await raw.experimentApplication.count({ where: { applicantId: experimenterId } }),
    );
  });

  it('FIELD 设备/告警/孪生同口径：仅辖区 A 区；跨区设备详情/孪生 403', async () => {
    const devices = await get(tokens['field']!, '/api/v1/devices?page=1&pageSize=100');
    expect(devices.status).toBe(200);
    expect(devices.body.meta.total).toBe(await raw.device.count({ where: { labAreaId: areaA.id } }));
    expect(devices.body.data.every((row: { labAreaId: string }) => row.labAreaId === areaA.id)).toBe(true);
    const bDevice = await raw.device.findFirstOrThrow({ where: { labAreaId: areaB.id } });
    expect((await get(tokens['field']!, `/api/v1/devices/${bDevice.id}`)).status).toBe(403);
    expect((await get(tokens['field']!, `/api/v1/twin/map?labAreaId=${areaB.id}`)).status).toBe(403);
    expect((await get(tokens['field']!, `/api/v1/twin/map?labAreaId=${areaA.id}`)).status).toBe(200);

    const alerts = await get(tokens['field']!, '/api/v1/alerts?page=1&pageSize=100');
    expect(alerts.status).toBe(200);
    const alertRows = await raw.alertRecord.findMany({
      select: {
        application: { select: { labAreaId: true } },
        device: { select: { labAreaId: true } },
        interruption: { select: { run: { select: { labAreaId: true } } } },
      },
    });
    const expected = alertRows.filter(
      (row) =>
        row.application?.labAreaId === areaA.id ||
        row.device?.labAreaId === areaA.id ||
        row.interruption?.run.labAreaId === areaA.id,
    ).length;
    expect(alerts.body.meta.total).toBe(expected);
  });

  it('EXPERIMENTER 的设备/孪生为参考数据（OWN 不屏蔽参考设备）', async () => {
    expect((await get(tokens['experimenter']!, '/api/v1/devices?page=1&pageSize=100')).status).toBe(200);
    expect((await get(tokens['experimenter']!, `/api/v1/twin/map?labAreaId=${areaA.id}`)).status).toBe(200);
  });

  it('DELIVERY_LEAD（R7）：项目内只读 + ticket:approve，不能执行排期；IMPLEMENTER（R8）无工单 403', async () => {
    const me = await get(tokens['delivery_lead']!, '/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.role.code).toBe('DELIVERY_LEAD');
    expect(me.body.data.user.permissions).toHaveLength(10);
    expect(me.body.data.user.permissions).toContain('ticket:approve');
    expect(me.body.data.user.permissions).not.toContain('experiment:schedule');
    const list = await get(tokens['delivery_lead']!, '/api/v1/experiment-applications?page=1&pageSize=100');
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBe(await raw.experimentApplication.count());
    const schedule = await app.inject({
      method: 'POST',
      url: `/api/v1/experiment-applications/${appA.id}/actions`,
      headers: { authorization: `Bearer ${tokens['delivery_lead']}` },
      payload: { action: 'INTERRUPT', note: 'R7 不应有业务写权' },
    });
    expect(schedule.statusCode).toBe(403);

    expect((await get(tokens['implementer']!, '/api/v1/auth/me')).body.data.user.permissions).toEqual([
      'ticket:request',
    ]);
    expect((await get(tokens['implementer']!, '/api/v1/experiment-applications')).status).toBe(403);
  });

  it('DASHBOARD 与列表同口径：FIELD 的 applicationsTotal=辖区申请数；EXPERIMENTER 仅本人', async () => {
    const fieldSummary = await get(tokens['field']!, '/api/v1/dashboard/summary');
    expect(fieldSummary.status).toBe(200);
    expect(fieldSummary.body.data.stats.applicationsTotal).toBe(
      await raw.experimentApplication.count({ where: { labAreaId: areaA.id } }),
    );
    const expSummary = await get(tokens['experimenter']!, '/api/v1/dashboard/summary');
    expect(expSummary.status).toBe(200);
    expect(expSummary.body.data.stats.applicationsTotal).toBe(
      await raw.experimentApplication.count({ where: { applicantId: experimenterId } }),
    );
  });
});
