/**
 * 审计日志写入辅助。所有变更操作在事务内调用；审计失败会使事务回滚（不静默）。
 */
import { ROLE_META } from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { AuthContext } from '../types/auth';

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  details?: Prisma.InputJsonValue;
}

/** 构造 AuditLog 创建数据：actorId/actorName/actorRole（中文角色名快照）/action/entityType/entityId/summary/createdAt */
export function buildAuditData(
  actor: AuthContext,
  input: AuditInput,
): Prisma.AuditLogUncheckedCreateInput {
  return {
    actorId: actor.id,
    actorName: actor.displayName,
    actorRole: ROLE_META[actor.roleCode]?.name ?? actor.roleCode,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    summary: input.summary,
    details: input.details,
    createdAt: new Date(),
  };
}
