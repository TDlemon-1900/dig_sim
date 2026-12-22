import type { PermissionCode, RoleCode } from '@lab/shared';

/** Phase 2 data_scope：ALL（管理）/ PROJECT（项目成员）/ LAB_AREA（辖区）/ OWN（仅本人）/ NONE */
export type DataScopeMode = 'ALL' | 'PROJECT' | 'LAB_AREA' | 'OWN' | 'NONE';

export interface DataScope {
  mode: DataScopeMode;
  ownOnly: boolean;
  unrestricted: boolean;
  projectIds: string[];
  labAreaIds: string[];
}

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
  /** Phase 2：生效的 ProjectMember.projectId 集合 */
  projectIds: string[];
  /** Phase 2：按 effective roles + project_member + 活动工单计算的统一数据范围 */
  dataScope: DataScope;
}
