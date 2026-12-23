/**
 * 对象级授权 / 数据范围（CR-05，单项目内最小规则）：
 *  - EXPERIMENTER（R1）：列表仅返回本人申请、详情仅本人（他人 403，统一文案）、取消仅本人；
 *  - REQUEST_CANCEL：仅申请人本人或 OPERATOR（R3）可发起；
 *  - FIELD（R4）：现场动作（experiment:field / experiment:confirm_cancel）与设备 POST/PATCH 仅限其
 *    ProjectMember.labAreaIds；ADMIN 设备写不受实验区限制（按权限允许所有）；
 *  - 其余角色读范围不变（单项目）。
 */
import type { AuthContext } from '../types/auth';
import type { Prisma } from '../../generated/prisma/client';
import { isApplicationInScope, isAreaInScope } from './data-scope';

export const FORBIDDEN_APPLICATION_MESSAGE = '无权访问该实验申请（仅可查看本人申请）';
export const FORBIDDEN_CANCEL_MESSAGE = '仅申请人本人或实验运营负责人可申请取消该实验';
export const FORBIDDEN_FIELD_AREA_MESSAGE = '当前账号仅可操作所辖实验区内的实验';
export const FORBIDDEN_DEVICE_AREA_MESSAGE = '当前账号仅可维护所辖实验区内的设备';

export function isExperimenter(actor: AuthContext): boolean {
  return actor.roleCode === 'EXPERIMENTER';
}

/** Phase 2 统一 data_scope 读授权：R1 本人、R2/R3/R6/R7 项目、R4 实验区、R5 全部、R8 无工单无数据 */
export function canReadApplication(
  actor: AuthContext,
  app: { applicantId: string; projectId: string; labAreaId: string },
): boolean {
  return isApplicationInScope(actor, app);
}

/** 列表/统计使用的统一申请数据范围（必须与详情、动作、SSE 使用同一口径） */
export function applicationScopeWhere(
  actor: AuthContext,
): Prisma.ExperimentApplicationWhereInput {
  const scope = actor.dataScope;
  if (scope.unrestricted) return {};
  switch (scope.mode) {
    case 'OWN':
      return { applicantId: actor.id };
    case 'PROJECT':
      return { projectId: { in: scope.projectIds } };
    case 'LAB_AREA':
      return { labAreaId: { in: scope.labAreaIds } };
    case 'ALL':
      return {};
    default:
      return { id: { in: [] } };
  }
}

/** 设备/工位/共享区等资源台账读范围：FIELD 限辖区；PROJECT 限项目；R1 设备为参考数据可读；其余默认拒绝 */
export function deviceScopeWhere(actor: AuthContext): Prisma.DeviceWhereInput {
  const scope = actor.dataScope;
  if (scope.unrestricted || scope.mode === 'OWN') return {};
  if (scope.mode === 'PROJECT') return { labArea: { projectId: { in: scope.projectIds } } };
  if (scope.mode === 'LAB_AREA') return { labAreaId: { in: scope.labAreaIds } };
  return { id: { in: [] } };
}

/** 实验区详情/孪生等按区入口的统一读范围（OWN 仍可读参考设备数据） */
export function canReadLabArea(
  actor: AuthContext,
  area: { id: string; projectId: string },
): boolean {
  const scope = actor.dataScope;
  if (scope.unrestricted || scope.mode === 'OWN') return true;
  if (scope.mode === 'PROJECT') return scope.projectIds.includes(area.projectId);
  if (scope.mode === 'LAB_AREA') return scope.labAreaIds.includes(area.id);
  return false;
}

/** 告警按关联申请/设备/中断所属实验区或项目收敛（FIELD 仅辖区；项目角色仅项目） */
export function alertScopeWhere(actor: AuthContext): Prisma.AlertRecordWhereInput {
  const scope = actor.dataScope;
  if (scope.unrestricted || scope.mode === 'OWN') return {};
  if (scope.mode === 'PROJECT') {
    return {
      OR: [
        { application: { projectId: { in: scope.projectIds } } },
        { device: { labArea: { projectId: { in: scope.projectIds } } } },
        { interruption: { run: { labArea: { projectId: { in: scope.projectIds } } } } },
      ],
    };
  }
  if (scope.mode === 'LAB_AREA') {
    return {
      OR: [
        { application: { labAreaId: { in: scope.labAreaIds } } },
        { device: { labAreaId: { in: scope.labAreaIds } } },
        { interruption: { run: { labAreaId: { in: scope.labAreaIds } } } },
      ],
    };
  }
  return { id: { in: [] } };
}

/** 是否可发起 REQUEST_CANCEL：申请人本人或 OPERATOR（R3） */
export function canRequestCancel(actor: AuthContext, app: { applicantId: string }): boolean {
  return app.applicantId === actor.id || actor.roleCode === 'OPERATOR';
}

/** FIELD 现场动作是否落在其数据范围（所辖实验区）内 */
export function canFieldOperateArea(actor: AuthContext, labAreaId: string): boolean {
  return isAreaInScope(actor, labAreaId);
}

/**
 * 设备写权限的数据范围：
 *  - FIELD（R4）：仅所辖实验区；
 *  - 其它具备 device:write 的角色（当前为 ADMIN/R5）：不受实验区限制。
 */
export function canWriteDeviceInArea(actor: AuthContext, labAreaId: string): boolean {
  return isAreaInScope(actor, labAreaId);
}
