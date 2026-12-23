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
      if (dispatchTaskIds.length > 0) {
        await raw.dispatchTask.deleteMany({ where: { id: { in: dispatchTaskIds } } });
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

  it('未实现的消息类型（M06/M09）返回 UNSUPPORTED，不写事件；未知设备 heartbeat 返回 IGNORED', async () => {
    const m06Id = `SIM-M06-UNSUPPORTED-${suffix}`;
    const result = await ingestIf01Event(
      raw,
      {
        messageType: 'M06',
        eventId: m06Id,
        dispatchKey: `DSP-ING-${suffix}`,
        phase: 'STARTED',
        occurredAt: new Date().toISOString(),
      },
      { receivedAt: new Date() },
    );
    expect(result.status).toBe('UNSUPPORTED');
    expect(await raw.fieldEvent.count({ where: { eventId: m06Id } })).toBe(0);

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
});
