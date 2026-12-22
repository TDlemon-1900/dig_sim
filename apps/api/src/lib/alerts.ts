/**
 * 告警领域辅助（CR-10）：
 *  - 手动状态机严格收窄为 D5 ALT-01..03：OPEN→IN_PROGRESS→RESOLVED→CLOSED（同态幂等）；
 *  - dedupeKey 去重：在应用行锁/事务内查找同 dedupeKey 且 OPEN/IN_PROGRESS 的告警 → 累加 occurrenceCount /
 *    更新 lastOccurredAt，不新建；
 *  - 系统自动解决（RESUME/FAIL/CONFIRM_CANCEL）：保留系统原因（resolvedByName='系统自动' + resolutionNote），
 *    不覆盖已有的解决/关闭信息（只处理 OPEN/IN_PROGRESS）。
 */
import { ALERT_STATUS_META, type AlertStatus } from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { nextDailyCode } from './ids';

/** 手动告警状态迁移（D5 ALT-01..03） */
export const MANUAL_ALERT_TRANSITIONS: Record<AlertStatus, AlertStatus[]> = {
  OPEN: ['IN_PROGRESS'],
  IN_PROGRESS: ['RESOLVED'],
  RESOLVED: ['CLOSED'],
  CLOSED: [],
};

/** 同态允许（幂等）；其余须在 MANUAL_ALERT_TRANSITIONS 中 */
export function canTransitionAlert(from: AlertStatus, to: AlertStatus): boolean {
  if (from === to) return true;
  return (MANUAL_ALERT_TRANSITIONS[from] ?? []).includes(to);
}

export function nextAlertStatuses(from: AlertStatus): AlertStatus[] {
  return MANUAL_ALERT_TRANSITIONS[from] ?? [];
}

export function alertStatusLabel(status: string): string {
  return ALERT_STATUS_META[status as AlertStatus]?.label ?? status;
}

export interface RaiseAlertInput {
  dedupeKey: string;
  level: string;
  title: string;
  message: string;
  source: string;
  applicationId?: string | null;
  deviceId?: string | null;
  interruptionId?: string | null;
  detectedAt?: Date;
  now?: Date;
}

export interface RaiseAlertResult {
  alert: { id: string; code: string; status: string; occurrenceCount: number };
  created: boolean;
}

/**
 * 触发告警（带去重）：同 dedupeKey 且处于 OPEN/IN_PROGRESS 的记录已存在 → occurrenceCount+1、lastOccurredAt=now；
 * 否则新建（code=ALT-YYYYMMDD-NNNN，occurrenceCount=1、lastOccurredAt=now、detectedAt=now）。
 * 调用方需在事务内持有应用行锁（或其它串行化手段），保证并发下不会重复创建。
 */
export async function raiseAlert(
  tx: Prisma.TransactionClient,
  input: RaiseAlertInput,
): Promise<RaiseAlertResult> {
  const now = input.now ?? new Date();
  const existing = await tx.alertRecord.findFirst({
    where: { dedupeKey: input.dedupeKey, status: { in: ['OPEN', 'IN_PROGRESS'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, code: true, status: true },
  });
  if (existing) {
    const updated = await tx.alertRecord.update({
      where: { id: existing.id },
      data: {
        occurrenceCount: { increment: 1 },
        lastOccurredAt: now,
      },
      select: { id: true, code: true, status: true, occurrenceCount: true },
    });
    return { alert: updated, created: false };
  }
  const code = await nextDailyCode(tx, 'ALT', now);
  const created = await tx.alertRecord.create({
    data: {
      code,
      level: input.level,
      title: input.title,
      message: input.message,
      status: 'OPEN',
      source: input.source,
      applicationId: input.applicationId ?? null,
      deviceId: input.deviceId ?? null,
      interruptionId: input.interruptionId ?? null,
      dedupeKey: input.dedupeKey,
      occurrenceCount: 1,
      lastOccurredAt: now,
      detectedAt: input.detectedAt ?? now,
    },
    select: { id: true, code: true, status: true, occurrenceCount: true },
  });
  return { alert: created, created: true };
}

export interface ResolveAlertsInput {
  where: Prisma.AlertRecordWhereInput;
  resolutionNote: string;
  /** 系统自动解决时传 null（resolvedByName='系统自动'）；手动解决由路由自行处理 */
  resolvedById?: string | null;
  resolvedByName: string;
  now: Date;
}

export interface ResolvedAlertChange {
  id: string;
  code: string;
  previousStatus: string;
}

/**
 * 将满足条件且仍为 OPEN/IN_PROGRESS 的告警置为 RESOLVED（不覆盖已 RESOLVED/CLOSED 的记录与解决信息）。
 * 用于 RESUME/FAIL/CONFIRM_CANCEL 等系统自动解决场景。
 */
export async function resolveActiveAlerts(
  tx: Prisma.TransactionClient,
  input: ResolveAlertsInput,
): Promise<ResolvedAlertChange[]> {
  const alerts = await tx.alertRecord.findMany({
    where: { AND: [input.where, { status: { in: ['OPEN', 'IN_PROGRESS'] } }] },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, code: true, status: true },
  });
  for (const alert of alerts) {
    await tx.alertRecord.update({
      where: { id: alert.id },
      data: {
        status: 'RESOLVED',
        resolvedAt: input.now,
        resolvedById: input.resolvedById ?? null,
        resolvedByName: input.resolvedByName,
        resolutionNote: input.resolutionNote,
      },
    });
  }
  return alerts.map((alert) => ({ id: alert.id, code: alert.code, previousStatus: alert.status }));
}
