/**
 * T2-18 起步集成：IF-01 模拟器事件 → FieldEvent（幂等）→ Device/FieldLink 投影。
 * 覆盖 M01 heartbeat（不自动清阻断）、M02 device_status、M12 link_status、重复事件去重。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
import { buildApp } from '../../src/app';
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
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

describeIfDb('T2-18 IF-01 入站：FieldEvent 幂等 + 设备/链路投影', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let deviceId = '';
  let areaId = '';
  let linkId = '';
  const enqueuedEventIds: string[] = [];
  const dispatchTaskIds: string[] = [];
  const stepIds: string[] = [];

  beforeAll(async () => {
    raw = createPrismaClient();
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    linkId = `LINK-ING-${suffix}`;
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-ING-${suffix}`,
          name: '自动化测试-入站设备',
          type: 'CAMERA',
          labAreaId: areaId,
          status: 'AVAILABLE',
          connectivity: 'LOST',
          dispatchBlocked: true,
          blockReason: 'LOST',
          linkId,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      if (enqueuedEventIds.length > 0) {
        await raw.fieldEvent.deleteMany({ where: { eventId: { in: enqueuedEventIds } } });
      }
      if (dispatchTaskIds.length > 0 || stepIds.length > 0) {
        await raw.dispatchTask.deleteMany({
          where: {
            OR: [
              ...(dispatchTaskIds.length > 0 ? [{ id: { in: dispatchTaskIds } }] : []),
              // 自动推进下一步骤可能新建未被显式记录的 DISPATCH 任务
              ...(stepIds.length > 0 ? [{ stepRecordId: { in: stepIds } }] : []),
            ],
          },
        });
      }
      if (stepIds.length > 0) {
        await raw.stepRecord.deleteMany({ where: { id: { in: stepIds } } });
      }
      await raw.fieldEvent.deleteMany({ where: { deviceId } });
      await raw.fieldLink.deleteMany({ where: { linkId } });
      await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
  });

  it('M01 heartbeat：写 FieldEvent（幂等）→ connectivity ONLINE、lastSeen 更新；dispatchBlocked 保持 true', async () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId, linkId }] });
    const heartbeat = sim.heartbeat(deviceId)!;
    enqueuedEventIds.push(heartbeat.messageId);
    const now = new Date('2026-12-23T03:00:00.000Z');
    const first = await ingestIf01Event(raw, heartbeat, { receivedAt: now });
    expect(first.status).toBe('PROCESSED');

    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.connectivity).toBe('ONLINE');
    expect(device.lastSeenAt?.getTime()).toBe(now.getTime());
    expect(device.dispatchBlocked).toBe(true); // 恢复心跳不自动解除阻断（须 R4 确认）
    expect(device.blockReason).toBe('LOST');
    const fieldEvent = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: heartbeat.messageId } });
    expect(fieldEvent).toMatchObject({
      sourceSystem: 'IF01_SIMULATOR',
      eventType: 'HEARTBEAT',
      messageType: 'M01',
      deviceId,
      processedStatus: 'PROCESSED',
    });
    expect(fieldEvent.payloadHash).toMatch(/^[a-f0-9]{64}$/);

    const duplicate = await ingestIf01Event(raw, heartbeat, { receivedAt: now });
    expect(duplicate.status).toBe('DUPLICATE');
    expect(await raw.fieldEvent.count({ where: { eventId: heartbeat.messageId } })).toBe(1);
  });

  it('M02 device_status：更新 connectivity（OFFLINE），仍不改 dispatchBlocked', async () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId, linkId }] });
    const statusEvent = sim.deviceStatus(deviceId, { availability: 'AVAILABLE', connectivity: 'OFFLINE' })!;
    enqueuedEventIds.push(statusEvent.messageId);
    const result = await ingestIf01Event(raw, statusEvent, { receivedAt: new Date() });
    expect(result.status).toBe('PROCESSED');
    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.connectivity).toBe('OFFLINE');
    expect(device.dispatchBlocked).toBe(true);
    const row = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: statusEvent.messageId } });
    expect(row.eventType).toBe('DEVICE_STATUS');
    expect(row.messageType).toBe('M02');
  });

  it('M12 link_status：upsert FieldLink UP/DOWN；不影响设备 dispatchBlocked', async () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId, linkId }] });
    const down = sim.linkStatus(linkId, 'DOWN');
    enqueuedEventIds.push(down.messageId);
    expect((await ingestIf01Event(raw, down, { receivedAt: new Date() })).status).toBe('PROCESSED');
    let link = await raw.fieldLink.findUniqueOrThrow({ where: { linkId } });
    expect(link).toMatchObject({ linkId, labAreaId: areaId, adapterId: 'SIMULATOR', state: 'DOWN' });

    const up = sim.linkStatus(linkId, 'UP');
    enqueuedEventIds.push(up.messageId);
    expect((await ingestIf01Event(raw, up, { receivedAt: new Date() })).status).toBe('PROCESSED');
    link = await raw.fieldLink.findUniqueOrThrow({ where: { linkId } });
    expect(link.state).toBe('UP');
    expect(link.lastSeenAt).not.toBeNull();
    const row = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: down.messageId } });
    expect(row.eventType).toBe('LINK_STATUS');
    expect(row.messageType).toBe('M12');
  });

  it('未实现的消息类型（M03 resource_status）返回 UNSUPPORTED，不写事件；未知设备 heartbeat 返回 IGNORED', async () => {
    const m03Id = `SIM-M03-UNSUPPORTED-${suffix}`;
    const result = await ingestIf01Event(
      raw,
      {
        messageType: 'M03',
        eventId: m03Id,
        dispatchKey: `DSP-ING-${suffix}`,
        resourceState: { note: 'unsupported' },
        occurredAt: new Date().toISOString(),
      } as unknown as Parameters<typeof ingestIf01Event>[1],
      { receivedAt: new Date() },
    );
    expect(result.status).toBe('UNSUPPORTED');
    expect(await raw.fieldEvent.count({ where: { eventId: m03Id } })).toBe(0);

    const ignored = await ingestIf01Event(
      raw,
      {
        messageType: 'M01',
        messageId: `SIM-UNKNOWN-${suffix}`,
        deviceId: '00000000-0000-4000-8000-000000000000',
        linkState: 'ONLINE',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(ignored.status).toBe('IGNORED');
  });

  it('HTTP /internal/if01/inbound：无/错令牌 401；正确服务令牌批量入站 → results', async () => {
    const previous = process.env['IF01_INBOUND_TOKEN'];
    process.env['IF01_INBOUND_TOKEN'] = 'test-if01-token-0123456789';
    const httpApp = await buildApp({ logger: false, rateLimitMax: 100_000 });
    try {
      const sim = new SimulatorIf01Adapter({ devices: [{ deviceId, linkId }] });
      const hb = { ...sim.heartbeat(deviceId)!, messageId: `SIM-HTTP-HB-${suffix}` };
      const link = { ...sim.linkStatus(linkId, 'UP'), messageId: `SIM-HTTP-LINK-${suffix}` };

      const missing = await httpApp.inject({
        method: 'POST',
        url: '/internal/if01/inbound',
        payload: { events: [hb] },
      });
      expect(missing.statusCode).toBe(401);
      const wrong = await httpApp.inject({
        method: 'POST',
        url: '/internal/if01/inbound',
        headers: { 'x-if01-token': 'wrong-token' },
        payload: { events: [hb] },
      });
      expect(wrong.statusCode).toBe(401);

      const ok = await httpApp.inject({
        method: 'POST',
        url: '/internal/if01/inbound',
        headers: { 'x-if01-token': process.env['IF01_INBOUND_TOKEN']! },
        payload: { events: [hb, link] },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      const body = ok.json();
      expect(body.data.results.map((row: { status: string }) => row.status)).toEqual(['PROCESSED', 'PROCESSED']);
      expect(await raw.fieldEvent.count({ where: { eventId: { in: [hb.messageId, link.messageId] } } })).toBe(2);

      const invalid = await httpApp.inject({
        method: 'POST',
        url: '/internal/if01/inbound',
        headers: { 'x-if01-token': process.env['IF01_INBOUND_TOKEN']! },
        payload: { events: [{ messageType: 'M01' }] },
      });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await httpApp.close();
      if (previous === undefined) delete process.env['IF01_INBOUND_TOKEN'];
      else process.env['IF01_INBOUND_TOKEN'] = previous;
    }
  });

  it('M05 task_accept：accepted → DispatchTask RUNNING/ACKED；reject → FAILED/REJECTED；messageId 幂等', async () => {
    const run = await raw.experimentRun.findFirstOrThrow();
    const acceptedKey = `TEST-M05-ACCEPT-${suffix}`;
    const acceptedTask = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-M05-A-${suffix}`,
        runId: run.id,
        action: 'DISPATCH',
        status: 'DISPATCHED',
        dispatchKey: acceptedKey,
        ackStatus: 'UNKNOWN',
      },
    });
    dispatchTaskIds.push(acceptedTask.id);
    const acceptEvent = {
      messageType: 'M05' as const,
      messageId: `SIM-M05-ACCEPT-${suffix}`,
      dispatchKey: acceptedKey,
      accepted: true,
    };
    enqueuedEventIds.push(acceptEvent.messageId);
    expect((await ingestIf01Event(raw, acceptEvent, { receivedAt: new Date() })).status).toBe('PROCESSED');
    const afterAccept = await raw.dispatchTask.findUniqueOrThrow({ where: { id: acceptedTask.id } });
    expect(afterAccept.status).toBe('RUNNING');
    expect(afterAccept.ackStatus).toBe('ACKED');
    expect(afterAccept.acceptedAt).not.toBeNull();
    const fieldRow = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: acceptEvent.messageId } });
    expect(fieldRow).toMatchObject({ eventType: 'TASK_ACCEPT', messageType: 'M05' });
    expect((await ingestIf01Event(raw, acceptEvent, { receivedAt: new Date() })).status).toBe('DUPLICATE');

    const rejectedKey = `TEST-M05-REJECT-${suffix}`;
    const rejectedTask = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-M05-R-${suffix}`,
        runId: run.id,
        action: 'DISPATCH',
        status: 'DISPATCHED',
        dispatchKey: rejectedKey,
        ackStatus: 'UNKNOWN',
      },
    });
    dispatchTaskIds.push(rejectedTask.id);
    const rejectEvent = {
      messageType: 'M05' as const,
      messageId: `SIM-M05-REJECT-${suffix}`,
      dispatchKey: rejectedKey,
      accepted: false,
      rejectCode: 'DEVICE_BUSY',
    };
    enqueuedEventIds.push(rejectEvent.messageId);
    expect((await ingestIf01Event(raw, rejectEvent, { receivedAt: new Date() })).status).toBe('PROCESSED');
    const afterReject = await raw.dispatchTask.findUniqueOrThrow({ where: { id: rejectedTask.id } });
    expect(afterReject.status).toBe('FAILED');
    expect(afterReject.ackStatus).toBe('REJECTED');
    expect(afterReject.lastError).toBe('DEVICE_BUSY');

    const unknown = await ingestIf01Event(
      raw,
      { messageType: 'M05', messageId: `SIM-M05-UNKNOWN-${suffix}`, dispatchKey: 'NO-SUCH-DISPATCH', accepted: true },
      { receivedAt: new Date() },
    );
    expect(unknown.status).toBe('IGNORED');
  });

  it('M06 step_feedback：STARTED→RUNNING、COMPLETED→任务/步骤 COMPLETED + result；终态后迟到反馈不改终态', async () => {
    const run = await raw.experimentRun.findFirstOrThrow();
    const maxOrder = await raw.stepRecord.aggregate({ where: { runId: run.id }, _max: { order: true } });
    const step = await raw.stepRecord.create({
      data: {
        runId: run.id,
        order: (maxOrder._max.order ?? 0) + 1,
        code: `T${suffix}`,
        name: '自动化测试-反馈步骤',
        status: 'RUNNING',
      },
    });
    stepIds.push(step.id);
    const dispatchKey = `TEST-M06-${suffix}`;
    const task = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-M06-${suffix}`,
        runId: run.id,
        stepRecordId: step.id,
        action: 'DISPATCH',
        status: 'RUNNING',
        dispatchKey,
        ackStatus: 'ACKED',
        acceptedAt: new Date(),
      },
    });
    dispatchTaskIds.push(task.id);
    const startedId = `SIM-M06-STARTED-${suffix}`;
    enqueuedEventIds.push(startedId);
    const started = await ingestIf01Event(
      raw,
      {
        messageType: 'M06',
        eventId: startedId,
        dispatchKey,
        phase: 'STARTED',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(started.status).toBe('PROCESSED');
    expect((await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('RUNNING');
    expect((await raw.stepRecord.findUniqueOrThrow({ where: { id: step.id } })).status).toBe('RUNNING');

    const completedId = `SIM-M06-COMPLETED-${suffix}`;
    enqueuedEventIds.push(completedId);
    const completed = await ingestIf01Event(
      raw,
      {
        messageType: 'M06',
        eventId: completedId,
        dispatchKey,
        phase: 'COMPLETED',
        result: { score: 0.97 },
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(completed.status).toBe('PROCESSED');
    const afterComplete = await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(afterComplete.status).toBe('COMPLETED');
    expect(afterComplete.completedAt).not.toBeNull();
    const stepAfter = await raw.stepRecord.findUniqueOrThrow({ where: { id: step.id } });
    expect(stepAfter.status).toBe('COMPLETED');
    expect(stepAfter.result).toContain('0.97');
    expect(stepAfter.endedAt).not.toBeNull();
    const fieldRow = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: completedId } });
    expect(fieldRow).toMatchObject({ eventType: 'STEP_FEEDBACK', messageType: 'M06', deviceId: null });
    expect((await ingestIf01Event(raw, { messageType: 'M06', eventId: completedId, dispatchKey, phase: 'COMPLETED', occurredAt: new Date().toISOString() })).status).toBe('DUPLICATE');

    // 终态后的迟到 FAILED 只追加事件，不得把已 COMPLETED 的任务/步骤改回 FAILED
    const lateId = `SIM-M06-LATE-${suffix}`;
    enqueuedEventIds.push(lateId);
    const late = await ingestIf01Event(
      raw,
      { messageType: 'M06', eventId: lateId, dispatchKey, phase: 'FAILED', occurredAt: new Date().toISOString() },
      { receivedAt: new Date() },
    );
    expect(late.status).toBe('PROCESSED');
    expect((await raw.dispatchTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('COMPLETED');
    expect((await raw.stepRecord.findUniqueOrThrow({ where: { id: step.id } })).status).toBe('COMPLETED');
  });

  it('M09 stop_ack：CONFIRMED→STOPPED；UNCONFIRMED→保持状态+verificationRequired；未知键 IGNORED', async () => {
    const run = await raw.experimentRun.findFirstOrThrow();
    const makeTask = async (key: string, status = 'RUNNING') => {
      const task = await raw.dispatchTask.create({
        data: {
          taskNo: `TST-M09-${key}-${suffix}`,
          runId: run.id,
          action: 'DISPATCH',
          status,
          dispatchKey: `TEST-M09-${key}-${suffix}`,
          ackStatus: 'ACKED',
        },
      });
      dispatchTaskIds.push(task.id);
      return task;
    };
    const confirmedTask = await makeTask('C');
    const confirmedId = `SIM-M09-CONFIRMED-${suffix}`;
    enqueuedEventIds.push(confirmedId);
    const res = await ingestIf01Event(
      raw,
      {
        messageType: 'M09',
        messageId: confirmedId,
        stopKey: `STP-${confirmedId}`,
        dispatchKey: confirmedTask.dispatchKey!,
        confirmed: true,
      },
      { receivedAt: new Date() },
    );
    expect(res.status).toBe('PROCESSED');
    const stopped = await raw.dispatchTask.findUniqueOrThrow({ where: { id: confirmedTask.id } });
    expect(stopped.status).toBe('STOPPED');
    expect(stopped.stopConfirm).toBe('CONFIRMED');
    expect(stopped.stopAckStatus).toBe('CONFIRMED');
    expect(stopped.stopAckAt).not.toBeNull();
    expect(stopped.verificationRequired).toBe(false);

    const unconfirmedTask = await makeTask('U');
    const unconfirmedId = `SIM-M09-UNCONFIRMED-${suffix}`;
    enqueuedEventIds.push(unconfirmedId);
    const res2 = await ingestIf01Event(
      raw,
      {
        messageType: 'M09',
        messageId: unconfirmedId,
        stopKey: `STP-${unconfirmedId}`,
        dispatchKey: unconfirmedTask.dispatchKey!,
        confirmed: false,
      },
      { receivedAt: new Date() },
    );
    expect(res2.status).toBe('PROCESSED');
    const pending = await raw.dispatchTask.findUniqueOrThrow({ where: { id: unconfirmedTask.id } });
    expect(pending.status).toBe('RUNNING');
    expect(pending.stopConfirm).toBe('UNCONFIRMED');
    expect(pending.verificationRequired).toBe(true);

    const unknown = await ingestIf01Event(
      raw,
      { messageType: 'M09', messageId: `SIM-M09-UNKNOWN-${suffix}`, stopKey: 'NO-STOP', dispatchKey: 'NO-DISPATCH', confirmed: true },
      { receivedAt: new Date() },
    );
    expect(unknown.status).toBe('IGNORED');
  });

  it('M07 handover_confirm：写 StepRecord 交接确认（By/At/Result）、eventId 幂等、未知键 IGNORED', async () => {
    const run = await raw.experimentRun.findFirstOrThrow();
    const maxOrder = await raw.stepRecord.aggregate({ where: { runId: run.id }, _max: { order: true } });
    const step = await raw.stepRecord.create({
      data: {
        runId: run.id,
        order: (maxOrder._max.order ?? 0) + 1,
        code: `H${suffix}`,
        name: '自动化测试-交接确认步骤',
        status: 'RUNNING',
        requiredConfirmation: true,
      },
    });
    stepIds.push(step.id);
    const dispatchKey = `TEST-M07-${suffix}`;
    const task = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-M07-${suffix}`,
        runId: run.id,
        stepRecordId: step.id,
        action: 'DISPATCH',
        status: 'RUNNING',
        dispatchKey,
        ackStatus: 'ACKED',
      },
    });
    dispatchTaskIds.push(task.id);
    const eventId = `SIM-M07-${suffix}`;
    enqueuedEventIds.push(eventId);
    const result = await ingestIf01Event(
      raw,
      {
        messageType: 'M07',
        eventId,
        dispatchKey,
        confirmed: true,
        confirmedBy: '现场终端-测试员',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(result.status).toBe('PROCESSED');
    const after = await raw.stepRecord.findUniqueOrThrow({ where: { id: step.id } });
    expect(after.handoverConfirmedBy).toBe('现场终端-测试员');
    expect(after.handoverConfirmResult).toBe('APPROVED');
    expect(after.handoverConfirmedAt).not.toBeNull();
    expect(after.lastFeedbackAt).not.toBeNull();
    const field = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId } });
    expect(field).toMatchObject({ eventType: 'HANDOVER_CONFIRM', messageType: 'M07' });
    const dup = await ingestIf01Event(
      raw,
      { messageType: 'M07', eventId, dispatchKey, confirmed: true, occurredAt: new Date().toISOString() },
      { receivedAt: new Date() },
    );
    expect(dup.status).toBe('DUPLICATE');
    const unknown = await ingestIf01Event(
      raw,
      { messageType: 'M07', eventId: `SIM-M07-UNKNOWN-${suffix}`, dispatchKey: 'NO-DISPATCH', confirmed: true, occurredAt: new Date().toISOString() },
      { receivedAt: new Date() },
    );
    expect(unknown.status).toBe('IGNORED');
  });

  it('M08 manual_takeover：STARTED→manualTakeover=true + 阻断 MANUAL_TAKEOVER；ENDED+canContinue→解除；幂等', async () => {
    const startedId = `SIM-M08-START-${suffix}`;
    enqueuedEventIds.push(startedId);
    const started = await ingestIf01Event(
      raw,
      {
        messageType: 'M08',
        eventId: startedId,
        deviceId,
        takeoverState: 'STARTED',
        operator: '现场张工',
        controlMode: 'MANUAL',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(started.status).toBe('PROCESSED');
    const during = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(during.manualTakeover).toBe(true);
    expect(during.takeoverBy).toBe('现场张工');
    expect(during.takeoverAt).not.toBeNull();
    expect(during.dispatchBlocked).toBe(true);
    expect(during.blockReason).toBe('MANUAL_TAKEOVER');
    expect((await ingestIf01Event(raw, {
      messageType: 'M08',
      eventId: startedId,
      deviceId,
      takeoverState: 'STARTED',
      operator: '现场张工',
      controlMode: 'MANUAL',
      occurredAt: new Date().toISOString(),
    }, { receivedAt: new Date() })).status).toBe('DUPLICATE');

    const endedId = `SIM-M08-END-${suffix}`;
    enqueuedEventIds.push(endedId);
    const ended = await ingestIf01Event(
      raw,
      {
        messageType: 'M08',
        eventId: endedId,
        deviceId,
        takeoverState: 'ENDED',
        operator: '现场张工',
        controlMode: 'AUTO',
        verification: { canContinue: true },
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(ended.status).toBe('PROCESSED');
    const after = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(after.manualTakeover).toBe(false);
    expect(after.dispatchBlocked).toBe(false);
    expect(after.blockReason).toBeNull();
    const field = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: endedId } });
    expect(field).toMatchObject({ eventType: 'MANUAL_TAKEOVER', messageType: 'M08' });
  });

  it('M10 safety_interlock：TRIGGERED→设备阻断 SAFETY_INTERLOCK；RESET 只记事件不自动解除；messageId 幂等', async () => {
    // 前一个 M08 测试已解除设备阻断，这里制造一个干净的起点
    await raw.device.update({
      where: { id: deviceId },
      data: { dispatchBlocked: false, blockReason: null },
    });
    const triggeredId = `SIM-M10-TRIGGER-${suffix}`;
    enqueuedEventIds.push(triggeredId);
    const triggered = await ingestIf01Event(
      raw,
      {
        messageType: 'M10',
        messageId: triggeredId,
        scopeId: deviceId,
        interlockCode: 'DOOR-01',
        interlockState: 'TRIGGERED',
        severity: 'CRITICAL',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(triggered.status).toBe('PROCESSED');
    const blocked = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(blocked.dispatchBlocked).toBe(true);
    expect(blocked.blockReason).toBe('SAFETY_INTERLOCK');
    expect(blocked.blockedBy).toBe('system:if01');
    const field = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: triggeredId } });
    expect(field).toMatchObject({ eventType: 'SAFETY_INTERLOCK', messageType: 'M10', deviceId });

    const duplicate = await ingestIf01Event(
      raw,
      {
        messageType: 'M10',
        messageId: triggeredId,
        scopeId: deviceId,
        interlockCode: 'DOOR-01',
        interlockState: 'TRIGGERED',
        severity: 'CRITICAL',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(duplicate.status).toBe('DUPLICATE');

    const resetId = `SIM-M10-RESET-${suffix}`;
    enqueuedEventIds.push(resetId);
    const reset = await ingestIf01Event(
      raw,
      {
        messageType: 'M10',
        messageId: resetId,
        scopeId: deviceId,
        interlockCode: 'DOOR-01',
        interlockState: 'RESET',
        severity: 'HIGH',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(reset.status).toBe('PROCESSED');
    const afterReset = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(afterReset.dispatchBlocked).toBe(true); // 不自动解除，须 R4 确认
    expect(afterReset.blockReason).toBe('SAFETY_INTERLOCK');

    const unknown = await ingestIf01Event(
      raw,
      {
        messageType: 'M10',
        messageId: `SIM-M10-UNKNOWN-${suffix}`,
        scopeId: '00000000-0000-4000-8000-000000000000',
        interlockCode: 'DOOR-01',
        interlockState: 'TRIGGERED',
        severity: 'CRITICAL',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(unknown.status).toBe('IGNORED');
  });

  it('M11 state_snapshot：合法 checksum → PROCESSED + lastSeen；篡改 → REJECTED 留证不改设备；messageId 幂等', async () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId, linkId }] });
    const snapshot = { device: { state: 'IDLE' }, seq: 9 };
    const event = sim.emitStateSnapshot(snapshot, {
      deviceId,
      snapshotSeq: 9,
      snapshotId: `SNAP-${suffix}`,
    });
    enqueuedEventIds.push(event.messageId);
    const receivedAt = new Date('2026-12-23T07:00:00.000Z');
    const result = await ingestIf01Event(raw, event, { receivedAt });
    expect(result.status).toBe('PROCESSED');
    const field = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: event.messageId } });
    expect(field).toMatchObject({
      eventType: 'STATE_SNAPSHOT',
      messageType: 'M11',
      processedStatus: 'PROCESSED',
    });
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).lastSeenAt?.getTime()).toBe(
      receivedAt.getTime(),
    );
    expect((await ingestIf01Event(raw, event, { receivedAt })).status).toBe('DUPLICATE');

    const tampered = { ...event, messageId: `SIM-M11-BAD-${suffix}`, snapshot: { ...snapshot, seq: 10 } };
    enqueuedEventIds.push(tampered.messageId);
    const rejected = await ingestIf01Event(raw, tampered, {
      receivedAt: new Date('2026-12-23T07:01:00.000Z'),
    });
    expect(rejected.status).toBe('REJECTED');
    const badRow = await raw.fieldEvent.findUniqueOrThrow({ where: { eventId: tampered.messageId } });
    expect(badRow.processedStatus).toBe('REJECTED');
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).lastSeenAt?.getTime()).toBe(
      receivedAt.getTime(),
    );
  });

  it('M06 COMPLETED 自动推进下一步骤：下一步骤→RUNNING + 新建 DISPATCH；重复消息不重复创建', async () => {
    const run = await raw.experimentRun.findFirstOrThrow();
    const maxOrder = await raw.stepRecord.aggregate({ where: { runId: run.id }, _max: { order: true } });
    const baseOrder = (maxOrder._max.order ?? 0) + 1;
    const stepA = await raw.stepRecord.create({
      data: {
        runId: run.id,
        order: baseOrder,
        code: `AA${suffix}`,
        name: '自动化测试-自动推进步骤A',
        status: 'RUNNING',
      },
    });
    const stepB = await raw.stepRecord.create({
      data: {
        runId: run.id,
        order: baseOrder + 1,
        code: `AB${suffix}`,
        name: '自动化测试-自动推进步骤B',
        status: 'PENDING',
      },
    });
    stepIds.push(stepA.id, stepB.id);
    const dispatchKey = `AUTO-M06-${suffix}`;
    const task = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-AUTO-${suffix}`,
        runId: run.id,
        stepRecordId: stepA.id,
        action: 'DISPATCH',
        deviceId,
        deviceName: '自动化测试-入站设备',
        status: 'RUNNING',
        dispatchKey,
        ackStatus: 'ACKED',
        acceptedAt: new Date(),
      },
    });
    dispatchTaskIds.push(task.id);
    const eventId = `SIM-M06-AUTO-${suffix}`;
    enqueuedEventIds.push(eventId);
    const completed = await ingestIf01Event(
      raw,
      { messageType: 'M06', eventId, dispatchKey, phase: 'COMPLETED', occurredAt: new Date().toISOString() },
      { receivedAt: new Date() },
    );
    expect(completed.status).toBe('PROCESSED');
    expect((await raw.stepRecord.findUniqueOrThrow({ where: { id: stepA.id } })).status).toBe('COMPLETED');
    const nextStep = await raw.stepRecord.findUniqueOrThrow({ where: { id: stepB.id } });
    expect(nextStep.status).toBe('RUNNING');
    expect(nextStep.startedAt).not.toBeNull();
    expect(nextStep.assignedDeviceId).toBe(deviceId);
    const nextTask = await raw.dispatchTask.findFirstOrThrow({ where: { stepRecordId: stepB.id } });
    expect(nextTask).toMatchObject({
      runId: run.id,
      action: 'DISPATCH',
      deviceId,
      status: 'DISPATCHED',
      ackStatus: 'UNKNOWN',
    });
    expect(nextTask.previousDispatchKey).toBe(dispatchKey);
    expect(nextTask.dispatchKey).toBeTruthy();

    // 同一事件重放：DUPLICATE，不重复创建下一步派发
    const replay = await ingestIf01Event(
      raw,
      { messageType: 'M06', eventId, dispatchKey, phase: 'COMPLETED', occurredAt: new Date().toISOString() },
      { receivedAt: new Date() },
    );
    expect(replay.status).toBe('DUPLICATE');
    expect(await raw.dispatchTask.count({ where: { stepRecordId: stepB.id } })).toBe(1);
  });

  it('requiredConfirmation：下一步骤先 WAITING_CONFIRM 不派发；M07 交接确认后解锁 RUNNING + 新 DISPATCH', async () => {
    const run = await raw.experimentRun.findFirstOrThrow();
    const maxOrder = await raw.stepRecord.aggregate({ where: { runId: run.id }, _max: { order: true } });
    const baseOrder = (maxOrder._max.order ?? 0) + 1;
    const stepA = await raw.stepRecord.create({
      data: {
        runId: run.id,
        order: baseOrder,
        code: `GA${suffix}`,
        name: '自动化测试-门禁步骤A',
        status: 'RUNNING',
      },
    });
    const stepB = await raw.stepRecord.create({
      data: {
        runId: run.id,
        order: baseOrder + 1,
        code: `GB${suffix}`,
        name: '自动化测试-门禁步骤B（需交接确认）',
        status: 'PENDING',
        requiredConfirmation: true,
      },
    });
    stepIds.push(stepA.id, stepB.id);
    const dispatchKey = `GATE-M06-${suffix}`;
    const task = await raw.dispatchTask.create({
      data: {
        taskNo: `TST-GATE-${suffix}`,
        runId: run.id,
        stepRecordId: stepA.id,
        action: 'DISPATCH',
        deviceId,
        deviceName: '自动化测试-入站设备',
        status: 'RUNNING',
        dispatchKey,
        ackStatus: 'ACKED',
        acceptedAt: new Date(),
      },
    });
    dispatchTaskIds.push(task.id);
    const completedId = `SIM-M06-GATE-${suffix}`;
    enqueuedEventIds.push(completedId);
    expect(
      (
        await ingestIf01Event(
          raw,
          { messageType: 'M06', eventId: completedId, dispatchKey, phase: 'COMPLETED', occurredAt: new Date().toISOString() },
          { receivedAt: new Date() },
        )
      ).status,
    ).toBe('PROCESSED');
    const waiting = await raw.stepRecord.findUniqueOrThrow({ where: { id: stepB.id } });
    expect(waiting.status).toBe('WAITING_CONFIRM');
    expect(waiting.startedAt).toBeNull();
    expect(await raw.dispatchTask.count({ where: { stepRecordId: stepB.id } })).toBe(0);

    const m07Id = `SIM-M07-GATE-${suffix}`;
    enqueuedEventIds.push(m07Id);
    const unlock = await ingestIf01Event(
      raw,
      {
        messageType: 'M07',
        eventId: m07Id,
        dispatchKey,
        confirmed: true,
        confirmedBy: '现场终端-交接确认',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(unlock.status).toBe('PROCESSED');
    const unlocked = await raw.stepRecord.findUniqueOrThrow({ where: { id: stepB.id } });
    expect(unlocked.status).toBe('RUNNING');
    expect(unlocked.startedAt).not.toBeNull();
    expect(unlocked.handoverConfirmedBy).toBe('现场终端-交接确认');
    expect(unlocked.handoverConfirmResult).toBe('APPROVED');
    const nextTask = await raw.dispatchTask.findFirstOrThrow({ where: { stepRecordId: stepB.id } });
    expect(nextTask.previousDispatchKey).toBe(dispatchKey);
    expect(nextTask.status).toBe('DISPATCHED');
    const replay = await ingestIf01Event(
      raw,
      {
        messageType: 'M07',
        eventId: m07Id,
        dispatchKey,
        confirmed: true,
        confirmedBy: '现场终端-交接确认',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(replay.status).toBe('DUPLICATE');
    expect(await raw.dispatchTask.count({ where: { stepRecordId: stepB.id } })).toBe(1);
  });
});
