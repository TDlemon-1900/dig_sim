/**
 * Phase 2 / T2-30：RBAC + data_scope 统一求值（纯函数，便于单测）。
 *
 * 角色默认范围（目标矩阵，B08/B14 未关闭前为默认假设）：
 *  - ADMIN：ALL（管理/运维；业务动作仍由权限码控制，不因范围大而绕过职责分离）
 *  - OPERATOR / RESEARCHER / MANAGER / DELIVERY_LEAD：PROJECT（须为有效 ProjectMember）
 *  - FIELD：LAB_AREA（ProjectMember.labAreaIds）
 *  - EXPERIMENTER：OWN（仅本人申请/资料；授权团队范围待 B14）
 *  - IMPLEMENTER：NONE（仅活动工单可临时获得项目/实验区范围与白名单权限）
 */
import type { PermissionCode, RoleCode } from '@lab/shared';
import { PERMISSION_CODES } from '@lab/shared';
import type { DataScope } from '../types/auth';

export const TICKET_GRANTABLE_PERMISSIONS = [
  'experiment:read',
  'experiment:create',
  'experiment:schedule',
  'experiment:field',
  'experiment:cancel',
  'experiment:confirm_cancel',
  'device:read',
  'device:write',
  'template:read',
  'virtual:read',
  'algorithm:read',
  'alerts:read',
  'alerts:manage',
  'ops:read',
  'user:read',
  'audit:read',
] as const satisfies readonly PermissionCode[];

export type TicketGrantablePermission = (typeof TICKET_GRANTABLE_PERMISSIONS)[number];

export function isTicketGrantablePermission(code: string): code is TicketGrantablePermission {
  return (TICKET_GRANTABLE_PERMISSIONS as readonly string[]).includes(code);
}

const PROJECT_ROLES: ReadonlySet<RoleCode> = new Set([
  'OPERATOR',
  'RESEARCHER',
  'MANAGER',
  'DELIVERY_LEAD',
]);

export interface DataScopeInput {
  roleCodes: readonly RoleCode[];
  projectIds?: readonly string[];
  labAreaIds?: readonly string[];
  /** 活动工单授予的项目/实验区范围（与 membership 求并集；仅白名单权限才合并） */
  ticketProjectIds?: readonly string[];
  ticketLabAreaIds?: readonly string[];
}

const uniqueNonEmpty = (values: readonly string[] | undefined): string[] => [
  ...new Set((values ?? []).filter((value) => typeof value === 'string' && value.length > 0)),
];

/**
 * 多角色取并集（最宽范围优先）：ADMIN → PROJECT → LAB_AREA → OWN → NONE。
 * 工单只提供显式的 project/area 范围，不因工单存在就自动升级为 ALL。
 */
export function buildDataScope(input: DataScopeInput): DataScope {
  const roles = new Set(input.roleCodes);
  const projectIds = uniqueNonEmpty(input.projectIds);
  const labAreaIds = uniqueNonEmpty(input.labAreaIds);
  const ticketProjectIds = uniqueNonEmpty(input.ticketProjectIds);
  const ticketLabAreaIds = uniqueNonEmpty(input.ticketLabAreaIds);

  if (roles.has('ADMIN')) {
    return { mode: 'ALL', ownOnly: false, unrestricted: true, projectIds, labAreaIds };
  }
  if ([...roles].some((role) => PROJECT_ROLES.has(role))) {
    return { mode: 'PROJECT', ownOnly: false, unrestricted: false, projectIds, labAreaIds };
  }
  if (roles.has('FIELD')) {
    return { mode: 'LAB_AREA', ownOnly: false, unrestricted: false, projectIds, labAreaIds };
  }
  if (roles.has('EXPERIMENTER')) {
    return { mode: 'OWN', ownOnly: true, unrestricted: false, projectIds, labAreaIds };
  }
  // IMPLEMENTER 或未知角色：即使有 ProjectMember 也不授予默认数据范围；仅活动工单范围生效
  if (ticketProjectIds.length > 0) {
    return {
      mode: 'PROJECT',
      ownOnly: false,
      unrestricted: false,
      projectIds: ticketProjectIds,
      labAreaIds: ticketLabAreaIds,
    };
  }
  if (ticketLabAreaIds.length > 0) {
    return {
      mode: 'LAB_AREA',
      ownOnly: false,
      unrestricted: false,
      projectIds: [],
      labAreaIds: ticketLabAreaIds,
    };
  }
  return { mode: 'NONE', ownOnly: false, unrestricted: false, projectIds: [], labAreaIds: [] };
}

/** 实验申请（或任何带 applicantId/projectId/labAreaId 的对象）是否在统一读范围内 */
export function isApplicationInScope(
  actor: { id: string; dataScope: DataScope },
  app: { applicantId: string; projectId: string; labAreaId: string },
): boolean {
  const scope = actor.dataScope;
  if (scope.unrestricted) return true;
  switch (scope.mode) {
    case 'OWN':
      return app.applicantId === actor.id;
    case 'PROJECT':
      return scope.projectIds.includes(app.projectId);
    case 'LAB_AREA':
      return (
        scope.labAreaIds.includes(app.labAreaId) &&
        (scope.projectIds.length === 0 || scope.projectIds.includes(app.projectId))
      );
    default:
      return false;
  }
}

/** 设备/工位/共享区等带 labAreaId 的资源是否在范围内（不含写操作权限判断） */
export function isAreaInScope(actor: { dataScope: DataScope }, labAreaId: string): boolean {
  const scope = actor.dataScope;
  if (scope.unrestricted) return true;
  if (scope.mode === 'OWN') return false; // OWN 仅申请/资料；设备等资源不开放
  if (scope.mode === 'ALL') return true;
  return scope.labAreaIds.includes(labAreaId);
}

/** 合并多来源权限码，按 PERMISSION_CODES 稳定排序并过滤未知码 */
export function mergePermissions(...sources: ReadonlyArray<readonly string[] | undefined>): PermissionCode[] {
  const allowed = new Set(
    sources
      .flatMap((source) => [...(source ?? [])])
      .filter((code): code is PermissionCode => (PERMISSION_CODES as readonly string[]).includes(code)),
  );
  return PERMISSION_CODES.filter((code) => allowed.has(code));
}
