/**
 * Phase 2 / T2-13 foundation：权限矩阵 seed 与 DB 约束的实证。
 * 直连 PostgreSQL 验证迁移 SQL 中的部分唯一、排他、CHECK 约束确实生效（不是只写在文档里）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { env } from '../../src/config/env';
import { createPrismaClient } from '../../src/db/prisma';
import { randomUUID } from 'node:crypto';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const users = await prisma.user.count();
    await prisma.$disconnect();
    return users > 0;
  } catch {
    return false;
  }
})();

const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('Phase 2 foundation（T2-13）数据库约束与权限矩阵', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let client: pg.Client;

  beforeAll(async () => {
    raw = createPrismaClient();
    client = new pg.Client({ connectionString: env.DATABASE_URL });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
    await raw.$disconnect();
  });

  it('seed：8 角色 / 31 权限 / 80 条 role_permission（Phase 1 的 52 条全部保留）', async () => {
    const roles = await raw.role.findMany({ include: { rolePermissions: true } });
    expect(roles).toHaveLength(8);
    expect(await raw.permission.count()).toBe(31);
    expect(roles.reduce((sum, role) => sum + role.rolePermissions.length, 0)).toBe(80);
    const byCode = Object.fromEntries(roles.map((role) => [role.code, role.rolePermissions.length]));
    expect(byCode).toMatchObject({
      ADMIN: 20,
      OPERATOR: 15,
      FIELD: 7,
      RESEARCHER: 11,
      EXPERIMENTER: 7,
      MANAGER: 9,
      DELIVERY_LEAD: 10,
      IMPLEMENTER: 1,
    });
    const implementer = await raw.role.findUnique({
      where: { code: 'IMPLEMENTER' },
      include: { rolePermissions: { include: { permission: true } } },
    });
    expect(implementer?.rolePermissions.map((item) => item.permission.code)).toEqual(['ticket:request']);
  });

  it('12 张 Phase 2 支撑表已创建（40 → 52）', async () => {
    const tables = [
      'auth_session',
      'idempotency_record',
      'outbox_event',
      'inbox_receipt',
      'user_role',
      'access_ticket',
      'access_ticket_grant',
      'field_link',
      'resource_hold',
      'alert_note',
      'retention_policy',
      'audit_chain_head',
    ];
    const result = await client.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1::text[])`,
      [tables],
    );
    expect(result.rows.map((row) => row.table_name).sort()).toEqual([...tables].sort());
  });

  it('关键部分唯一/排他/CHECK 约束存在', async () => {
    const constraints = await client.query<{ conname: string }>(
      `select conname from pg_constraint where connamespace = 'public'::regnamespace`,
    );
    const names = new Set(constraints.rows.map((row) => row.conname));
    expect(names.has('resource_reservation_no_overlap')).toBe(true);
    expect(names.has('resource_reservation_window_check')).toBe(true);
    expect(names.has('experiment_application_priority_check')).toBe(true);
    expect(names.has('experiment_run_completeness_check')).toBe(true);
    expect(names.has('queue_entry_status_check')).toBe(true);

    const indexes = await client.query<{ indexname: string }>(
      `select indexname from pg_indexes where schemaname = 'public'`,
    );
    const indexNames = new Set(indexes.rows.map((row) => row.indexname));
    for (const name of [
      'queue_entry_one_waiting_per_application_key',
      'dispatch_task_one_active_per_step_key',
      'flow_version_one_published_per_template_key',
      'map_layout_version_one_published_per_area_key',
      'alert_record_one_active_dedupe_key',
      'user_role_null_safe_unique_key',
      'access_ticket_grant_null_safe_unique_key',
    ]) {
      expect(indexNames.has(name), name).toBe(true);
    }
  });

  it('GiST 排他约束在 HELD 状态也阻止重叠预约（事务内回滚，不污染数据）', async () => {
    await client.query('BEGIN');
    try {
      const resourceId = randomUUID();
      const base = {
        resourceType: 'DEVICE',
        resourceId,
        from: '2030-01-01T00:00:00.000Z',
        to: '2030-01-01T02:00:00.000Z',
        now: new Date().toISOString(),
      };
      await client.query(
        `insert into resource_reservation
          (id, code, "resourceType", "resourceId", "reservedFrom", "reservedTo", status, "capacitySlot", "createdAt", "updatedAt")
         values ($1, $2, $3, $4, $5, $6, 'HELD', 1, $7, $7)`,
        [randomUUID(), `TEST-P2-${randomUUID()}`, base.resourceType, base.resourceId, base.from, base.to, base.now],
      );
      await expect(
        client.query(
          `insert into resource_reservation
            (id, code, "resourceType", "resourceId", "reservedFrom", "reservedTo", status, "capacitySlot", "createdAt", "updatedAt")
           values ($1, $2, $3, $4, $5, $6, 'RESERVED', 1, $7, $7)`,
          [randomUUID(), `TEST-P2-${randomUUID()}`, base.resourceType, base.resourceId, '2030-01-01T01:00:00.000Z', '2030-01-01T03:00:00.000Z', base.now],
        ),
      ).rejects.toMatchObject({ code: '23P01' });
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('共享区 slot 维度排他：不同 slot 可并存，同 slot 重叠被 GiST 拒绝（事务内回滚）', async () => {
    await client.query('BEGIN');
    try {
      const resourceId = randomUUID();
      const base = {
        resourceType: 'SHARED_REGION',
        resourceId,
        from: '2030-02-01T00:00:00.000Z',
        to: '2030-02-01T02:00:00.000Z',
        now: new Date().toISOString(),
      };
      const insertSlot = (slot: number, from = base.from, to = base.to) =>
        client.query(
          `insert into resource_reservation
            (id, code, "resourceType", "resourceId", "reservedFrom", "reservedTo", status, "capacitySlot", "createdAt", "updatedAt")
           values ($1, $2, $3, $4, $5, $6, 'RESERVED', $7, $8, $8)`,
          [randomUUID(), `TEST-CAP-${randomUUID()}`, base.resourceType, base.resourceId, from, to, slot, base.now],
        );
      await insertSlot(1);
      await insertSlot(2);
      await client.query('SAVEPOINT cap_after_slots');
      await expect(insertSlot(1, '2030-02-01T01:00:00.000Z', '2030-02-01T03:00:00.000Z')).rejects.toMatchObject({
        code: '23P01',
      });
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('WAITING 部分唯一、CHECK 生效（事务内回滚）', async () => {
    const app = await client.query<{ id: string }>(
      `select a.id from experiment_application a
        where not exists (select 1 from queue_entry q where q."applicationId" = a.id and q.status = 'WAITING')
        limit 1`,
    );
    expect(app.rows[0]?.id).toBeTruthy();
    await client.query('BEGIN');
    try {
      const now = new Date().toISOString();
      const insert = (status: string, priority = 'P2') =>
        client.query(
          `insert into queue_entry (id, "applicationId", priority, status, "enqueuedAt", "createdAt", "updatedAt")
           values ($1, $2, $3, $4, $5, $5, $5)`,
          [randomUUID(), app.rows[0]!.id, priority, status, now],
        );
      await insert('WAITING');
      await client.query('SAVEPOINT after_waiting');
      await expect(insert('WAITING')).rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT after_waiting');
      await expect(insert('SCHEDULED', 'P9')).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
