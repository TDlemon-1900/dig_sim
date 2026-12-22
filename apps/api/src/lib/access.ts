/**
 * 对象级授权 / 数据范围（CR-05，单项目内最小规则）：
 *  - EXPERIMENTER（R1）：列表仅返回本人申请、详情仅本人（他人 403，统一文案）、取消仅本人；
 *  - REQUEST_CANCEL：仅申请人本人或 OPERATOR（R3）可发起；
 *  - FIELD（R4）：现场动作（experiment:field / experiment:confirm_cancel）与设备 POST/PATCH 仅限其
 *    ProjectMember.labAreaIds；ADMIN 设备写不受实验区限制（按权限允许所有）；
 *  - 其余角色读范围不变（单项目）。
 */
import type { AuthContext } from '../types/auth';

export const FORBIDDEN_APPLICATION_MESSAGE = '无权访问该实验申请（仅可查看本人申请）';
export const FORBIDDEN_CANCEL_MESSAGE = '仅申请人本人或实验运营负责人可申请取消该实验';
export const FORBIDDEN_FIELD_AREA_MESSAGE = '当前账号仅可操作所辖实验区内的实验';
export const FORBIDDEN_DEVICE_AREA_MESSAGE = '当前账号仅可维护所辖实验区内的设备';

export function isExperimenter(actor: AuthContext): boolean {
  return actor.roleCode === 'EXPERIMENTER';
}

/** 是否可读取某实验申请（EXPERIMENTER 仅本人；其它角色单项目内可读） */
export function canReadApplication(actor: AuthContext, app: { applicantId: string }): boolean {
  if (isExperimenter(actor)) return app.applicantId === actor.id;
  return true;
}

/** 是否可发起 REQUEST_CANCEL：申请人本人或 OPERATOR（R3） */
export function canRequestCancel(actor: AuthContext, app: { applicantId: string }): boolean {
  return app.applicantId === actor.id || actor.roleCode === 'OPERATOR';
}

/** FIELD 现场动作是否落在其数据范围（所辖实验区）内 */
export function canFieldOperateArea(actor: AuthContext, labAreaId: string): boolean {
  return actor.labAreaIds.includes(labAreaId);
}

/**
 * 设备写权限的数据范围：
 *  - FIELD（R4）：仅所辖实验区；
 *  - 其它具备 device:write 的角色（当前为 ADMIN/R5）：不受实验区限制。
 */
export function canWriteDeviceInArea(actor: AuthContext, labAreaId: string): boolean {
  if (actor.roleCode === 'FIELD') return actor.labAreaIds.includes(labAreaId);
  return true;
}
