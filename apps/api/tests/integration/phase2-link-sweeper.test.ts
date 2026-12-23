/**
 * T2-19 起步：心跳超时 sweeper → 设备 LOST、dispatchBlocked 保留、告警去重；心跳恢复只恢复连接，不自动解除阻断。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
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
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

describeIfDb('T2-19 心跳超时 sweeper：LOST + 阻断 + 去重告警，不自动恢复', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let deviceId = '';
  let linkId = '';
  let areaId = '';

  beforeAll(async () => {
    raw = createPrismaClient();
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    linkId = `LINK-SWP-${suffix}`;
    deviceId = (
      await raw.device.create({
        data: {
          code: `DEV-SWP-${suffix}`,
          name: '自动化测试-失联设备',
          type: 'CAMERA',
          labAreaId: areaId,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
          dispatchBlocked: false,
          lastHeartbeatAt: new Date(Date.now() - 60_000),
          linkId,
        },
      })
    ).id;
    await raw.fieldLink.create({
      data: { linkId, labAreaId: areaId, adapterId: 'SIMULATOR', state: 'UP', lastSeenAt: new Date() },
    });
  });

  afterAll(async () => {
    if (raw) {
      await raw.alertRecord.deleteMany({ where: { deviceId } });
      await raw.fieldEvent.deleteMany({ where: { deviceId } });
      await raw.fieldLink.deleteMany({ where: { linkId } });
      await raw.device.deleteMany({ where: { id: deviceId } });
      await raw.$disconnect();
    }
  });

  it('超时 → connectivity LOST + dispatchBlocked=true + LOST 告警（dedupe）；默认只处理指定设备', async () => {
    const now = new Date('2026-12-23T04:00:00.000Z');
    const first = await runLinkSweeper(raw, { now, deviceIds: [deviceId], timeoutMs: 15_000 });
    expect(first.markedLost.map((row) => row.deviceId)).toEqual([deviceId]);
    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.connectivity).toBe('LOST');
    expect(device.dispatchBlocked).toBe(true);
    expect(device.blockReason).toBe('LOST');
    expect(device.blockedBy).toBe('system:link-sweeper');
    const alerts = await raw.alertRecord.findMany({ where: { deviceId } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      level: 'CRITICAL',
      status: 'OPEN',
      source: 'SYSTEM',
      dedupeKey: `link_lost:${deviceId}`,
      occurrenceCount: 1,
    });
    expect((await raw.fieldLink.findUniqueOrThrow({ where: { linkId } })).state).toBe('DOWN');

    // 已 LOST 的设备不再重复扫；告警去重、不自动恢复
    const second = await runLinkSweeper(raw, { now, deviceIds: [deviceId], timeoutMs: 15_000 });
    expect(second.markedLost).toHaveLength(0);
    expect(await raw.alertRecord.count({ where: { deviceId } })).toBe(1);
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).connectivity).toBe('LOST');
  });

  it('心跳恢复：connectivity ONLINE 但 dispatchBlocked 保持 true；告警仍 OPEN（须 R4 确认恢复）', async () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId, linkId }] });
    const heartbeat = sim.heartbeat(deviceId)!;
    const receivedAt = new Date('2026-12-23T04:00:30.000Z');
    expect((await ingestIf01Event(raw, heartbeat, { receivedAt })).status).toBe('PROCESSED');
    const device = await raw.device.findUniqueOrThrow({ where: { id: deviceId } });
    expect(device.connectivity).toBe('ONLINE');
    expect(device.dispatchBlocked).toBe(true);
    expect(device.blockReason).toBe('LOST');
    expect((await raw.alertRecord.findMany({ where: { deviceId } }))[0]?.status).toBe('OPEN');
    // 刚恢复心跳不满足超时条件 → 再次 sweep 不应重新标 LOST
    const after = await runLinkSweeper(raw, { now: new Date('2026-12-23T04:00:35.000Z'), deviceIds: [deviceId] });
    expect(after.markedLost).toHaveLength(0);
    expect((await raw.device.findUniqueOrThrow({ where: { id: deviceId } })).connectivity).toBe('ONLINE');
  });
});
