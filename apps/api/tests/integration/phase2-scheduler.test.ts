/**
 * T2-15/16/17 集成测试：Scheduler tick（排期即预约）、幂等、优先级审计、改期释放重排。
 * 测试使用唯一数据并在 afterAll 清理，不改变种子状态。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import { runSchedulerTick } from '../../src/services/scheduler';
import { processSchedulingOutbox } from '../../src/lib/outbox';
import { runLinkSweeper } from '../../src/services/link-sweeper';
import { SimulatorIf01Adapter } from '../../src/services/if01/simulator';
import { ingestIf01Event } from '../../src/services/field-ingestion';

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

const PREFIX = `自动化测试-SCH-`;
const suffix = Date.now().toString(36);

describeIfDb('T2-15/16/17 调度器：自动排期、预约、改期重排、优先级审计', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let areaId = '';
  let deviceId = '';
  let appId = '';
  let operatorToken = '';
  let experimenterToken = '';
  let adminToken = '';
  let fieldToken = '';
  let maintenanceId = '';

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(res.statusCode, `login ${username}`).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  async function api(token: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) {
    const res = await app.inject({
      method,
      url,
      payload: payload as object | undefined,
      headers: { authorization: `Bearer ${token}` },
    });
    let body: unknown = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = null;
    }
    return { status: res.statusCode, body: body as Record<string, any> };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    operatorToken = await login('operator', 'Operator@12345');
    experimenterToken = await login('experimenter', 'Experimenter@12345');
    adminToken = await login('admin', 'Admin@12345');
    fieldToken = await login('field', 'Field@12345');

    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    const tpl = await raw.experimentTemplate.findUniqueOrThrow({ where: { code: 'TPL-001' } });
    const flow = await raw.flowVersion.findFirstOrThrow({
      where: { templateId: tpl.id, status: 'PUBLISHED' },
    });
    const alg = await raw.algorithmVersion.findFirstOrThrow({ where: { name: '抓取策略', version: '1.2.0' } });
    const smp = await raw.sample.findFirstOrThrow({ where: { code: 'SMP-001' } });

    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-SCH-${suffix}`,
          name: `${PREFIX}可用移动机器人-${suffix}`,
          type: 'MOBILE_ROBOT',
          model: 'SchedulerTest',
          labAreaId: areaId,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
          dispatchBlocked: false,
        },
      })
    ).id;

    const created = await api(experimenterToken, 'POST', '/api/v1/experiment-applications', {
      name: `${PREFIX}申请-${suffix}`,
      templateId: tpl.id,
      flowVersionId: flow.id,
      algorithmVersionId: alg.id,
      sampleId: smp.id,
      labAreaId: areaId,
      priority: 'P3',
      note: `automated scheduler test ${suffix}`,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    appId = created.body.data.id as string;
  });

  afterAll(async () => {
    if (raw) {
      if (appId) {
        await raw.resourceReservation.deleteMany({ where: { applicationId: appId } });
        await raw.fieldEvent.deleteMany({ where: { deviceId } });
        await raw.alertRecord.deleteMany({ where: { OR: [{ applicationId: appId }, { deviceId }] } });
        await raw.interruptionRecord.deleteMany({ where: { run: { applicationId: appId } } });
        await raw.auditLog.deleteMany({
          where: { entityId: { in: [appId, deviceId, maintenanceId].filter(Boolean) } },
        });
        await raw.outboxEvent.deleteMany({
          where: { aggregateId: { in: [appId, deviceId, maintenanceId].filter(Boolean) } },
        });
        await raw.experimentApplication.deleteMany({ where: { id: appId } });
      }
      if (maintenanceId) await raw.maintenanceRecord.deleteMany({ where: { id: maintenanceId } });
      if (deviceId) await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('优先级调整（R3）：P3→P1 审计留痕；非 PENDING/SCHEDULED 拒绝', async () => {
    const res = await api(operatorToken, 'PATCH', `/api/v1/experiment-applications/${appId}/priority`, {
      priority: 'P1',
      note: '自动化测试调优先级',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.priority).toBe('P1');
    expect((await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } })).priority).toBe('P1');
    const audit = await raw.auditLog.findFirst({
      where: { entityId: appId, action: 'experiment.priority' },
    });
    expect(audit?.summary).toContain('P3 → P1');
  });

  it('维护阻断→完成恢复→Outbox replan 自动重排：先写 DEVICE_MAINTENANCE 等待原因，恢复后 PENDING→SCHEDULED + RESERVED + 审计；重复 tick 幂等', async () => {
    // 维护阻断：设备进入 MAINTENANCE 后 tick 不得排期，只写可追溯等待原因
    const maintenance = await api(fieldToken, 'POST', '/api/v1/maintenance-records', {
      resourceType: 'DEVICE',
      resourceId: deviceId,
      reason: '自动化测试：调度前维护',
    });
    expect(maintenance.status, JSON.stringify(maintenance.body)).toBe(201);
    maintenanceId = maintenance.body.data.id as string;
    expect((await api(fieldToken, 'POST', `/api/v1/maintenance-records/${maintenanceId}/start`, {})).status).toBe(200);
    const blocked = await runSchedulerTick(raw, { areaId, applicationIds: [appId], now: new Date() });
    expect(blocked.scheduled).toHaveLength(0);
    expect(blocked.waiting).toBe(1);
    const blockedApp = await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } });
    expect(blockedApp.status).toBe('PENDING');
    expect(blockedApp.waitReasonCode).toBe('DEVICE_MAINTENANCE');
    expect(await raw.resourceReservation.count({ where: { applicationId: appId } })).toBe(0);

    // 维护完成（恢复确认）→ 同事务写 scheduling.replan Outbox → Worker 消费后自动重排（replan）
    const completed = await api(fieldToken, 'POST', `/api/v1/maintenance-records/${maintenanceId}/complete`, {});
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    const now = new Date();
    const replanEvent = await raw.outboxEvent.findFirstOrThrow({
      where: { eventType: 'scheduling.replan', aggregateId: maintenanceId },
    });
    expect(replanEvent.status).toBe('PENDING');
    const drained = await processSchedulingOutbox(raw, now);
    expect(drained.processed).toBeGreaterThanOrEqual(1);
    expect(drained.published).toBeGreaterThanOrEqual(1);
    const updated = await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } });
    expect(updated.status).toBe('SCHEDULED');
    expect(updated.waitReasonCode).toBeNull();
    const queue = await raw.queueEntry.findFirstOrThrow({ where: { applicationId: appId } });
    expect(queue.status).toBe('SCHEDULED');
    const reservations = await raw.resourceReservation.findMany({ where: { applicationId: appId } });
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({
      status: 'RESERVED',
      resourceType: 'DEVICE',
      resourceId: deviceId,
      source: 'SCHEDULER',
      capacitySlot: 1,
    });
    const audit = await raw.auditLog.findFirst({ where: { entityId: appId, action: 'scheduler.schedule' } });
    expect(audit?.actorName).toBe('系统调度');
    expect((await raw.outboxEvent.findUniqueOrThrow({ where: { id: replanEvent.id } })).status).toBe('PUBLISHED');

    const second = await runSchedulerTick(raw, { areaId, applicationIds: [appId], now });
    expect(second.scanned).toBe(0);
    expect(second.scheduled).toHaveLength(0);
    expect(await raw.resourceReservation.count({ where: { applicationId: appId } })).toBe(1);
  });

  it('队列视图（R3）返回排队位置/预约；改期：释放 RESERVED→PENDING→WAITING（历史保留）→ 再排期', async () => {
    const queueView = await api(operatorToken, 'GET', `/api/v1/scheduling/queue?labAreaId=${areaId}&status=SCHEDULED`);
    expect(queueView.status).toBe(200);
    const item = queueView.body.data.find((row: { applicationId: string }) => row.applicationId === appId);
    expect(item).toBeTruthy();
    expect(item.reservation.resourceId).toBe(deviceId);
    expect(item.reservation.status).toBe('RESERVED');

    const reschedule = await api(experimenterToken, 'POST', `/api/v1/experiment-applications/${appId}/reschedule`, {
      note: '自动化测试改期',
    });
    expect(reschedule.status, JSON.stringify(reschedule.body)).toBe(200);
    expect(reschedule.body.data.status).toBe('PENDING');
    const after = await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } });
    expect(after.status).toBe('PENDING');
    const released = await raw.resourceReservation.findMany({ where: { applicationId: appId } });
    expect(released).toHaveLength(1);
    expect(released[0]!.status).toBe('RELEASED');
    expect(released[0]!.releaseReason).toBe('RESCHEDULE');
    const firstReservationCode = released[0]!.code;
    const waiting = await raw.queueEntry.findFirstOrThrow({ where: { applicationId: appId } });
    expect(waiting.status).toBe('WAITING');
    expect(await raw.auditLog.count({ where: { entityId: appId, action: 'experiment.reschedule' } })).toBe(1);

    // 通过运维 API 再触发 tick（需 ops:manage）
    const tick = await api(adminToken, 'POST', '/api/v1/scheduling/tick', {
      areaId,
      applicationIds: [appId],
    });
    expect(tick.status, JSON.stringify(tick.body)).toBe(200);
    expect(tick.body.data.scheduled).toHaveLength(1);
    expect(tick.body.data.scheduled[0].reservationCode).not.toBe(firstReservationCode);
    const rescheduleEvent = await raw.outboxEvent.findFirst({
      where: { eventType: 'scheduling.replan', aggregateId: appId },
    });
    expect(rescheduleEvent?.status).toBe('PENDING');
    const drained = await processSchedulingOutbox(raw, new Date());
    expect(drained.processed).toBeGreaterThanOrEqual(1);
    expect((await raw.outboxEvent.findUniqueOrThrow({ where: { id: rescheduleEvent!.id } })).status).toBe('PUBLISHED');
    const history = await raw.resourceReservation.findMany({
      where: { applicationId: appId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(history.map((r) => r.status).sort()).toEqual(['RELEASED', 'RESERVED']);
  });

  it('START 承接排期阶段 RESERVED 设备预约：同一预约转 ACTIVE，不新建重叠预约', async () => {
    const start = await api(operatorToken, 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
      action: 'START',
      note: '自动化测试：承接排期预约开工',
    });
    expect(start.status, JSON.stringify(start.body?.error ?? {})).toBe(200);
    expect(start.body.data.status).toBe('RUNNING');
    const deviceReservations = await raw.resourceReservation.findMany({
      where: { applicationId: appId, resourceType: 'DEVICE' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(deviceReservations).toHaveLength(2);
    expect(deviceReservations.map((r) => r.status).sort()).toEqual(['ACTIVE', 'RELEASED']);
    const active = deviceReservations.find((r) => r.status === 'ACTIVE')!;
    expect(active.resourceId).toBe(deviceId);
    expect(active.runId).not.toBeNull();
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).status).toBe('OCCUPIED');
    // B-06：START 后活动队列项应收敛，避免 RUNNING/INTERRUPTED 残留 SCHEDULED 队列项。
    const queueEntries = await raw.queueEntry.findMany({ where: { applicationId: appId } });
    expect(queueEntries.filter((entry) => ['WAITING', 'SCHEDULED'].includes(entry.status))).toHaveLength(0);
    expect(queueEntries.some((entry) => entry.status === 'CANCELLED')).toBe(true);
  });

  it('设备心跳超时 → sweeper 领域投影：RUNNING→INTERRUPTED、资源 HELD、中断 PENDING_VERIFY、告警关联', async () => {
    await raw.device.update({
      where: { id: deviceId },
      data: { lastHeartbeatAt: new Date(Date.now() - 60_000), connectivity: 'ONLINE' },
    });
    const before = await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } });
    expect(before.status).toBe('RUNNING');
    const swept = await runLinkSweeper(raw, { now: new Date(), deviceIds: [deviceId], timeoutMs: 15_000 });
    expect(swept.markedLost.some((row) => row.deviceId === deviceId)).toBe(true);
    expect(swept.interruptedApplications.some((row) => row.applicationId === appId)).toBe(true);

    const after = await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } });
    expect(after.status).toBe('INTERRUPTED');
    const run = await raw.experimentRun.findUniqueOrThrow({ where: { applicationId: appId } });
    expect(run.status).toBe('INTERRUPTED');
    const interruption = await raw.interruptionRecord.findFirstOrThrow({
      where: { runId: run.id, status: 'PENDING_VERIFY' },
    });
    expect(interruption).toMatchObject({ type: 'LINK_LOST', origin: 'SYSTEM_LINK_SWEEPER', resourceHoldFlag: true });
    const heldReservations = await raw.resourceReservation.findMany({
      where: { applicationId: appId },
      orderBy: [{ resourceType: 'asc' }, { id: 'asc' }],
    });
    expect(heldReservations.length).toBeGreaterThanOrEqual(1);
    expect(heldReservations.some((row) => row.status === 'HELD')).toBe(true);
    expect(
      await raw.resourceReservation.count({
        where: { applicationId: appId, status: { in: ['ACTIVE', 'RESERVED'] } },
      }),
    ).toBe(0);
    const alert = await raw.alertRecord.findFirst({
      where: { interruptionId: interruption.id, deviceId },
    });
    expect(alert?.status).toBe('OPEN');
    const lostDevice = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(lostDevice.connectivity).toBe('LOST');
    expect(lostDevice.dispatchBlocked).toBe(true);
    expect(lostDevice.blockReason).toBe('LOST');
    // 重复 sweep 不重复中断/不重复建告警
    const again = await runLinkSweeper(raw, { now: new Date(), deviceIds: [deviceId], timeoutMs: 15_000 });
    expect(again.markedLost).toHaveLength(0);
    expect(await raw.interruptionRecord.count({ where: { runId: run.id } })).toBe(1);
  });

  it('R4 恢复链路：心跳恢复 ONLINE（仍阻断）→ FIELD RESUME → RUNNING、中断/告警 RESOLVED、预约 ACTIVE、解除阻断', async () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId }] });
    const heartbeat = sim.heartbeat(deviceId)!;
    const ingested = await ingestIf01Event(raw, heartbeat, { receivedAt: new Date() });
    expect(ingested.status).toBe('PROCESSED');
    const afterHeartbeat = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(afterHeartbeat.connectivity).toBe('ONLINE');
    expect(afterHeartbeat.dispatchBlocked).toBe(true); // 心跳恢复不自动清阻断

    const resume = await api(fieldToken, 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
      action: 'RESUME',
      note: '自动化测试：现场核实后恢复',
    });
    expect(resume.status, JSON.stringify(resume.body?.error ?? {})).toBe(200);
    expect(resume.body.data.status).toBe('RUNNING');
    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.connectivity).toBe('ONLINE');
    expect(device.dispatchBlocked).toBe(false);
    const run = await raw.experimentRun.findUniqueOrThrow({ where: { applicationId: appId } });
    expect(run.status).toBe('RUNNING');
    expect(
      await raw.interruptionRecord.count({
        where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
      }),
    ).toBe(0);
    expect(
      await raw.alertRecord.count({ where: { applicationId: appId, status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
    ).toBe(0);
    expect(await raw.resourceReservation.count({ where: { applicationId: appId, status: 'HELD' } })).toBe(0);
    expect(await raw.resourceReservation.count({ where: { applicationId: appId, status: 'ACTIVE' } })).toBeGreaterThanOrEqual(1);
  });

  it('M10 安全联锁 TRIGGERED → RUNNING 申请自动 INTERRUPTED/HELD/SAFETY_INTERLOCK；R4 确认+RESUME 恢复 RUNNING', async () => {
    expect((await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } })).status).toBe('RUNNING');
    const triggered = await ingestIf01Event(
      raw,
      {
        messageType: 'M10',
        messageId: `SIM-M10-TRIG-${suffix}`,
        scopeId: deviceId,
        interlockCode: 'E-STOP-SCH',
        interlockState: 'TRIGGERED',
        severity: 'CRITICAL',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(triggered.status).toBe('PROCESSED');
    expect((await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } })).status).toBe('INTERRUPTED');
    const run = await raw.experimentRun.findUniqueOrThrow({ where: { applicationId: appId } });
    expect(run.status).toBe('INTERRUPTED');
    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.dispatchBlocked).toBe(true);
    expect(device.blockReason).toBe('SAFETY_INTERLOCK');
    const interruption = await raw.interruptionRecord.findFirstOrThrow({
      where: { runId: run.id, status: 'PENDING_VERIFY', type: 'SAFETY_INTERLOCK' },
    });
    expect(interruption.origin).toBe('IF01_M10_SAFETY_INTERLOCK');
    expect(
      await raw.alertRecord.count({ where: { interruptionId: interruption.id, status: 'OPEN' } }),
    ).toBe(1);
    expect(await raw.resourceReservation.count({ where: { applicationId: appId, status: { in: ['ACTIVE', 'RESERVED'] } } })).toBe(0);

    const confirmed = await api(fieldToken, 'POST', `/api/v1/devices/${deviceId}/recovery-confirm`, {
      confirmation: true,
      note: '自动化测试：联锁已复位并现场确认',
    });
    expect(confirmed.status, JSON.stringify(confirmed.body?.error ?? {})).toBe(200);
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).dispatchBlocked).toBe(false);
    // 仅确认设备恢复，不自动恢复申请
    expect((await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } })).status).toBe('INTERRUPTED');

    const resume = await api(fieldToken, 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
      action: 'RESUME',
      note: '自动化测试：安全联锁核实恢复',
    });
    expect(resume.status, JSON.stringify(resume.body?.error ?? {})).toBe(200);
    expect((await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } })).status).toBe('RUNNING');
    expect((await raw.experimentRun.findUniqueOrThrow({ where: { applicationId: appId } })).status).toBe('RUNNING');
  });

  it('M06 FAILED 活动步骤 → 运行级 INTERRUPTED / 资源 HELD / STEP_FAILED 中断记录 / 告警', async () => {
    expect((await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } })).status).toBe('RUNNING');
    const runBefore = await raw.experimentRun.findUniqueOrThrow({ where: { applicationId: appId } });
    const activeTask = await raw.dispatchTask.findFirstOrThrow({
      where: { runId: runBefore.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    expect(activeTask.dispatchKey).toBeTruthy();
    const result = await ingestIf01Event(
      raw,
      {
        messageType: 'M06',
        eventId: `SIM-M06-FAIL-${suffix}`,
        dispatchKey: activeTask.dispatchKey!,
        phase: 'FAILED',
        result: { reason: 'simulated failure' },
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(result.status).toBe('PROCESSED');
    const runAfter = await raw.experimentRun.findUniqueOrThrow({ where: { applicationId: appId } });
    const appAfter = await raw.experimentApplication.findUniqueOrThrow({ where: { id: appId } });
    expect(appAfter.status).toBe('INTERRUPTED');
    expect(runAfter.status).toBe('INTERRUPTED');
    const taskAfter = await raw.dispatchTask.findUniqueOrThrow({ where: { id: activeTask.id } });
    expect(taskAfter.status).toBe('FAILED');
    if (activeTask.stepRecordId) {
      expect((await raw.stepRecord.findUniqueOrThrow({ where: { id: activeTask.stepRecordId } })).status).toBe('FAILED');
    }
    const interruption = await raw.interruptionRecord.findFirstOrThrow({
      where: { runId: runBefore.id, status: 'PENDING_VERIFY', type: 'STEP_FAILED' },
    });
    expect(interruption.origin).toBe('IF01_M06_FAILURE');
    expect(interruption.resourceHoldFlag).toBe(true);
    const alert = await raw.alertRecord.findFirst({ where: { interruptionId: interruption.id } });
    expect(alert?.status).toBe('OPEN');
    expect(alert?.source).toBe('SYSTEM');
    expect(await raw.resourceReservation.count({ where: { applicationId: appId, status: { in: ['ACTIVE', 'RESERVED'] } } })).toBe(0);
    expect(await raw.resourceReservation.count({ where: { applicationId: appId, status: 'HELD' } })).toBeGreaterThanOrEqual(1);
  });
});
