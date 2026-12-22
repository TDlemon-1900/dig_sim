import type { PermissionCode, RoleCode } from '@lab/shared';

/** 已认证用户上下文（由 JWT + DB 当前角色权限计算，挂载到 request.authUser） */
export interface AuthContext {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  roleCode: RoleCode;
  roleName: string;
  permissions: PermissionCode[];
  /** 数据范围：ProjectMember.labAreaIds（ACTIVE）；FIELD 的现场动作/设备写仅限所辖实验区 */
  labAreaIds: string[];
}
