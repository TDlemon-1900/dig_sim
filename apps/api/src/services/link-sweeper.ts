/**
 * Phase 2 / T2-19：心跳超时 sweeper（设备级 LOST + 告警；不自动派发、不自动恢复）。
 *
 * 口径：以平台接收时钟判定（lastHeartbeatAt 由 M01 入站更新）。
 *  - 仅处理 connectivity=ONLINE、未阻断、lastHeartbeatAt 早于阈值（默认 15s，B03 默认假设）的设备；
 *  - 置 LOST + dispatchBlocked=true/blockReason=LOST，保留可用状态/占用（不释放资源）；
 *  - raiseAlert 去重（dedupeKey=link_lost:<deviceId>），不自动解除；
 *  - 设备属于 RUNNING 申请时经 interruptRunningApplication 统一领域投影（INTERRUPTED/HELD/中断记录）。
 */
import type { PrismaClient } from '../../generated/prisma/client';
import { raiseAlert } from '../lib/alerts';
import { interruptRunningApplication } from './experiment-interruption';
import {
  loadResourceOccupancy,
  primaryOccupancy,
  resourceOccupancyKey,
} from './resource-occupancy';

export const LOST_HEARTBEAT_TIMEOUT_MS = 15_000;

export interface LinkSweeperOptions {
  now?: Date;
  timeoutMs?: number;
  /** 定向扫描（测试/单区运维） */
  deviceIds?: string[];
  /** 一次最多处理设备数 */
  limit?: number;
}

export interface LinkSweeperResult {
  scanned: number;
  markedLost: Array<{ deviceId: string; code: string; alertId: string }>;
  interruptedApplications: Array<{ applicationId: string; code: string; interruptionId: string }>;
}

export async function runLinkSweeper(
  db: PrismaClient,
  options: LinkSweeperOptions = {},
): Promise<LinkSweeperResult> {
  const now = options.now ?? new Date();
  const timeoutMs = options.timeoutMs ?? LOST_HEARTBEAT_TIMEOUT_MS;
  const cutoff = new Date(now.getTime() - timeoutMs);
  const result: LinkSweeperResult = { scanned: 0, markedLost: [], interruptedApplications: [] };

  const stale = await db.device.findMany({
    where: {
      ...(options.deviceIds ? { id: { in: options.deviceIds } } : {}),
      connectivity: 'ONLINE',
      dispatchBlocked: false,
      deletedAt: null,
      lastHeartbeatAt: { not: null, lt: cutoff },
    },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
    take: options.limit ?? 200,
    select: { id: true, code: true, name: true, linkId: true },
  });
  result.scanned = stale.length;
  if (stale.length === 0) return result;

  await db.$transaction(async (tx) => {
    for (const device of stale) {
      const updated = await tx.device.updateMany({
        where: {
          id: device.id,
          connectivity: 'ONLINE',
          dispatchBlocked: false,
          lastHeartbeatAt: { lt: cutoff },
        },
        data: {
          connectivity: 'LOST',
          dispatchBlocked: true,
          blockReason: 'LOST',
          blockedAt: now,
          blockedBy: 'system:link-sweeper',
        },
      });
      if (updated.count === 0) continue; // 并发中已被心跳/人工恢复或已处理
      if (device.linkId) {
        await tx.fieldLink.updateMany({
          where: { linkId: device.linkId },
          data: { state: 'DOWN' },
        });
      }
      const reason = `设备 ${device.code}（${device.name}）超过 ${Math.round(timeoutMs / 1000)}s 无心跳（LOST）`;
      // B-06 Phase 2：以 ACTIVE/HELD 预约作为占用权威，不再依赖 device.currentApplicationId 投影。
      const liveOccupancy = await loadResourceOccupancy(tx, [device.id], { resourceTypes: ['DEVICE'] });
      const currentOccupancy = primaryOccupancy(liveOccupancy.get(resourceOccupancyKey('DEVICE', device.id)));
      const interrupted = currentOccupancy?.applicationId
        ? await interruptRunningApplication(tx, {
            applicationId: currentOccupancy.applicationId,
            now,
            type: 'LINK_LOST',
            reason,
            origin: 'SYSTEM_LINK_SWEEPER',
            handlerName: '系统失联检测',
            alertDedupeKey: `link_lost:${device.id}`,
            skipBlockDeviceId: device.id,
            holdReason: 'INTERRUPTED_LOST',
            updateRunningStep: true,
            stepRemark: `失联待核实：${reason}`,
            source: 'link-sweeper',
          })
        : null;
      if (interrupted) {
        result.interruptedApplications.push({
          applicationId: interrupted.applicationId,
          code: interrupted.code,
          interruptionId: interrupted.interruptionId,
        });
      }
      const alert = await raiseAlert(tx, {
        dedupeKey: `link_lost:${device.id}`,
        level: 'CRITICAL',
        title: `设备失联：${device.code}`,
        message: `设备 ${device.code}（${device.name}）超过 ${Math.round(timeoutMs / 1000)}s 无心跳；已阻断新派发并保留占用，等待 R4 核实恢复。`,
        source: 'SYSTEM',
        deviceId: device.id,
        applicationId: interrupted?.applicationId ?? null,
        interruptionId: interrupted?.interruptionId ?? null,
        now,
      });
      result.markedLost.push({ deviceId: device.id, code: device.code, alertId: alert.alert.id });
    }
  });
  return result;
}
