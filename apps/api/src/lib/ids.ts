/**
 * 业务编号生成：EXP/RUN/INT/ALT/DSP/AST/MNT-YYYYMMDD-NNNN 与设备编号 DEV-{区}-NN。
 * 日期键固定使用 Asia/Shanghai，保证本地与容器（UTC）生成的编号一致。
 */
import type { Prisma } from '../../generated/prisma/client';

export const APP_TIMEZONE = 'Asia/Shanghai';

/** YYYYMMDD（Asia/Shanghai） */
export function dateKeyOf(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return parts.replace(/-/g, '');
}

/** {prefix}-YYYYMMDD-NNNN；在已有编号集合中取下一个未占用序号（从 1 起，gap 安全） */
export function nextCodeFromExisting(prefix: string, existingCodes: string[], date: Date = new Date()): string {
  const base = `${prefix}-${dateKeyOf(date)}-`;
  const used = new Set(existingCodes);
  let seq = 1;
  while (used.has(`${base}${String(seq).padStart(4, '0')}`)) {
    seq += 1;
  }
  return `${base}${String(seq).padStart(4, '0')}`;
}

export type DailyCodeKind = 'EXP' | 'RUN' | 'INT' | 'ALT' | 'DSP' | 'AST' | 'MNT' | 'ALG' | 'RSV' | 'TKT' | 'EXPORT';

/** 在事务内按日生成下一个业务编号（查询当日已有编号 → 取下一个未占用序号） */
export async function nextDailyCode(
  tx: Prisma.TransactionClient,
  kind: DailyCodeKind,
  date: Date = new Date(),
): Promise<string> {
  const prefix = `${kind}-${dateKeyOf(date)}-`;
  let existing: string[] = [];
  switch (kind) {
    case 'EXP':
      existing = (
        await tx.experimentApplication.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'RUN':
      existing = (
        await tx.experimentRun.findMany({
          where: { runNo: { startsWith: prefix } },
          select: { runNo: true },
        })
      ).map((row) => row.runNo);
      break;
    case 'INT':
      existing = (
        await tx.interruptionRecord.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'ALT':
      existing = (
        await tx.alertRecord.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'DSP':
      existing = (
        await tx.dispatchTask.findMany({
          where: { taskNo: { startsWith: prefix } },
          select: { taskNo: true },
        })
      ).map((row) => row.taskNo);
      break;
    case 'AST':
      existing = (
        await tx.experimentAsset.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'MNT':
      existing = (
        await tx.maintenanceRecord.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'ALG':
      existing = (
        await tx.algorithmVersion.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'RSV':
      existing = (
        await tx.resourceReservation.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
    case 'TKT':
      existing = (
        await tx.accessTicket.findMany({
          where: { ticketNo: { startsWith: prefix } },
          select: { ticketNo: true },
        })
      ).map((row) => row.ticketNo);
      break;
    case 'EXPORT':
      existing = (
        await tx.exportRecord.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        })
      ).map((row) => row.code);
      break;
  }
  return nextCodeFromExisting(kind, existing, date);
}

/** 设备编号：DEV-{实验区字母}-{两位序号}，按实验区设备总数 + 1 计算并避让已有编号 */
export async function nextDeviceCode(
  tx: Prisma.TransactionClient,
  labArea: { id: string; code: string },
): Promise<string> {
  const segments = labArea.code.split('-').filter(Boolean);
  const rawLetter = (segments[segments.length - 1] ?? 'X').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const letter = (rawLetter || 'X').slice(0, 2);
  const total = await tx.device.count({ where: { labAreaId: labArea.id } });
  const existing = await tx.device.findMany({
    where: { code: { startsWith: `DEV-${letter}-` } },
    select: { code: true },
  });
  const used = new Set(existing.map((row) => row.code));
  let seq = total + 1;
  let candidate = `DEV-${letter}-${String(seq).padStart(2, '0')}`;
  while (used.has(candidate)) {
    seq += 1;
    candidate = `DEV-${letter}-${String(seq).padStart(2, '0')}`;
  }
  return candidate;
}
