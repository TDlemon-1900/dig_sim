/**
 * T2-30 单元测试：data_scope 纯函数（角色默认范围 / 工单白名单 / 作用域判定 / 权限合并）。
 */
import { describe, expect, it } from 'vitest';
import {
  TICKET_GRANTABLE_PERMISSIONS,
  buildDataScope,
  isApplicationInScope,
  isAreaInScope,
  isTicketGrantablePermission,
  mergePermissions,
} from '../../src/lib/data-scope';

const areaA = 'area-a';
const areaB = 'area-b';
const project1 = 'project-1';
const project2 = 'project-2';

describe('Phase 2 T2-30 data_scope 引擎（纯函数）', () => {
  it('角色默认范围：ADMIN=ALL、项目角色=PROJECT、FIELD=LAB_AREA、EXPERIMENTER=OWN、IMPLEMENTER=NONE', () => {
    expect(buildDataScope({ roleCodes: ['ADMIN'] }).mode).toBe('ALL');
    for (const role of ['OPERATOR', 'RESEARCHER', 'MANAGER', 'DELIVERY_LEAD'] as const) {
      const scope = buildDataScope({ roleCodes: [role], projectIds: [project1], labAreaIds: [areaA] });
      expect(scope.mode, role).toBe('PROJECT');
      expect(scope.projectIds).toEqual([project1]);
    }
    const field = buildDataScope({ roleCodes: ['FIELD'], projectIds: [project1], labAreaIds: [areaA] });
    expect(field.mode).toBe('LAB_AREA');
    expect(field.labAreaIds).toEqual([areaA]);
    expect(buildDataScope({ roleCodes: ['EXPERIMENTER'], projectIds: [project1] })).toMatchObject({
      mode: 'OWN',
      ownOnly: true,
    });
    expect(buildDataScope({ roleCodes: ['IMPLEMENTER'], projectIds: [project1], labAreaIds: [areaA] })).toMatchObject({
      mode: 'NONE',
      projectIds: [],
      labAreaIds: [],
    });
  });

  it('多角色取并集：ADMIN > PROJECT > LAB_AREA > OWN > NONE', () => {
    expect(buildDataScope({ roleCodes: ['EXPERIMENTER', 'RESEARCHER'], projectIds: [project1] }).mode).toBe('PROJECT');
    expect(buildDataScope({ roleCodes: ['FIELD', 'RESEARCHER'], projectIds: [project1], labAreaIds: [areaA] }).mode).toBe('PROJECT');
    expect(buildDataScope({ roleCodes: ['EXPERIMENTER', 'FIELD'], labAreaIds: [areaA] }).mode).toBe('LAB_AREA');
    expect(buildDataScope({ roleCodes: ['IMPLEMENTER', 'ADMIN'] }).mode).toBe('ALL');
  });

  it('IMPLEMENTER 仅活动工单提供范围：项目工单=PROJECT、仅实验区工单=LAB_AREA；不因 ProjectMember 获得默认范围', () => {
    expect(buildDataScope({ roleCodes: ['IMPLEMENTER'], projectIds: [project1] }).mode).toBe('NONE');
    expect(
      buildDataScope({
        roleCodes: ['IMPLEMENTER'],
        projectIds: [project1],
        ticketProjectIds: [project2],
      }),
    ).toMatchObject({ mode: 'PROJECT', projectIds: [project2] });
    expect(
      buildDataScope({
        roleCodes: ['IMPLEMENTER'],
        labAreaIds: [areaB],
        ticketLabAreaIds: [areaA],
      }),
    ).toMatchObject({ mode: 'LAB_AREA', projectIds: [], labAreaIds: [areaA] });
  });

  it('isApplicationInScope：OWN/PROJECT/LAB_AREA/ALL/NONE 边界', () => {
    const app = { applicantId: 'u1', projectId: project1, labAreaId: areaA };
    expect(isApplicationInScope({ id: 'u1', dataScope: buildDataScope({ roleCodes: ['EXPERIMENTER'] }) }, app)).toBe(true);
    expect(
      isApplicationInScope(
        { id: 'u2', dataScope: buildDataScope({ roleCodes: ['EXPERIMENTER'], projectIds: [project1] }) },
        app,
      ),
    ).toBe(false);
    const researcher = { id: 'u2', dataScope: buildDataScope({ roleCodes: ['RESEARCHER'], projectIds: [project1] }) };
    expect(isApplicationInScope(researcher, app)).toBe(true);
    expect(
      isApplicationInScope(
        { id: 'u3', dataScope: buildDataScope({ roleCodes: ['RESEARCHER'], projectIds: [project2] }) },
        app,
      ),
    ).toBe(false);
    const fieldA = {
      id: 'u4',
      dataScope: buildDataScope({ roleCodes: ['FIELD'], projectIds: [project1], labAreaIds: [areaA] }),
    };
    expect(isApplicationInScope(fieldA, app)).toBe(true);
    expect(isApplicationInScope(fieldA, { ...app, labAreaId: areaB })).toBe(false);
    expect(isApplicationInScope({ id: 'u5', dataScope: buildDataScope({ roleCodes: ['ADMIN'] }) }, app)).toBe(true);
    expect(
      isApplicationInScope({ id: 'u6', dataScope: buildDataScope({ roleCodes: ['IMPLEMENTER'] }) }, app),
    ).toBe(false);
  });

  it('isAreaInScope：FIELD 辖区、OWN/NONE 不开放设备/区域', () => {
    const field = {
      dataScope: buildDataScope({ roleCodes: ['FIELD'], projectIds: [project1], labAreaIds: [areaA] }),
    };
    expect(isAreaInScope(field, areaA)).toBe(true);
    expect(isAreaInScope(field, areaB)).toBe(false);
    expect(isAreaInScope({ dataScope: buildDataScope({ roleCodes: ['ADMIN'] }) }, areaB)).toBe(true);
    expect(isAreaInScope({ dataScope: buildDataScope({ roleCodes: ['EXPERIMENTER'] }) }, areaA)).toBe(false);
    expect(isAreaInScope({ dataScope: buildDataScope({ roleCodes: ['IMPLEMENTER'] }) }, areaA)).toBe(false);
  });

  it('工单权限白名单：排除 user:manage/role:manage/retention:manage/audit:export 等管理权限', () => {
    for (const forbidden of [
      'user:manage',
      'role:manage',
      'retention:manage',
      'audit:export',
      'project:manage',
      'ops:manage',
      'template:publish',
      'ticket:approve',
    ]) {
      expect(isTicketGrantablePermission(forbidden), forbidden).toBe(false);
    }
    expect(isTicketGrantablePermission('experiment:read')).toBe(true);
    expect(TICKET_GRANTABLE_PERMISSIONS).toContain('device:read');
    expect(isTicketGrantablePermission('not:a:permission')).toBe(false);
  });

  it('mergePermissions：多来源并集、去重、过滤未知码、按 PERMISSION_CODES 稳定排序', () => {
    const merged = mergePermissions(
      ['audit:read', 'experiment:read'],
      ['experiment:read', 'not:a:permission', 'device:write'],
      undefined,
      ['asset:write'],
    );
    expect(merged).toEqual(['experiment:read', 'device:write', 'audit:read', 'asset:write']);
  });
});
