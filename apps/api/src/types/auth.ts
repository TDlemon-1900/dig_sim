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
}
