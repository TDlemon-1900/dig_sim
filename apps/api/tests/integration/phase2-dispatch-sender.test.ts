/**
 * T2-21 起步：M04 派发发送器（lease 认领、Simulator M05 回执、同键重试）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
import { dispatchPendingTasks } from '../../src/services/dispatch-sender';
import { SimulatorIf01Adapter } from '../../src/services/if01/simulator';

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

describeIfDb('T2-21 M04 派发发送器（lease + M05 回执）', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let deviceId = '';
  let runId = '';
  const taskIds: string[] = [];

  beforeAll(async () => {
    raw = createPrismaClient();
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-SEND-${suffix}`,
          name: '自动化测试-派发设备',
          type: 'CAMERA',
          labAreaId: area.id,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
        },
      })
    ).id;
    runId = (await raw.experimentRun.findFirstOrThrow()).id;
  });

  afterAll(async () => {
    if (raw) {
      await raw.alertRecord.deleteMany({ where: { deviceId } });
      await raw.fieldEvent.deleteMany({ where: { deviceId } });
      if (taskIds.length > 0) await raw.dispatchTask.deleteMany({ where: { id: { in: taskIds } } });
      await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
  });

  async function makeTask(label: string): Promise<{ id: string; dispatchKey: string }> {
    const dispatchKey = `SEND-${label}-${suffix}-a1`;
    const task = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-SEND-${label}-${suffix}`,
        runId,
        action: 'DISPATCH',
        deviceId,
        deviceName: '自动化测试-派发设备',
        status: 'DISPATCHED',
        dispatchKey,
        ackStatus: 'UNKNOWN',
        dispatchedAt: new Date(),
      },
    });
    taskIds.push(task.id);
    return { id: task.id, dispatchKey };
  }

  it('认领 → M04 发送 → M05 自动受理 → DispatchTask RUNNING/ACKED；再次调用不再重发', async () => {
    const task = await makeTask('A');
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId }] });
    const now = new Date('2026-12-23T08:00:00.000Z');
    const result = await dispatchPendingTasks(raw, sim, { now, taskIds: [task.id] });
    expect(result).toMatchObject({ claimed: 1, sent: 1, accepted: 1, rejected: 0, failed: 0 });
    expect(result.eventsProcessed).toBe(1);
    const after = await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.status).toBe('RUNNING');
    expect(after.ackStatus).toBe('ACKED');
    expect(after.acceptedAt).not.toBeNull();
    expect(after.sendAttempts).toBe(1);
    expect(after.sendLeaseBy).toBe('worker');
    expect(await raw.fieldEvent.count({ where: { deviceId, messageType: 'M05' } })).toBeGreaterThanOrEqual(1);

    const again = await dispatchPendingTasks(raw, sim, { now, taskIds: [task.id] });
    expect(again.claimed).toBe(0);
    expect((await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } })).sendAttempts).toBe(1);
  });

  it('autoAccept=false：无 M05 时保持 DISPATCHED；租约内不重发；租约过期后用同一 dispatchKey 重试', async () => {
    const task = await makeTask('B');
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId }], autoAccept: false });
    const now = new Date('2026-12-23T08:10:00.000Z');
    const leaseMs = 30_000;
    const first = await dispatchPendingTasks(raw, sim, { now, taskIds: [task.id], leaseMs });
    expect(first).toMatchObject({ claimed: 1, sent: 1, accepted: 0 });
    const afterFirst = await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(afterFirst.status).toBe('DISPATCHED');
    expect(afterFirst.ackStatus).toBe('UNKNOWN');
    expect(afterFirst.sendAttempts).toBe(1);
    expect(afterFirst.sendLeaseUntil!.getTime()).toBe(now.getTime() + leaseMs);
    const keyBefore = afterFirst.dispatchKey!;

    const duringLease = await dispatchPendingTasks(raw, sim, {
      now: new Date(now.getTime() + 5_000),
      taskIds: [task.id],
      leaseMs,
    });
    expect(duringLease.claimed).toBe(0);

    const retry = await dispatchPendingTasks(raw, sim, {
      now: new Date(now.getTime() + leaseMs + 1),
      taskIds: [task.id],
      leaseMs,
    });
    expect(retry.claimed).toBe(1);
    const afterRetry = await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(afterRetry.sendAttempts).toBe(2);
    expect(afterRetry.dispatchKey).toBe(keyBefore); // 重试复用同一 dispatchKey，不生成新键
    expect(afterRetry.status).toBe('DISPATCHED');
    expect(sim.getTask(keyBefore)?.status).toBe('DISPATCHED');
  });

  it('重试上限：达到 maxAttempts 且租约到期 → verificationRequired + lastError + 告警（仅一次）', async () => {
    const task = await makeTask('C');
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId }], autoAccept: false });
    const base = new Date('2026-12-23T08:20:00.000Z');
    const baseOptions = { taskIds: [task.id], leaseMs: 1_000, maxAttempts: 2 };
    const first = await dispatchPendingTasks(raw, sim, { ...baseOptions, now: base });
    expect(first).toMatchObject({ claimed: 1, exhausted: 0 });
    const second = await dispatchPendingTasks(raw, sim, {
      ...baseOptions,
      now: new Date(base.getTime() + 1_001),
    });
    expect(second).toMatchObject({ claimed: 1, sent: 1, exhausted: 0 });
    const afterSecond = await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(afterSecond.sendAttempts).toBe(2);
    expect(afterSecond.verificationRequired).toBe(false);

    const exhausted = await dispatchPendingTasks(raw, sim, {
      ...baseOptions,
      now: new Date(base.getTime() + 2_002),
    });
    expect(exhausted).toMatchObject({ claimed: 0, exhausted: 1 });
    const afterExhausted = await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(afterExhausted.verificationRequired).toBe(true);
    expect(afterExhausted.lastError).toBe('SEND_RETRY_EXHAUSTED');
    expect(afterExhausted.sendAttempts).toBe(2);
    const alert = await raw.alertRecord.findFirst({
      where: { dedupeKey: `dispatch_retry_exhausted:${task.id}` },
    });
    expect(alert).toMatchObject({ level: 'HIGH', status: 'OPEN', source: 'SYSTEM' });

    const again = await dispatchPendingTasks(raw, sim, {
      ...baseOptions,
      now: new Date(base.getTime() + 10_000),
    });
    expect(again.exhausted).toBe(0);
    expect(await raw.alertRecord.count({ where: { dedupeKey: `dispatch_retry_exhausted:${task.id}` } })).toBe(1);
  });
});
