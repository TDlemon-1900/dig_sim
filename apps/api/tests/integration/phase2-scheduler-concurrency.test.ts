/**
 * T2-15 并发验收证据：两个 Scheduler tick 同时运行（同实验区 advisory lock 串行）→ 同一申请只被排期一次、
 * 只产生一个 RESERVED 预约；无可用资源时写等待原因且不占位。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import { runSchedulerTick } from '../../src/services/scheduler';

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

const prefix = `自动化测试-SCC-${Date.now().toString(36)}`;

describeIfDb('T2-15 调度并发：双 tick 仅一次排期；无资源仅写等待原因', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let areaId = '';
  let deviceId = '';
  const appIds: string[] = [];
  let experimenterToken = '';
  let templateId = '';
  let flowId = '';
  let algorithmId = '';
  let sampleId = '';

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(res.statusCode).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  async function createApplication(name: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/experiment-applications',
      headers: { authorization: `Bearer ${experimenterToken}` },
      payload: {
        name: `${prefix}-${name}`,
        templateId,
        flowVersionId: flowId,
        algorithmVersionId: algorithmId,
        sampleId,
        labAreaId: areaId,
        priority: 'P2',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().data.id as string;
    appIds.push(id);
    return id;
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    experimenterToken = await login('experimenter', 'Experimenter@12345');
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    const tpl = await raw.experimentTemplate.findUniqueOrThrow({ where: { code: 'TPL-001' } });
    const flow = await raw.flowVersion.findFirstOrThrow({ where: { templateId: tpl.id, status: 'PUBLISHED' } });
    const alg = await raw.algorithmVersion.findFirstOrThrow({ where: { name: '抓取策略', version: '1.2.0' } });
    const smp = await raw.sample.findFirstOrThrow({ where: { code: 'SMP-001' } });
    templateId = tpl.id;
    flowId = flow.id;
    algorithmId = alg.id;
    sampleId = smp.id;
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-SCC-${Date.now().toString(36)}`,
          name: `${prefix}-可用移动机器人`,
          type: 'MOBILE_ROBOT',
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
      if (appIds.length > 0) {
        await raw.resourceReservation.deleteMany({ where: { applicationId: { in: appIds } } });
        await raw.auditLog.deleteMany({ where: { entityId: { in: appIds } } });
        await raw.experimentApplication.deleteMany({ where: { id: { in: appIds } } });
      }
      if (deviceId) {
        await raw.auditLog.deleteMany({ where: { entityId: deviceId } });
        await raw.device.deleteMany({ where: { id: deviceId } });
      }
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('并发 tick：恰一次 SCHEDULED、仅一条 RESERVED 设备预约；随后申请只写等待原因', async () => {
    const app1 = await createApplication('并发排期');
    const now = new Date();
    const results = await Promise.all([
      runSchedulerTick(raw, { areaId, applicationIds: [app1], now }),
      runSchedulerTick(raw, { areaId, applicationIds: [app1], now }),
    ]);
    const totalScheduled = results.reduce((sum, result) => sum + result.scheduled.length, 0);
    expect(totalScheduled).toBe(1);
    const row = await raw.experimentApplication.findUniqueOrThrow({ where: { id: app1 } });
    expect(row.status).toBe('SCHEDULED');
    const reservations = await raw.resourceReservation.findMany({ where: { applicationId: app1 } });
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({ status: 'RESERVED', resourceType: 'DEVICE', resourceId: deviceId });

    // 同一设备已被 app1 在窗口内 RESERVED；第二个申请本次 tick 无可用设备，只能写等待原因
    const app2 = await createApplication('等待资源');
    const third = await runSchedulerTick(raw, { areaId, applicationIds: [app2], now });
    expect(third.scheduled).toHaveLength(0);
    expect(third.waiting).toBe(1);
    const waiting = await raw.experimentApplication.findUniqueOrThrow({ where: { id: app2 } });
    expect(waiting.status).toBe('PENDING');
    expect(waiting.waitReasonCode).toBeTruthy();
    expect(await raw.resourceReservation.count({ where: { applicationId: app2 } })).toBe(0);
    const queue = await raw.queueEntry.findFirstOrThrow({ where: { applicationId: app2 } });
    expect(queue.status).toBe('WAITING');
    expect(queue.waitReasonCode).toBeTruthy();
    expect(await raw.resourceReservation.count({ where: { applicationId: app1 } })).toBe(1);
  });
});
