/**
 * 集成测试（buildApp + app.inject + 真实 PostgreSQL）— 新权限矩阵 / 一期加固主流程。
 *
 * 覆盖：登录/Cookie/Bearer、401/403 与最小权限矩阵、设备台账（新增/维护/占用保护）、
 * 实验全生命周期（创建→排期→开工→中断→恢复→异常结束 / 完成 / 取消 / 驳回）、
 * 告警严格状态机与关闭留痕、真实报告归档、算法提交+审批（提交人≠批准人）、限流、审计、错误信封、稳定排序。
 *
 * 并发/IDOR/去重/CSRF 等加固用例见 tests/integration/hardening.test.ts。
 * 依赖已迁移 + 已种子的数据库；测试只创建/清理名称以「自动化测试-」开头的记录，不改动种子数据。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { SAFETY_BOUNDARY_NOTICE } from '@lab/shared';
import { buildApp } from '../../src/app';
import { env } from '../../src/config/env';
import { createPrismaClient } from '../../src/db/prisma';

type App = Awaited<ReturnType<typeof buildApp>>;
type Client = ReturnType<typeof createPrismaClient>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const PREFIX = '自动化测试-';
const SUFFIX = Date.now().toString(36);

/**
 * CR-25：报告文件统一按 STORAGE_DIR + reports/<fileName> 解析（不依赖 DB 中绝对 storageUri）。
 * 宿主与容器内运行均成立：env.STORAGE_DIR 由运行环境给出（宿主 apps/api/storage；容器 /app/apps/api/storage）；
 * storageUri 仅作信息字段（种子可能在容器内 seed → file:///app/...，宿主不可直接打开）。
 */
const reportPathOf = (fileName: string): string => path.join(env.STORAGE_DIR, 'reports', fileName);

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const [users, apps] = await Promise.all([
      prisma.user.count(),
      prisma.experimentApplication.count(),
    ]);
    await prisma.$disconnect();
    if (users < 6 || apps < 1) {
      console.warn(
        '[integration] 数据库尚未种子化，跳过集成测试（请先执行 pnpm --filter @lab/api db:seed）',
      );
      return false;
    }
    return true;
  } catch (error) {
    console.warn(
      '[integration] 数据库不可用，跳过集成测试：',
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
})();

const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('API 集成测试（真实数据库 + inject）', () => {
  let app: App;
  let rawPrisma: Client;
  let tokens: Record<string, string> = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ctx: any;
  let opSetCookie = '';
  let devicesByCode: Record<string, { id: string }> = {};
  let userIds: Record<string, string> = {};
  const state = {
    applicationIds: [] as string[],
    deviceIds: [] as string[],
    algorithmIds: [] as string[],
  };

  async function api(
    token: string | null,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    extraHeaders: Record<string, string> = {},
  ) {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await app.inject({
      method,
      url,
      payload: payload === undefined ? undefined : (payload as object),
      headers,
    });
    let body: Json = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = null;
    }
    return { status: res.statusCode, body, headers: res.headers, raw: res };
  }

  async function loginAs(username: string, password: string): Promise<{ token: string; setCookie: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password },
    });
    expect(res.statusCode, `login ${username}`).toBe(200);
    const cookies = res.cookies ?? [];
    const session = cookies.find((cookie) => cookie.name === 'lab_session');
    expect(session?.value, `lab_session cookie for ${username}`).toBeTruthy();
    const raw = res.headers['set-cookie'];
    const setCookie = Array.isArray(raw) ? raw.join('\n') : (raw ?? '');
    return { token: session?.value ?? '', setCookie };
  }

  async function auditActions(entityId: string, entityType = 'ExperimentApplication'): Promise<string[]> {
    const res = await api(
      tokens['operator'],
      'GET',
      `/api/v1/audit-logs?entityType=${entityType}&entityId=${entityId}&pageSize=100`,
    );
    expect(res.status).toBe(200);
    return (res.body.data as Array<{ action: string }>).map((item) => item.action);
  }

  async function createApp(
    token: string,
    overrides: Record<string, unknown> = {},
  ): Promise<{ status: number; body: Json }> {
    const res = await api(token, 'POST', '/api/v1/experiment-applications', {
      name: `${PREFIX}实验-${SUFFIX}-${Math.random().toString(36).slice(2, 7)}`,
      templateId: ctx.tpl1.id,
      flowVersionId: ctx.fv12.id,
      algorithmVersionId: ctx.alg1.id,
      sampleId: ctx.smp1.id,
      labAreaId: ctx.areaA.id,
      priority: 'P2',
      note: `自动化测试创建 ${SUFFIX}`,
      ...overrides,
    });
    if (res.status === 201) state.applicationIds.push(res.body.data.id);
    return res;
  }

  async function createDevice(overrides: Record<string, unknown> = {}): Promise<{ status: number; body: Json }> {
    const res = await api(tokens['admin'], 'POST', '/api/v1/devices', {
      name: `${PREFIX}设备-${SUFFIX}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'MOBILE_ROBOT',
      labAreaId: ctx.areaA.id,
      model: 'Test-Bot',
      ...overrides,
    });
    if (res.status === 201) state.deviceIds.push(res.body.data.id);
    return res;
  }

  async function act(token: string, appId: string, action: string, note?: string) {
    return api(token, 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
      action,
      ...(note !== undefined ? { note } : {}),
    });
  }

  beforeAll(async () => {
    rawPrisma = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });

    const specs: Array<[string, string]> = [
      ['operator', 'Operator@12345'],
      ['field', 'Field@12345'],
      ['researcher', 'Researcher@12345'],
      ['experimenter', 'Experimenter@12345'],
      ['manager', 'Manager@12345'],
      ['admin', 'Admin@12345'],
    ];
    for (const [username, password] of specs) {
      const { token, setCookie } = await loginAs(username, password);
      tokens[username] = token;
      if (username === 'operator') opSetCookie = setCookie;
    }

    const lookups = (await api(tokens['operator'], 'GET', '/api/v1/lookups')).body.data;
    const tpl1 = lookups.templates.find((t: Json) => t.code === 'TPL-001');
    const tpl2 = lookups.templates.find((t: Json) => t.code === 'TPL-002');
    const tpl3 = lookups.templates.find((t: Json) => t.code === 'TPL-003');
    ctx = {
      areaA: lookups.labAreas.find((a: Json) => a.code === 'AREA-A'),
      areaB: lookups.labAreas.find((a: Json) => a.code === 'AREA-B'),
      tpl1,
      tpl2,
      tpl3,
      fv12: tpl1.flowVersions.find((f: Json) => f.version === '1.2'),
      fv10: tpl1.flowVersions.find((f: Json) => f.version === '1.0'),
      fv3: tpl2.flowVersions.find((f: Json) => f.version === '1.1'),
      fv4: tpl3.flowVersions.find((f: Json) => f.version === '1.0'),
      alg1: lookups.algorithms.find((a: Json) => a.name === '抓取策略' && a.version === '1.2.0'),
      alg2: lookups.algorithms.find((a: Json) => a.name === '抓取策略' && a.version === '1.3.0'),
      alg3: lookups.algorithms.find((a: Json) => a.name === '视觉复核模型' && a.version === '0.9.1'),
      smp1: lookups.samples.find((s: Json) => s.code === 'SMP-001'),
      smp3: lookups.samples.find((s: Json) => s.code === 'SMP-003'),
      smp4: lookups.samples.find((s: Json) => s.code === 'SMP-004'),
    };
    const devices = await rawPrisma.device.findMany({ select: { id: true, code: true } });
    devicesByCode = Object.fromEntries(devices.map((d) => [d.code, { id: d.id }]));
    const users = await rawPrisma.user.findMany({ select: { id: true, username: true } });
    userIds = Object.fromEntries(users.map((u) => [u.username, u.id]));
  });

  afterAll(async () => {
    const safe = async (label: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        console.warn(`[integration] 清理 ${label} 失败（非致命）：`, error instanceof Error ? error.message : String(error));
      }
    };
    const apps = state.applicationIds;
    const devices = state.deviceIds;
    const algorithms = state.algorithmIds;

    let alertIds: string[] = [];
    let runNos: string[] = [];
    await safe('查询测试告警/运行', async () => {
      if (apps.length === 0) return;
      const [alerts, runs] = await Promise.all([
        rawPrisma.alertRecord.findMany({ where: { applicationId: { in: apps } }, select: { id: true } }),
        rawPrisma.experimentRun.findMany({ where: { applicationId: { in: apps } }, select: { runNo: true } }),
      ]);
      alertIds = alerts.map((alert) => alert.id);
      runNos = runs.map((run) => run.runNo);
    });

    await safe('释放资源', async () => {
      if (apps.length === 0) return;
      const heldDevices = await rawPrisma.device.findMany({
        where: { currentApplicationId: { in: apps } },
      });
      for (const device of heldDevices) {
        await rawPrisma.device.update({
          where: { id: device.id },
          data: {
            currentApplicationId: null,
            status: device.status === 'OCCUPIED' ? 'AVAILABLE' : device.status,
            dispatchBlocked: false,
            blockReason: null,
          },
        });
      }
      await rawPrisma.station.updateMany({
        where: { currentApplicationId: { in: apps } },
        data: { status: 'FREE', currentApplicationId: null, currentRunId: null, holdReason: null },
      });
      await rawPrisma.sharedRegion.updateMany({
        where: { currentApplicationId: { in: apps } },
        data: { status: 'FREE', occupantCount: 0, currentApplicationId: null, currentRunIds: [], holdReason: null },
      });
    });

    await safe('清理审计日志', async () => {
      const or = [
        ...(apps.length ? [{ entityType: 'ExperimentApplication', entityId: { in: apps } }] : []),
        ...(devices.length ? [{ entityType: 'Device', entityId: { in: devices } }] : []),
        ...(algorithms.length ? [{ entityType: 'AlgorithmVersion', entityId: { in: algorithms } }] : []),
        ...(alertIds.length ? [{ entityType: 'AlertRecord', entityId: { in: alertIds } }] : []),
      ];
      if (or.length === 0) return;
      await rawPrisma.auditLog.deleteMany({ where: { OR: or } });
    });

    await safe('清理实验子记录', async () => {
      if (apps.length === 0) return;
      await rawPrisma.alertRecord.deleteMany({ where: { applicationId: { in: apps } } });
      await rawPrisma.assetLink.deleteMany({ where: { asset: { run: { applicationId: { in: apps } } } } });
      await rawPrisma.experimentAsset.deleteMany({ where: { run: { applicationId: { in: apps } } } });
      await rawPrisma.dispatchTask.deleteMany({ where: { run: { applicationId: { in: apps } } } });
      await rawPrisma.fieldEvent.deleteMany({ where: { run: { applicationId: { in: apps } } } });
      await rawPrisma.stepRecord.deleteMany({ where: { run: { applicationId: { in: apps } } } });
      await rawPrisma.interruptionRecord.deleteMany({ where: { run: { applicationId: { in: apps } } } });
      await rawPrisma.resourceReservation.deleteMany({ where: { applicationId: { in: apps } } });
      await rawPrisma.queueEntry.deleteMany({ where: { applicationId: { in: apps } } });
      await rawPrisma.experimentRun.deleteMany({ where: { applicationId: { in: apps } } });
      await rawPrisma.experimentApplication.deleteMany({ where: { id: { in: apps } } });
    });

    await safe('清理生成的报告文件', async () => {
      for (const runNo of runNos) {
        await rm(path.join(env.STORAGE_DIR, 'reports', `report-${runNo}.md`), { force: true });
      }
    });

    await safe('清理测试设备', async () => {
      if (devices.length === 0) return;
      await rawPrisma.maintenanceRecord.deleteMany({
        where: { resourceType: 'DEVICE', resourceId: { in: devices } },
      });
      await rawPrisma.deviceCapability.deleteMany({ where: { deviceId: { in: devices } } });
      await rawPrisma.device.deleteMany({ where: { id: { in: devices } } });
    });

    await safe('清理测试算法', async () => {
      if (algorithms.length === 0) return;
      await rawPrisma.algorithmVersion.deleteMany({ where: { id: { in: algorithms } } });
    });

    await safe('关闭应用', async () => {
      await app.close();
    });
    await rawPrisma.$disconnect();
  });

  /* ====================================================================== */
  describe('健康检查与 OpenAPI', () => {
    it('GET /health 直接返回 HealthStatus（不带 /api/v1 前缀）', async () => {
      const res = await api(null, 'GET', '/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.database).toBe('up');
      expect(res.body.version).toBeTruthy();
      expect(res.body.timestamp).toBeTruthy();
    });

    it('/docs 与 /docs/json 可访问，OpenAPI 覆盖全部路由并声明 security/tags/summary', async () => {
      const html = await api(null, 'GET', '/docs');
      expect(html.status).toBe(200);
      expect(html.raw.body).toMatch(/swagger|SwaggerUIBundle/i);

      const specRes = await api(null, 'GET', '/docs/json');
      expect(specRes.status).toBe(200);
      const spec = specRes.body;
      expect(String(spec.openapi).startsWith('3.')).toBe(true);
      const expectedPaths = [
        '/health',
        '/api/v1/auth/login',
        '/api/v1/auth/logout',
        '/api/v1/auth/me',
        '/api/v1/dashboard/summary',
        '/api/v1/lookups',
        '/api/v1/devices',
        '/api/v1/devices/{id}',
        '/api/v1/twin/map',
        '/api/v1/experiment-templates',
        '/api/v1/experiment-applications',
        '/api/v1/experiment-applications/{id}',
        '/api/v1/experiment-applications/{id}/actions',
        '/api/v1/virtual-batches',
        '/api/v1/virtual-batches/{id}',
        '/api/v1/algorithm-versions',
        '/api/v1/algorithm-versions/{id}/review',
        '/api/v1/alerts',
        '/api/v1/alerts/{id}',
        '/api/v1/users',
        '/api/v1/audit-logs',
      ];
      for (const p of expectedPaths) {
        expect(spec.paths[p], `OpenAPI path ${p}`).toBeTruthy();
      }
      expect(spec.components.securitySchemes.cookieAuth).toBeTruthy();
      expect(spec.components.securitySchemes.bearerAuth).toBeTruthy();

      const devicesOp = spec.paths['/api/v1/devices'].get;
      expect(devicesOp.tags).toContain('设备');
      expect(devicesOp.summary).toBeTruthy();
      expect(devicesOp.description).toBeTruthy();
      expect(Array.isArray(devicesOp.security)).toBe(true);
      expect(devicesOp.security.length).toBe(2);

      const loginOp = spec.paths['/api/v1/auth/login'].post;
      expect(loginOp.security).toEqual([]);
      expect(loginOp.requestBody?.content?.['application/json']?.schema).toBeTruthy();
      const healthOp = spec.paths['/health'].get;
      expect(healthOp.security).toEqual([]);
      expect(healthOp.tags).toContain('系统');
    });
  });

  /* ====================================================================== */
  describe('认证（Cookie / Bearer / 失败路径）', () => {
    it('登录写入 httpOnly Cookie：HttpOnly / SameSite=Lax / Path=/ / access Max-Age=900, refresh Max-Age=28800', () => {
      const sessionCookie = opSetCookie.split('\n').find((line) => line.startsWith('lab_session=')) ?? '';
      const refreshCookie = opSetCookie.split('\n').find((line) => line.startsWith('lab_refresh=')) ?? '';
      expect(sessionCookie).toMatch(/HttpOnly/i);
      expect(sessionCookie).toMatch(/SameSite=Lax/i);
      expect(sessionCookie).toMatch(/Path=\//);
      expect(sessionCookie).toMatch(/Max-Age=900/);
      expect(refreshCookie).toMatch(/HttpOnly/i);
      expect(refreshCookie).toMatch(/Max-Age=28800/);
      expect(opSetCookie).toMatch(/lab_session=/);
      expect(opSetCookie).not.toMatch(/Secure/i); // 本地 development 且 COOKIE_SECURE=false
    });

    it('登录响应 data.token 与 Cookie 值一致，可直接用于 Authorization: Bearer', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'operator', password: 'Operator@12345' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(typeof body.data.token).toBe('string');
      expect(body.data.token.length).toBeGreaterThan(20);
      const cookieValue = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value;
      expect(body.data.token).toBe(cookieValue);
      const me = await api(body.data.token, 'GET', '/api/v1/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.data.user.username).toBe('operator');
      expect(me.body.data.user.permissions).toContain('experiment:read');
    });

    it('GET /auth/me：Cookie 与 Bearer 均可；权限来自 DB 新矩阵（ADMIN 只读+运维、OPERATOR 无设备写/创建）', async () => {
      const viaCookie = await api(null, 'GET', '/api/v1/auth/me', undefined, {
        cookie: `lab_session=${tokens['operator']}`,
      });
      expect(viaCookie.status).toBe(200);
      expect(viaCookie.body.data.user.username).toBe('operator');
      expect(viaCookie.body.data.user.role.code).toBe('OPERATOR');
      expect(viaCookie.body.data.user.permissions).toContain('experiment:schedule');
      expect(viaCookie.body.data.user.permissions).toContain('algorithm:approve');
      expect(viaCookie.body.data.user.permissions).not.toContain('algorithm:create');
      expect(viaCookie.body.data.user.permissions).not.toContain('device:write');
      expect(viaCookie.body.data.user.permissions).not.toContain('experiment:confirm_cancel');

      const adminMe = await api(tokens['admin'], 'GET', '/api/v1/auth/me');
      expect(adminMe.status).toBe(200);
      expect(adminMe.body.data.user.permissions).toHaveLength(20);
      expect(adminMe.body.data.user.permissions).toContain('device:write');
      expect(adminMe.body.data.user.permissions).toContain('user:manage');
      expect(adminMe.body.data.user.permissions).toContain('ticket:approve');
      expect(adminMe.body.data.user.permissions).not.toContain('experiment:create');
      expect(adminMe.body.data.user.permissions).not.toContain('experiment:schedule');
      expect(adminMe.body.data.user.permissions).not.toContain('algorithm:approve');

      const fieldMe = await api(tokens['field'], 'GET', '/api/v1/auth/me');
      expect(fieldMe.status).toBe(200);
      expect(fieldMe.body.data.user.permissions).toContain('experiment:field');
      expect(fieldMe.body.data.user.permissions).toContain('experiment:confirm_cancel');
      expect(fieldMe.body.data.user.permissions).toContain('device:write');
      expect(fieldMe.body.data.user.permissions).not.toContain('template:read');
      expect(fieldMe.body.data.user.permissions).not.toContain('experiment:cancel');

      const noAuth = await api(null, 'GET', '/api/v1/auth/me');
      expect(noAuth.status).toBe(401);
      expect(noAuth.body.error.code).toBe('UNAUTHORIZED');
      expect(noAuth.body.error.requestId).toBeTruthy();
      expect(noAuth.headers['x-request-id']).toBe(noAuth.body.error.requestId);

      const badToken = await api('not-a-jwt', 'GET', '/api/v1/auth/me');
      expect(badToken.status).toBe(401);
    });

    it('登录失败统一 401「用户名或密码错误」；参数非法 400', async () => {
      const wrongPass = await api(null, 'POST', '/api/v1/auth/login', {
        username: 'operator',
        password: 'Wrong@12345',
      });
      expect(wrongPass.status).toBe(401);
      expect(wrongPass.body.error.code).toBe('UNAUTHORIZED');
      expect(wrongPass.body.error.message).toBe('用户名或密码错误');

      const unknownUser = await api(null, 'POST', '/api/v1/auth/login', {
        username: 'no-such-user',
        password: 'Whatever@12345',
      });
      expect(unknownUser.status).toBe(401);
      expect(unknownUser.body.error.message).toBe('用户名或密码错误');

      const missing = await api(null, 'POST', '/api/v1/auth/login', { username: 'operator' });
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /auth/logout 清除 Cookie（幂等，未登录也可调用）', async () => {
      const res = await api(tokens['operator'], 'POST', '/api/v1/auth/logout');
      expect(res.status).toBe(200);
      const raw = res.headers['set-cookie'];
      const setCookie = Array.isArray(raw) ? raw.join('\n') : (raw ?? '');
      expect(setCookie).toMatch(/lab_session=;/);
      expect(setCookie).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
      const anon = await api(null, 'POST', '/api/v1/auth/logout');
      expect(anon.status).toBe(200);
      // T2-33：登出撤销 auth_session，旧 Bearer 立即 401；随后重新登录以便后续用例继续使用 operator
      expect((await api(tokens['operator'], 'GET', '/api/v1/auth/me')).status).toBe(401);
      const relogin = await loginAs('operator', 'Operator@12345');
      tokens['operator'] = relogin.token;
      opSetCookie = relogin.setCookie;
    });

    it('所有受保护接口未登录均返回 401', async () => {
      const paths = [
        '/api/v1/dashboard/summary',
        '/api/v1/lookups',
        '/api/v1/devices',
        `/api/v1/devices/${devicesByCode['CAM-01']!.id}`,
        '/api/v1/twin/map',
        '/api/v1/experiment-templates',
        '/api/v1/experiment-applications',
        '/api/v1/experiment-applications/00000000-0000-4000-8000-000000000000',
        '/api/v1/virtual-batches',
        '/api/v1/algorithm-versions',
        '/api/v1/alerts',
        '/api/v1/users',
        '/api/v1/audit-logs',
      ];
      for (const p of paths) {
        const res = await api(null, 'GET', p);
        expect(res.status, `GET ${p}`).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
      }
      const write = await api(null, 'POST', '/api/v1/experiment-applications', {
        name: `${PREFIX}未登录创建-${SUFFIX}`,
        templateId: ctx.tpl1.id,
        flowVersionId: ctx.fv12.id,
        algorithmVersionId: ctx.alg1.id,
        sampleId: ctx.smp1.id,
        labAreaId: ctx.areaA.id,
        priority: 'P2',
      });
      expect(write.status).toBe(401);
      expect(write.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  /* ====================================================================== */
  describe('RBAC 权限矩阵（D2 修订：最小权限 + 对象级授权）', () => {
    let createdAppId = '';
    let adminDeviceId = '';

    beforeAll(async () => {
      const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}越权基线-${SUFFIX}` });
      expect(created.status).toBe(201);
      createdAppId = created.body.data.id;
      const ad = await createDevice({ name: `${PREFIX}管理员设备-${SUFFIX}`, type: 'CAMERA', labAreaId: ctx.areaA.id });
      expect(ad.status).toBe(201);
      adminDeviceId = ad.body.data.id;
    });

    it('越权访问返回 403 FORBIDDEN（新矩阵：ADMIN 不参与业务动作、OPERATOR 无设备写、FIELD 无模板/孪生/算法读、R1/R2 无告警读）', async () => {
      const seedAlert = await rawPrisma.alertRecord.findFirst({ where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' } });
      expect(seedAlert).toBeTruthy();
      const seedAlertId = seedAlert?.id ?? '';
      const validAppBody = {
        name: `${PREFIX}越权创建-${SUFFIX}`,
        templateId: ctx.tpl1.id,
        flowVersionId: ctx.fv12.id,
        algorithmVersionId: ctx.alg1.id,
        sampleId: ctx.smp1.id,
        labAreaId: ctx.areaA.id,
        priority: 'P2',
      };
      const validDeviceBody = {
        name: `${PREFIX}越权设备-${SUFFIX}`,
        type: 'CAMERA',
        labAreaId: ctx.areaA.id,
      };
      const cases: Array<[string, string, string, string, unknown?]> = [
        // 运营（OPERATOR）
        ['operator', 'POST', '/api/v1/experiment-applications', 'OPERATOR 无 experiment:create', validAppBody],
        ['operator', 'POST', '/api/v1/devices', 'OPERATOR 无 device:write', validDeviceBody],
        ['operator', 'PATCH', `/api/v1/devices/${adminDeviceId}`, 'OPERATOR 无 device:write', { name: `${PREFIX}改名-${SUFFIX}` }],
        ['operator', 'POST', `/api/v1/experiment-applications/${createdAppId}/actions`, 'OPERATOR 无 confirm_cancel', { action: 'CONFIRM_CANCEL' }],
        // 管理员（ADMIN 只读+运维）
        ['admin', 'POST', '/api/v1/experiment-applications', 'ADMIN 无 experiment:create', validAppBody],
        ['admin', 'POST', `/api/v1/experiment-applications/${createdAppId}/actions`, 'ADMIN 无 experiment:schedule', { action: 'SCHEDULE' }],
        ['admin', 'POST', `/api/v1/experiment-applications/${createdAppId}/actions`, 'ADMIN 无 experiment:field', { action: 'INTERRUPT', note: '越权' }],
        ['admin', 'POST', '/api/v1/algorithm-versions', 'ADMIN 无 algorithm:create', { name: '越权算法', version: '1.0.0' }],
        ['admin', 'POST', `/api/v1/algorithm-versions/${ctx.alg2.id}/review`, 'ADMIN 无 algorithm:approve', { decision: 'APPROVE' }],
        // 现场（FIELD）
        ['field', 'POST', '/api/v1/experiment-applications', 'FIELD 无 experiment:create', validAppBody],
        ['field', 'GET', '/api/v1/users', 'FIELD 无 user:read'],
        ['field', 'GET', '/api/v1/audit-logs', 'FIELD 无 audit:read'],
        ['field', 'GET', '/api/v1/experiment-templates', 'FIELD 无 template:read'],
        ['field', 'GET', '/api/v1/virtual-batches', 'FIELD 无 virtual:read'],
        ['field', 'GET', '/api/v1/algorithm-versions', 'FIELD 无 algorithm:read'],
        ['field', 'POST', '/api/v1/experiment-applications', 'FIELD 无 experiment:create', validAppBody],
        // 研发（RESEARCHER）
        ['researcher', 'POST', `/api/v1/algorithm-versions/${ctx.alg2.id}/review`, 'RESEARCHER 无 algorithm:approve', { decision: 'APPROVE' }],
        ['researcher', 'PATCH', `/api/v1/alerts/${seedAlertId}`, 'RESEARCHER 无 alerts:manage', { status: 'IN_PROGRESS' }],
        ['researcher', 'GET', '/api/v1/alerts', 'RESEARCHER 无 alerts:read'],
        ['researcher', 'GET', '/api/v1/devices', 'RESEARCHER 无 device:read'],
        ['researcher', 'GET', '/api/v1/twin/map', 'RESEARCHER 无 device:read'],
        ['researcher', 'GET', '/api/v1/users', 'RESEARCHER 无 user:read'],
        ['researcher', 'GET', '/api/v1/audit-logs', 'RESEARCHER 无 audit:read'],
        // 实验人员（EXPERIMENTER）
        ['experimenter', 'GET', '/api/v1/users', 'EXPERIMENTER 无 user:read'],
        ['experimenter', 'GET', '/api/v1/audit-logs', 'EXPERIMENTER 无 audit:read'],
        ['experimenter', 'GET', '/api/v1/alerts', 'EXPERIMENTER 无 alerts:read'],
        ['experimenter', 'GET', '/api/v1/virtual-batches', 'EXPERIMENTER 无 virtual:read'],
        ['experimenter', 'GET', '/api/v1/algorithm-versions', 'EXPERIMENTER 无 algorithm:read'],
        ['experimenter', 'POST', '/api/v1/devices', 'EXPERIMENTER 无 device:write', validDeviceBody],
        ['experimenter', 'POST', '/api/v1/algorithm-versions', 'EXPERIMENTER 无 algorithm:create', { name: '越权算法', version: '1.0.0' }],
        ['experimenter', 'PATCH', `/api/v1/alerts/${seedAlertId}`, 'EXPERIMENTER 无 alerts:manage', { status: 'IN_PROGRESS' }],
        // 负责人（MANAGER 只读）
        ['manager', 'POST', '/api/v1/experiment-applications', 'MANAGER 无 experiment:create', validAppBody],
        ['manager', 'POST', '/api/v1/devices', 'MANAGER 无 device:write', validDeviceBody],
        ['manager', 'PATCH', `/api/v1/devices/${adminDeviceId}`, 'MANAGER 无 device:write', { name: `${PREFIX}改名-${SUFFIX}` }],
        ['manager', 'PATCH', `/api/v1/alerts/${seedAlertId}`, 'MANAGER 无 alerts:manage', { status: 'IN_PROGRESS' }],
        ['manager', 'POST', `/api/v1/algorithm-versions/${ctx.alg2.id}/review`, 'MANAGER 无 algorithm:approve', { decision: 'APPROVE' }],
        ['manager', 'POST', `/api/v1/experiment-applications/${createdAppId}/actions`, 'MANAGER 无实验动作权限', { action: 'SCHEDULE' }],
      ];
      for (const [user, method, path, label, payload] of cases) {
        const res = await api(tokens[user]!, method as 'GET' | 'POST' | 'PATCH', path, payload);
        expect(res.status, `${label} → 403`).toBe(403);
        expect(res.body.error.code, `${label} code`).toBe('FORBIDDEN');
      }

      // 现场数据范围：B 区设备不可改（403）；B 区申请动作在 hardening 中覆盖
      const fieldPatchB = await api(tokens['field'], 'PATCH', `/api/v1/devices/${devicesByCode['AMR-03']!.id}`, {
        name: `${PREFIX}越权越区-${SUFFIX}`,
      });
      expect(fieldPatchB.status).toBe(403);
      expect(fieldPatchB.body.error.code).toBe('FORBIDDEN');

      // 现场不得在 B 区登记设备
      const fieldCreateB = await api(tokens['field'], 'POST', '/api/v1/devices', {
        name: `${PREFIX}越权B区设备-${SUFFIX}`,
        type: 'CAMERA',
        labAreaId: ctx.areaB.id,
      });
      expect(fieldCreateB.status).toBe(403);
    });

    it('有权限的角色可访问对应接口（含 ADMIN 设备写/告警处理、FIELD 自区设备写、R1/R2 创建）', async () => {
      // 运营接口
      expect((await api(tokens['manager'], 'GET', '/api/v1/users')).status).toBe(200);
      expect((await api(tokens['manager'], 'GET', '/api/v1/audit-logs')).status).toBe(200);
      expect((await api(tokens['admin'], 'GET', '/api/v1/users')).status).toBe(200);
      expect((await api(tokens['admin'], 'GET', '/api/v1/audit-logs')).status).toBe(200);
      expect((await api(tokens['operator'], 'GET', '/api/v1/audit-logs')).status).toBe(200);
      expect((await api(tokens['operator'], 'GET', '/api/v1/users')).status).toBe(200);
      // 各角色读接口
      expect((await api(tokens['field'], 'GET', '/api/v1/alerts')).status).toBe(200);
      expect((await api(tokens['field'], 'GET', '/api/v1/devices')).status).toBe(200);
      expect((await api(tokens['field'], 'GET', '/api/v1/experiment-applications')).status).toBe(200);
      expect((await api(tokens['field'], 'GET', '/api/v1/lookups')).status).toBe(200);
      expect((await api(tokens['researcher'], 'GET', '/api/v1/virtual-batches')).status).toBe(200);
      expect((await api(tokens['researcher'], 'GET', '/api/v1/algorithm-versions')).status).toBe(200);
      expect((await api(tokens['researcher'], 'GET', '/api/v1/experiment-templates')).status).toBe(200);
      expect((await api(tokens['experimenter'], 'GET', '/api/v1/devices')).status).toBe(200);
      expect((await api(tokens['experimenter'], 'GET', '/api/v1/experiment-templates')).status).toBe(200);
      expect((await api(tokens['operator'], 'GET', '/api/v1/twin/map')).status).toBe(200);
      expect((await api(tokens['experimenter'], 'GET', '/api/v1/twin/map')).status).toBe(200);
      expect((await api(tokens['field'], 'GET', '/api/v1/twin/map')).status).toBe(200);
      // 现场可登记所辖 A 区设备，并可修改该设备
      const fieldCreated = await api(tokens['field'], 'POST', '/api/v1/devices', {
        name: `${PREFIX}现场自建设备-${SUFFIX}`,
        type: 'CAMERA',
        labAreaId: ctx.areaA.id,
      });
      expect(fieldCreated.status).toBe(201);
      state.deviceIds.push(fieldCreated.body.data.id);
      const fieldPatchOwn = await api(tokens['field'], 'PATCH', `/api/v1/devices/${fieldCreated.body.data.id}`, {
        name: `${PREFIX}现场自建设备-更名-${SUFFIX}`,
        model: 'Field-Edited',
      });
      expect(fieldPatchOwn.status).toBe(200);
      expect(fieldPatchOwn.body.data.name).toBe(`${PREFIX}现场自建设备-更名-${SUFFIX}`);
      // 管理员可写任意实验区设备（B 区自建设备改维护责任人，不动种子数据）
      const adminCreateB = await createDevice({
        name: `${PREFIX}管理员B区设备-${SUFFIX}`,
        type: 'CAMERA',
        labAreaId: ctx.areaB.id,
      });
      expect(adminCreateB.status).toBe(201);
      const adminPatchB = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${adminCreateB.body.data.id}`, {
        maintenanceOwner: `${PREFIX}管理员`,
      });
      expect(adminPatchB.status).toBe(200);
      expect(adminPatchB.body.data.maintenanceOwner).toBe(`${PREFIX}管理员`);
    });
  });

  /* ====================================================================== */
  describe('只读数据契约（种子数据 + 权限收敛）', () => {
    it('仪表盘：结构完整（8 统计 / 9 申请状态 / 4 设备状态），按权限与数据范围收敛', async () => {
      const expectedDevicesTotal = await rawPrisma.device.count();
      const activeAlerts = await rawPrisma.alertRecord.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } });
      const activeBatches = await rawPrisma.virtualBatch.count({ where: { status: { in: ['QUEUED', 'RUNNING', 'PARTIAL_FAILED'] } } });
      const templateCount = await rawPrisma.experimentTemplate.count({ where: { status: 'ACTIVE' } });

      const get = async (user: string) => {
        const res = await api(tokens[user], 'GET', '/api/v1/dashboard/summary');
        expect(res.status, `dashboard ${user}`).toBe(200);
        return res.body.data;
      };
      const assertShape = (d: Json) => {
        expect(Object.keys(d.stats).sort()).toEqual(
          [
            'applicationsActive',
            'applicationsTotal',
            'devicesInMaintenance',
            'devicesOnline',
            'devicesTotal',
            'openAlerts',
            'publishedTemplates',
            'runningBatches',
          ].sort(),
        );
        expect(Object.keys(d.applicationsByStatus)).toHaveLength(9);
        expect(Object.keys(d.devicesByStatus)).toHaveLength(4);
        expect(Array.isArray(d.recentApplications)).toBe(true);
        expect(Array.isArray(d.openAlerts)).toBe(true);
        expect(Array.isArray(d.runningBatches)).toBe(true);
        expect(Object.values(d.applicationsByStatus).reduce((a: number, b: unknown) => a + Number(b), 0)).toBe(d.stats.applicationsTotal);
        expect(Object.values(d.devicesByStatus).reduce((a: number, b: unknown) => a + Number(b), 0)).toBe(d.stats.devicesTotal);
      };

      // operator（全读）：全量数据
      const op = await get('operator');
      assertShape(op);
      expect(op.stats.devicesTotal).toBe(expectedDevicesTotal);
      expect(op.stats.openAlerts).toBe(activeAlerts);
      expect(op.stats.runningBatches).toBe(activeBatches);
      expect(op.stats.publishedTemplates).toBe(templateCount);
      expect(op.openAlerts.length).toBe(Math.min(activeAlerts, 5));
      expect(op.runningBatches.length).toBe(Math.min(activeBatches, 3));

      // admin / manager：全读，数据同口径
      for (const role of ['admin', 'manager']) {
        const d = await get(role);
        assertShape(d);
        expect(d.stats.devicesTotal).toBe(expectedDevicesTotal);
        expect(d.stats.openAlerts).toBe(activeAlerts);
        expect(d.stats.runningBatches).toBe(activeBatches);
        expect(d.stats.publishedTemplates).toBe(templateCount);
      }

      // experimenter：仅本人申请；无 alerts:read/virtual:read → 空；有 device/template 读
      const exp = await get('experimenter');
      assertShape(exp);
      expect(exp.stats.openAlerts).toBe(0);
      expect(exp.openAlerts).toEqual([]);
      expect(exp.stats.runningBatches).toBe(0);
      expect(exp.runningBatches).toEqual([]);
      expect(exp.stats.devicesTotal).toBe(expectedDevicesTotal);
      expect(exp.stats.publishedTemplates).toBe(templateCount);
      const ownTotal = await rawPrisma.experimentApplication.count({ where: { applicantId: userIds['experimenter'] } });
      expect(exp.stats.applicationsTotal).toBe(ownTotal);
      expect(exp.recentApplications.every((a: Json) => a.applicant.name === '赵实验')).toBe(true);
      for (const status of ['DRAFT', 'PENDING', 'SCHEDULED', 'RUNNING', 'INTERRUPTED', 'CANCELLING', 'COMPLETED', 'CANCELLED', 'FAILED']) {
        const ownCount = await rawPrisma.experimentApplication.count({
          where: { applicantId: userIds['experimenter'], status },
        });
        expect(exp.applicationsByStatus[status], `experimenter ${status}`).toBe(ownCount);
      }

      // researcher：全量申请（非 R1）；无 alerts/device 读 → 对应为空/0；有 virtual/template 读
      const res = await get('researcher');
      assertShape(res);
      expect(res.stats.devicesTotal).toBe(0);
      expect(res.stats.devicesOnline).toBe(0);
      expect(res.stats.devicesInMaintenance).toBe(0);
      expect(Object.values(res.devicesByStatus).every((v) => v === 0)).toBe(true);
      expect(res.stats.openAlerts).toBe(0);
      expect(res.openAlerts).toEqual([]);
      expect(res.stats.publishedTemplates).toBe(templateCount);
      expect(res.stats.runningBatches).toBe(activeBatches);
      expect(res.stats.applicationsTotal).toBe(await rawPrisma.experimentApplication.count());

      // field：无 virtual/template 读；有 alerts/device 读；Phase 2 data_scope 仅辖区 A（设备/告警/申请同口径）
      const field = await get('field');
      assertShape(field);
      expect(field.stats.runningBatches).toBe(0);
      expect(field.runningBatches).toEqual([]);
      expect(field.stats.publishedTemplates).toBe(0);
      const fieldDevicesTotal = await rawPrisma.device.count({ where: { labAreaId: ctx.areaA.id } });
      expect(field.stats.devicesTotal).toBe(fieldDevicesTotal);
      const fieldAlertRows = await rawPrisma.alertRecord.findMany({
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
        select: {
          application: { select: { labAreaId: true } },
          device: { select: { labAreaId: true } },
          interruption: { select: { run: { select: { labAreaId: true } } } },
        },
      });
      const fieldActiveAlerts = fieldAlertRows.filter(
        (row) =>
          row.application?.labAreaId === ctx.areaA.id ||
          row.device?.labAreaId === ctx.areaA.id ||
          row.interruption?.run.labAreaId === ctx.areaA.id,
      ).length;
      expect(field.stats.openAlerts).toBe(fieldActiveAlerts);
      expect(field.openAlerts.length).toBe(Math.min(fieldActiveAlerts, 5));
    });

    it('lookups 与模板：A/B 区、3 模板、5 算法、4 样件、3 场景；标准流程 5 步含交接确认', async () => {
      const lookups = await api(tokens['operator'], 'GET', '/api/v1/lookups');
      expect(lookups.status).toBe(200);
      const d = lookups.body.data;
      expect(d.labAreas.map((a: Json) => a.code)).toEqual(['AREA-A', 'AREA-B']);
      expect(d.templates).toHaveLength(3);
      expect(d.algorithms.length).toBeGreaterThanOrEqual(5);
      expect(d.samples).toHaveLength(4);
      expect(d.scenarios).toHaveLength(3);
      const tpl1 = d.templates.find((t: Json) => t.code === 'TPL-001');
      expect(tpl1.name).toContain('标准流程');
      const pubVersion = (tpl: Json) => tpl.flowVersions.find((f: Json) => f.id === tpl.currentFlowVersionId);
      expect(pubVersion(tpl1)?.version).toBe('1.2');
      expect(pubVersion(tpl1)?.status).toBe('PUBLISHED');
      const fv12 = tpl1.flowVersions.find((f: Json) => f.version === '1.2');
      expect(fv12.steps).toHaveLength(5);
      expect(fv12.steps.map((s: Json) => s.code)).toEqual([
        'FEED',
        'HANDOVER_CONFIRM',
        'GRASP',
        'VISUAL_REVIEW',
        'ARCHIVE',
      ]);
      expect(fv12.steps.filter((s: Json) => s.requiredConfirmation).map((s: Json) => s.code)).toEqual(['HANDOVER_CONFIRM']);

      const templates = await api(tokens['experimenter'], 'GET', '/api/v1/experiment-templates');
      expect(templates.status).toBe(200);
      expect(templates.body.data).toHaveLength(3);
      const tpl2 = d.templates.find((t: Json) => t.code === 'TPL-002');
      expect(pubVersion(tpl2)?.version).toBe('1.1');
      const tpl3 = d.templates.find((t: Json) => t.code === 'TPL-003');
      expect(pubVersion(tpl3)?.version).toBe('1.0');
    });

    it('设备列表/筛选/搜索/详情与默认能力；排序稳定（code asc）', async () => {
      const list = await api(tokens['operator'], 'GET', '/api/v1/devices?page=1&pageSize=100');
      expect(list.status).toBe(200);
      expect(list.body.meta.total).toBeGreaterThanOrEqual(10);
      const codes = list.body.data.map((d: Json) => d.code);
      expect(codes).toEqual([...codes].sort());
      expect(list.body.data.every((d: Json) => typeof d.labAreaName === 'string' && Array.isArray(d.capabilities))).toBe(true);

      const amr = list.body.data.find((d: Json) => d.code === 'AMR-01');
      expect(amr.type).toBe('MOBILE_ROBOT');
      expect(amr.status).toBe('OCCUPIED');
      expect(amr.capabilities.map((c: Json) => c.code)).toEqual(['MOBILE_TRANSPORT', 'POSITIONING']);

      const filtered = await api(tokens['operator'], 'GET', '/api/v1/devices?status=AVAILABLE&labAreaId=' + ctx.areaA.id);
      expect(filtered.status).toBe(200);
      expect(filtered.body.data.every((d: Json) => d.status === 'AVAILABLE' && d.labAreaId === ctx.areaA.id)).toBe(true);

      const searched = await api(tokens['operator'], 'GET', '/api/v1/devices?search=CAM');
      expect(searched.status).toBe(200);
      expect(searched.body.data.every((d: Json) => /CAM/i.test(`${d.code}${d.name}`))).toBe(true);
      expect(searched.body.data.length).toBeGreaterThanOrEqual(3);

      const detail = await api(tokens['operator'], 'GET', `/api/v1/devices/${devicesByCode['ARM-01']!.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data.code).toBe('ARM-01');
      expect(detail.body.data.capabilities[0].code).toBe('PICK_PLACE');
      expect((await api(tokens['operator'], 'GET', '/api/v1/devices/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    });

    it('孪生地图：单实验区 TwinMapDTO（布局 1000×620、节点坐标在画布内、默认区/A/B 区、serverTime）', async () => {
      // 默认取第一个实验区（A 区）
      const resA = await api(tokens['operator'], 'GET', '/api/v1/twin/map');
      expect(resA.status).toBe(200);
      const a = resA.body.data;
      expect(a.labArea.code).toBe('AREA-A');
      expect(a.layout).toMatchObject({ width: 1000, height: 620 });
      expect(typeof a.layout.version).toBe('string');
      expect(a.layout.updatedAt).toBeTruthy();
      expect(a.serverTime).toBeTruthy();
      const areaADeviceCount = await rawPrisma.device.count({ where: { labAreaId: ctx.areaA.id } });
      expect(a.devices.length).toBe(areaADeviceCount);
      expect(a.devices.length).toBeGreaterThanOrEqual(6);
      expect(a.stations.length).toBeGreaterThanOrEqual(3);
      expect(a.sharedRegions.length).toBeGreaterThanOrEqual(3);
      const all = [...a.devices, ...a.stations, ...a.sharedRegions];
      expect(all.every((x: Json) => x.x >= 0 && x.x <= 1000 && x.y >= 0 && x.y <= 620)).toBe(true);
      const amr01 = a.devices.find((x: Json) => x.code === 'AMR-01');
      expect(amr01.status).toBe('OCCUPIED');
      expect(amr01.currentApplicationCode).toBe('EXP-20261222-0002');
      expect(amr01.capabilities).toEqual(['MOBILE_TRANSPORT', 'POSITIONING']);
      expect(amr01.x).toBeTypeOf('number');
      expect(amr01.y).toBeTypeOf('number');

      // 指定 B 区：4 台设备；无布局覆盖的节点回退实体坐标（x/y 仍为数字）
      const resB = await api(tokens['operator'], 'GET', `/api/v1/twin/map?labAreaId=${ctx.areaB.id}`);
      expect(resB.status).toBe(200);
      const b = resB.body.data;
      expect(b.labArea.code).toBe('AREA-B');
      const areaBDeviceCount = await rawPrisma.device.count({ where: { labAreaId: ctx.areaB.id } });
      expect(b.devices.length).toBe(areaBDeviceCount);
      expect(b.devices.length).toBeGreaterThanOrEqual(4);
      expect(b.devices.every((x: Json) => typeof x.x === 'number' && typeof x.y === 'number')).toBe(true);
      expect(b.stations.length).toBeGreaterThanOrEqual(2);
      expect(b.sharedRegions.length).toBeGreaterThanOrEqual(2);
      expect([...b.devices, ...b.stations, ...b.sharedRegions].every((x: Json) => x.x >= 0 && x.x <= 1000 && x.y >= 0 && x.y <= 620)).toBe(true);

      // 不存在的实验区 → 404
      const missing = await api(tokens['operator'], 'GET', '/api/v1/twin/map?labAreaId=00000000-0000-4000-8000-000000000000');
      expect(missing.status).toBe(404);
    });

    it('实验列表/详情：种子标准流程实验完整闭环；报告资产为真实本地文件（存在、sha256/字节数一致）', async () => {
      const list = await api(tokens['operator'], 'GET', '/api/v1/experiment-applications?search=EXP-20261218-0001');
      expect(list.status).toBe(200);
      const app = list.body.data.find((a: Json) => a.code === 'EXP-20261218-0001');
      expect(app).toBeTruthy();
      expect(app.status).toBe('COMPLETED');
      expect(app.applicant.name).toBe('赵实验');
      expect(app.flowVersion.version).toBe('1.2');
      expect(app.algorithmVersion.version).toBe('1.2.0');
      expect(app.sample.code).toBe('SMP-001');

      const detail = await api(tokens['operator'], 'GET', `/api/v1/experiment-applications/${app.id}`);
      expect(detail.status).toBe(200);
      const d = detail.body.data;
      expect(d.run.runNo).toBe('RUN-20261218-0001');
      expect(d.run.status).toBe('COMPLETED');
      const seedRun = await rawPrisma.experimentRun.findFirst({ where: { applicationId: app.id } });
      expect(seedRun?.archiveStatus).toBe('COMPLETE');
      expect(seedRun?.dataCompleteness).toBe(100);
      expect(d.steps).toHaveLength(5);
      expect(d.steps.every((s: Json) => s.status === 'COMPLETED')).toBe(true);
      expect(d.events.length).toBeGreaterThanOrEqual(5);
      expect(d.assets.map((a: Json) => a.assetType)).toEqual(expect.arrayContaining(['IMAGE', 'LOG', 'RESULT']));
      expect(d.dispatchTasks.length).toBeGreaterThanOrEqual(5);
      expect(d.auditLogs.map((a: Json) => a.action)).toEqual(
        expect.arrayContaining(['experiment.create', 'experiment.schedule', 'experiment.start', 'experiment.complete']),
      );
      expect(d.safetyNotice).toBe(SAFETY_BOUNDARY_NOTICE);
      expect(d.allowedActions).toEqual([]);

      // 真实本地报告文件（CR-11）：file:// URI、sha256、字节数与磁盘一致
      const report = d.assets.find((a: Json) => a.assetType === 'RESULT');
      expect(report).toBeTruthy();
      expect(report.status).toBe('AVAILABLE');
      expect(report.fileName).toBe('report-RUN-20261218-0001.md');
      const dbAsset = await rawPrisma.experimentAsset.findUnique({ where: { id: report.id } });
      expect(dbAsset?.requiredForArchive).toBe(true);
      // storageUri 仅信息字段（file://...）；文件定位统一走 STORAGE_DIR + fileName（CR-25）
      expect(dbAsset?.storageUri).toMatch(/^file:\/\//);
      expect(dbAsset?.checksum).toMatch(/^[a-f0-9]{64}$/);
      const filePath = reportPathOf(report.fileName);
      expect(filePath).toBe(path.join(env.STORAGE_DIR, 'reports', 'report-RUN-20261218-0001.md'));
      const content = await readFile(filePath, 'utf8');
      const actualSize = Buffer.byteLength(content, 'utf8');
      expect(report.sizeBytes).toBe(actualSize);
      expect(dbAsset?.sizeBytes).toBe(actualSize);
      expect(createHash('sha256').update(content, 'utf8').digest('hex')).toBe(dbAsset!.checksum);
      expect(content).toContain('EXP-20261218-0001');
      expect(content).toContain('结论：通过（PASS）');
      expect(content).toContain('RUN-20261218-0001');
    });

    it('虚拟批次：实时统计（75% / 100% / 60% / null）与失败原因聚合；列表 createdAt desc 稳定排序', async () => {
      const list = await api(tokens['operator'], 'GET', '/api/v1/virtual-batches?page=1&pageSize=100');
      expect(list.status).toBe(200);
      const rows = list.body.data as Json[];
      expect(rows.length).toBe(4);
      const stats = rows.map((b) => `${b.totalRuns}:${b.succeededRuns}:${b.failedRuns}:${b.successRate}`).sort();
      expect(stats).toEqual(['0:0:0:null', '5:3:0:60', '6:6:0:100', '8:6:2:75'].sort());
      expect(rows.every((b) => b.batchNo && b.algorithmVersion?.name && b.status)).toBe(true);

      const sorted = [...rows].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
      expect(rows.map((b) => b.id)).toEqual(sorted.map((b) => b.id));

      // 详情：runs + failureReasons 聚合
      const partial = rows.find((b) => b.status === 'PARTIAL_FAILED');
      expect(partial).toBeTruthy();
      const detail = await api(tokens['operator'], 'GET', `/api/v1/virtual-batches/${partial.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data.runs.length).toBe(partial.totalRuns);
      expect(detail.body.data.failedRuns).toBe(2);
      expect(detail.body.data.successRate).toBe(75);
      expect(detail.body.data.failureReasons.length).toBeGreaterThanOrEqual(1);
      expect(detail.body.data.failureReasons[0]).toHaveProperty('reason');
      expect(detail.body.data.failureReasons[0]).toHaveProperty('count');
      expect(detail.body.data.failureReasons.reduce((sum: number, x: Json) => sum + x.count, 0)).toBe(2);
      expect((await api(tokens['operator'], 'GET', '/api/v1/virtual-batches/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    });

    it('用户列表与审计日志（新矩阵权限数、createdAt desc 稳定排序）', async () => {
      const users = await api(tokens['operator'], 'GET', '/api/v1/users?page=1&pageSize=100');
      expect(users.status).toBe(200);
      const list = users.body.data as Json[];
      expect(list.length).toBeGreaterThanOrEqual(6);
      expect(list.map((u) => u.username)).toEqual(
        expect.arrayContaining(['admin', 'operator', 'field', 'researcher', 'experimenter', 'manager']),
      );
      expect(list.every((u) => typeof u.isActive === 'boolean' && u.role?.code && Array.isArray(u.permissions))).toBe(true);
      expect(list.find((u) => u.username === 'admin').permissions).toHaveLength(20);
      expect(list.find((u) => u.username === 'operator').permissions).not.toContain('device:write');
      expect(list.find((u) => u.username === 'field').permissions).not.toContain('template:read');
      expect((await api(tokens['operator'], 'GET', '/api/v1/users?search=陈')).body.data.map((u: Json) => u.username)).toContain('researcher');

      const audits = await api(tokens['operator'], 'GET', '/api/v1/audit-logs?page=1&pageSize=10');
      expect(audits.status).toBe(200);
      expect(audits.body.meta.total).toBeGreaterThanOrEqual(50);
      expect(audits.body.data).toHaveLength(10);
      const rows = audits.body.data as Json[];
      for (let i = 1; i < rows.length; i += 1) {
        const prev = rows[i - 1];
        const cur = rows[i];
        expect(prev.createdAt >= cur.createdAt, 'audit createdAt 非递增').toBe(true);
        if (prev.createdAt === cur.createdAt) expect(prev.id > cur.id, '同时刻按 id desc').toBe(true);
      }
      expect(rows[0]).toHaveProperty('actorName');
      expect(rows[0]).toHaveProperty('actorRole');
      expect(rows[0]).toHaveProperty('action');
      expect(rows[0]).toHaveProperty('entityType');
      expect(rows[0]).toHaveProperty('summary');
    });
  });

  /* ====================================================================== */
  describe('设备新增 / 维护 / 占用保护（CR-02）', () => {
    let deviceId = '';
    let deviceCode = '';
    const deviceName = `${PREFIX}视觉相机-${SUFFIX}`;

    it('新增设备：自动编号 DEV-A-NN、默认能力、默认状态/位置、审计 device.create', async () => {
      const res = await api(tokens['admin'], 'POST', '/api/v1/devices', {
        name: deviceName,
        type: 'CAMERA',
        labAreaId: ctx.areaA.id,
        model: 'Test Cam',
        maintenanceOwner: `${PREFIX}责任人`,
      });
      expect(res.status).toBe(201);
      const d = res.body.data;
      state.deviceIds.push(d.id);
      deviceId = d.id;
      deviceCode = d.code;
      expect(d.code).toMatch(/^DEV-A-\d{2}$/);
      expect(d.type).toBe('CAMERA');
      expect(d.status).toBe('AVAILABLE');
      expect(d.connectivity).toBe('ONLINE');
      expect(d.labAreaId).toBe(ctx.areaA.id);
      expect(d.labAreaName).toContain('A 区');
      expect(d.capabilities.map((c: Json) => c.code)).toEqual(['VISUAL_INSPECTION']);
      expect(typeof d.positionX).toBe('number');
      expect(typeof d.positionY).toBe('number');
      const dbCreated = await rawPrisma.device.findUnique({ where: { id: d.id } });
      expect(dbCreated?.dispatchBlocked).toBe(false);
      expect(dbCreated?.currentApplicationId).toBeNull();
      expect(dbCreated?.labAreaId).toBe(ctx.areaA.id);

      const audits = await auditActions(deviceId, 'Device');
      expect(audits).toContain('device.create');
      const audit = await rawPrisma.auditLog.findFirst({ where: { entityType: 'Device', entityId: deviceId, action: 'device.create' } });
      expect(audit?.summary).toContain(deviceCode);
    });

    it('PATCH → MAINTENANCE：写维护记录、阻断派发、twin 同步；恢复 AVAILABLE 关闭维护记录', async () => {
      const toMaint = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${deviceId}`, {
        status: 'MAINTENANCE',
        model: 'Test Cam v2',
        maintenanceOwner: `${PREFIX}维护员`,
      });
      expect(toMaint.status).toBe(200);
      expect(toMaint.body.data.status).toBe('MAINTENANCE');
      expect(toMaint.body.data.model).toBe('Test Cam v2');
      expect(toMaint.body.data.maintenanceOwner).toBe(`${PREFIX}维护员`);
      const dbMaint = await rawPrisma.device.findUnique({ where: { id: deviceId } });
      expect(dbMaint?.dispatchBlocked).toBe(true);
      expect(dbMaint?.blockReason).toBe('MAINTENANCE');
      const mnt = await rawPrisma.maintenanceRecord.findFirst({
        where: { resourceType: 'DEVICE', resourceId: deviceId },
        orderBy: { createdAt: 'desc' },
      });
      expect(mnt?.status).toBe('IN_PROGRESS');
      expect(mnt?.affectsDispatch).toBe(true);
      expect(mnt?.code).toMatch(/^MNT-\d{8}-\d{4}$/);

      const twin = await api(tokens['operator'], 'GET', `/api/v1/twin/map?labAreaId=${ctx.areaA.id}`);
      expect(twin.status).toBe(200);
      const node = twin.body.data.devices.find((x: Json) => x.id === deviceId);
      expect(node.status).toBe('MAINTENANCE');
      expect(node.currentApplicationCode).toBeNull();

      const toAvailable = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${deviceId}`, {
        status: 'AVAILABLE',
      });
      expect(toAvailable.status).toBe(200);
      expect(toAvailable.body.data.status).toBe('AVAILABLE');
      const dbAvailable = await rawPrisma.device.findUnique({ where: { id: deviceId } });
      expect(dbAvailable?.dispatchBlocked).toBe(false);
      expect(dbAvailable?.blockReason).toBeNull();
      const mntAfter = await rawPrisma.maintenanceRecord.findFirst({
        where: { resourceType: 'DEVICE', resourceId: deviceId },
        orderBy: { createdAt: 'desc' },
      });
      expect(mntAfter?.status).toBe('COMPLETED');
      expect(mntAfter?.actualEndAt).toBeTruthy();
      const audits = await auditActions(deviceId, 'Device');
      expect(audits.filter((a) => a === 'device.update').length).toBe(2);
    });

    it('PATCH 约束：空 body 400、非法状态 400、OCCUPIED 400、不存在 404；活跃占用设备禁止改状态/实验区/类型（409）', async () => {
      expect((await api(tokens['admin'], 'PATCH', `/api/v1/devices/${deviceId}`, {})).status).toBe(400);
      const bad = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${deviceId}`, { status: 'BROKEN' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_ERROR');
      expect((await api(tokens['admin'], 'PATCH', '/api/v1/devices/00000000-0000-4000-8000-000000000000', { name: '不存在设备' })).status).toBe(404);

      // 禁止手动置 OCCUPIED（即使对空闲设备）
      const occupied = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${deviceId}`, { status: 'OCCUPIED' });
      expect(occupied.status).toBe(400);
      expect(occupied.body.error.code).toBe('VALIDATION_ERROR');
      expect(occupied.body.error.message).toContain('OCCUPIED');
      expect(occupied.body.error.details[0].path).toEqual(['status']);

      // 种子 AMR-01 正被 RUNNING 申请占用 → 改 AVAILABLE/MAINTENANCE/DISABLED 均 409
      const amr01Id = devicesByCode['AMR-01']!.id;
      for (const status of ['AVAILABLE', 'MAINTENANCE', 'DISABLED']) {
        const res = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${amr01Id}`, { status });
        expect(res.status, `AMR-01 → ${status}`).toBe(409);
        expect(res.body.error.code).toBe('CONFLICT');
        expect(res.body.error.message).toContain('活跃占用');
        expect(res.body.error.message).toMatch(/中断|结束|取消/);
      }
      const amr01Area = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${amr01Id}`, { labAreaId: ctx.areaB.id });
      expect(amr01Area.status).toBe(409);
      const amr01Type = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${amr01Id}`, { type: 'CAMERA' });
      expect(amr01Type.status).toBe(409);

      // 种子 AMR-02（INTERRUPTED 占用 + 失联）同样禁止改状态
      const amr02Id = devicesByCode['AMR-02']!.id;
      const amr02 = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${amr02Id}`, { status: 'AVAILABLE' });
      expect(amr02.status).toBe(409);

      // 种子 CAM-02（CANCELLING 占用）禁止释放
      const cam02 = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${devicesByCode['CAM-02']!.id}`, { status: 'AVAILABLE' });
      expect(cam02.status).toBe(409);

      // 无活跃占用的空闲设备（本用例自建设备）可改维护责任人等非状态字段
      const freeEdit = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${deviceId}`, {
        maintenanceOwner: `${PREFIX}管理员`,
      });
      expect(freeEdit.status).toBe(200);
      expect(freeEdit.body.data.maintenanceOwner).toBe(`${PREFIX}管理员`);
      expect(freeEdit.body.data.status).toBe('AVAILABLE');
    });
  });

  /* ====================================================================== */
  describe('实验生命周期 A：创建校验 → 排期 → 开工（无可用设备不派发）→ 中断 → 告警严格状态机 → 恢复（新派发 attempt+1）→ 异常结束', () => {
    let appId = '';
    let appCode = '';
    let runId = '';
    let interruption1Id = '';
    let alertId = '';
    let firstDispatchKey = '';
    let firstTaskNo = '';
    let alertResolvedSnapshot: { resolvedAt: string; resolvedByName: string | null; resolutionNote: string | null } | null =
      null;

    it('创建校验：算法未批准 / 流程未发布 / 流程不属于模板 / 算法范围不含实验区 / 模板不存在 → 400', async () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ algorithmVersionId: ctx.alg2.id }, '算法未批准'],
        [{ flowVersionId: ctx.fv10.id }, '流程版本未发布'],
        [{ flowVersionId: ctx.fv3.id }, '流程不属于模板'],
        [{ algorithmVersionId: ctx.alg3.id, labAreaId: ctx.areaB.id, sampleId: ctx.smp4.id }, '算法批准范围不含 B 区'],
        [{ templateId: '00000000-0000-4000-8000-000000000000' }, '模板不存在'],
      ];
      for (const [overrides, label] of cases) {
        const res = await createApp(tokens['experimenter']!, overrides);
        expect(res.status, `${label} → 400`).toBe(400);
        expect(res.body.error.code, `${label} code`).toBe('VALIDATION_ERROR');
        expect(Array.isArray(res.body.error.details)).toBe(true);
      }
    });

    it('创建：201 + PENDING + 编号 EXP-YYYYMMDD-NNNN；忽略客户端 status/applicantId；写审计并入队等待排期', async () => {
      const res = await api(tokens['experimenter'], 'POST', '/api/v1/experiment-applications', {
        name: `${PREFIX}生命周期A-${SUFFIX}`,
        templateId: ctx.tpl1.id,
        flowVersionId: ctx.fv12.id,
        algorithmVersionId: ctx.alg1.id,
        sampleId: ctx.smp1.id,
        labAreaId: ctx.areaA.id,
        priority: 'P2',
        note: '生命周期 A 自动化测试',
        status: 'COMPLETED',
        applicantId: userIds['admin'],
      });
      expect(res.status).toBe(201);
      const d = res.body.data;
      state.applicationIds.push(d.id);
      appId = d.id;
      appCode = d.code;
      expect(d.code).toMatch(/^EXP-\d{8}-\d{4}$/);
      expect(d.status).toBe('PENDING');
      expect(d.applicant.name).toBe('赵实验');
      expect(d.cancelType).toBeNull();
      expect(d.allowedActions).toEqual(['REQUEST_CANCEL']);
      expect(d.run).toBeNull();
      expect(d.auditLogs[0].action).toBe('experiment.create');

      const dbApp = await rawPrisma.experimentApplication.findUnique({ where: { id: appId } });
      expect(dbApp?.status).toBe('PENDING');
      expect(dbApp?.applicantId).toBe(userIds['experimenter']);
      expect(dbApp?.waitReasonCode).toBe('PENDING_SCHEDULE');
      const queue = await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId } });
      expect(queue?.status).toBe('WAITING');
      expect(queue?.waitReasonCode).toBe('PENDING_SCHEDULE');
    });

    it('非法动作与状态冲突：动作不存在 400、不存在申请 404、PENDING 直接 START 409、越权 403', async () => {
      const badAction = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, { action: 'FLY' });
      expect(badAction.status).toBe(400);
      expect(badAction.body.error.code).toBe('VALIDATION_ERROR');

      const missing = await api(tokens['operator'], 'POST', '/api/v1/experiment-applications/00000000-0000-4000-8000-000000000000/actions', { action: 'SCHEDULE' });
      expect(missing.status).toBe(404);

      const early = await act(tokens['operator']!, appId, 'START');
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe('CONFLICT');
      expect(early.body.error.message).toContain('待排期');
      expect(early.body.error.details.currentStatus).toBe('PENDING');
      expect(early.body.error.details.allowedActions).toEqual(['SCHEDULE', 'REQUEST_CANCEL', 'REJECT']);

      // 无权限：研发尝试排期（无 schedule）、管理员尝试排期（新矩阵无）、实验人员尝试排期
      for (const user of ['researcher', 'admin', 'experimenter', 'field']) {
        const res = await act(tokens[user]!, appId, 'SCHEDULE');
        expect(res.status, `${user} SCHEDULE → 403`).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    });

    it('排期 → 开工：SCHEDULED→RUNNING；无可用移动机器人 → 派发任务 PENDING + 等待原因（不绑占用/失联设备）', async () => {
      const scheduled = await act(tokens['operator']!, appId, 'SCHEDULE', '资源已确认');
      expect(scheduled.status).toBe(200);
      expect(scheduled.body.data.status).toBe('SCHEDULED');
      expect(scheduled.body.data.allowedActions).toEqual(['START', 'REQUEST_CANCEL']);
      expect((await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId } }))?.status).toBe('SCHEDULED');

      // 再次排期 → 409（并发/重复由状态机拒绝）
      const again = await act(tokens['operator']!, appId, 'SCHEDULE');
      expect(again.status).toBe(409);

      const forbiddenStart = await act(tokens['experimenter']!, appId, 'START');
      expect(forbiddenStart.status).toBe(403);

      const started = await act(tokens['operator']!, appId, 'START');
      expect(started.status).toBe(200);
      const data = started.body.data;
      expect(data.status).toBe('RUNNING');
      expect(data.run.runNo).toMatch(/^RUN-\d{8}-\d{4}$/);
      expect(data.run.status).toBe('RUNNING');
      runId = data.run.id;
      expect(data.steps).toHaveLength(5);
      expect(data.steps[0]).toMatchObject({ order: 1, code: 'FEED', status: 'RUNNING' });
      expect(data.steps.slice(1).every((s: Json) => s.status === 'PENDING')).toBe(true);
      expect(data.dispatchTasks).toHaveLength(1);
      // CR-02：A 区无可用的 MOBILE_ROBOT（AMR-01 占用、AMR-02 失联）→ 不派发，PENDING + 等待原因
      expect(data.dispatchTasks[0]).toMatchObject({ action: 'DISPATCH', status: 'PENDING' });
      expect(data.dispatchTasks[0].deviceName).toBeNull();
      expect(data.dispatchTasks[0].taskNo).toMatch(/^DSP-\d{8}-\d{4}$/);
      expect(data.allowedActions).toEqual(['COMPLETE', 'REQUEST_CANCEL']);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { applicationId: appId } });
      expect(dbRun?.id).toBe(runId);
      expect(dbRun?.status).toBe('RUNNING');
      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId }, orderBy: { createdAt: 'asc' } });
      expect(dbTasks).toHaveLength(1);
      firstTaskNo = dbTasks[0]!.taskNo;
      firstDispatchKey = dbTasks[0]!.dispatchKey!;
      expect(dbTasks[0]?.deviceId).toBeNull();
      expect(dbTasks[0]?.deviceName).toBeNull();
      expect(dbTasks[0]?.status).toBe('PENDING');
      expect(dbTasks[0]?.waitReasonCode).toBe('NO_AVAILABLE_DEVICE');
      expect(dbTasks[0]?.waitReasonDetail).toContain('送料');
      expect(dbTasks[0]?.attemptNo).toBe(1);
      expect(firstDispatchKey).toMatch(/-a1$/);
      // 等待原因同时落在申请与派发任务上
      const dbAppAfterStart = await rawPrisma.experimentApplication.findUnique({ where: { id: appId } });
      expect(dbAppAfterStart?.waitReasonCode).toBe('NO_AVAILABLE_DEVICE');
      expect(dbAppAfterStart?.waitReasonDetail).toContain('送料');

      // 未绑定任何占用/失联设备：AMR-01 仍属种子 RUNNING 申请，AMR-02 仍属种子 INTERRUPTED 申请
      const amr01 = await rawPrisma.device.findUnique({ where: { id: devicesByCode['AMR-01']!.id } });
      expect(amr01?.status).toBe('OCCUPIED');
      expect(amr01?.currentApplicationId).not.toBe(appId);
      const amr02 = await rawPrisma.device.findUnique({ where: { id: devicesByCode['AMR-02']!.id } });
      expect(amr02?.currentApplicationId).not.toBe(appId);

      // 预约：A 区无空闲工位/共享区，且无设备 → 不产生预约（只有实际占用才建预约）
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: appId } })).toBe(0);
    });

    it('执行失败不得直连：RUNNING 下 field FAIL → 409；operator FAIL → 403；状态保持 RUNNING', async () => {
      const fieldFail = await act(tokens['field']!, appId, 'FAIL');
      expect(fieldFail.status).toBe(409);
      expect(fieldFail.body.error.code).toBe('CONFLICT');
      expect(fieldFail.body.error.message).toContain('进行中');
      expect(fieldFail.body.error.details.allowedActions).toEqual(['INTERRUPT']);

      const opFail = await act(tokens['operator']!, appId, 'FAIL');
      expect(opFail.status).toBe(403);

      const after = await api(tokens['operator'], 'GET', `/api/v1/experiment-applications/${appId}`);
      expect(after.body.data.status).toBe('RUNNING');
    });

    it('INTERRUPT：INTERRUPTED + 步骤 WAITING_CONFIRM + 中断 PENDING_VERIFY + 告警 OPEN（occurrenceCount/lastOccurredAt、无绑定设备）', async () => {
      const res = await act(tokens['field']!, appId, 'INTERRUPT', '抓取过程中设备反馈超时，等待现场核实');
      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.status).toBe('INTERRUPTED');
      expect(data.run.status).toBe('INTERRUPTED');
      expect(data.steps[0].status).toBe('WAITING_CONFIRM');
      expect(data.interruptions).toHaveLength(1);
      const interruption = data.interruptions[0];
      expect(interruption.status).toBe('PENDING_VERIFY');
      expect(interruption.code).toMatch(/^INT-\d{8}-\d{4}$/);
      expect(interruption.handlerName).toBe('李现场');
      expect(interruption.reason).toContain('反馈超时');
      interruption1Id = interruption.id;
      expect(data.allowedActions).toEqual(['RESUME', 'FAIL']);

      const dbInt = await rawPrisma.interruptionRecord.findUnique({ where: { id: interruption1Id } });
      expect(dbInt?.type).toBe('LINK_LOST');
      expect(dbInt?.handlerName).toBe('李现场');
      expect(dbInt?.resourceHoldFlag).toBe(true);

      const dbAlert = await rawPrisma.alertRecord.findFirst({
        where: { applicationId: appId, interruptionId: interruption1Id },
      });
      expect(dbAlert).toBeTruthy();
      alertId = dbAlert!.id;
      expect(dbAlert?.title).toBe(`实验 ${appCode} 中断待核对`);
      expect(dbAlert?.source).toBe('EXPERIMENT');
      expect(dbAlert?.status).toBe('OPEN');
      expect(dbAlert?.level).toBe('CRITICAL');
      expect(dbAlert?.occurrenceCount).toBe(1);
      expect(dbAlert?.lastOccurredAt).toBeTruthy();
      expect(dbAlert?.dedupeKey).toBe(`EXPERIMENT:${appCode}:INTERRUPTED`);
      expect(dbAlert?.message).toContain('步骤 1「送料」');

      const audit = await auditActions(appId);
      expect(audit).toEqual(expect.arrayContaining(['experiment.create', 'experiment.schedule', 'experiment.start', 'experiment.interrupt']));
    });

    it('告警手动状态机（CR-10）：OPEN→IN_PROGRESS→RESOLVED；跳级/回退 409；关联中断未处理（ALT-03）时 RESOLVED→CLOSED → 409', async () => {
      // 跳级：OPEN→RESOLVED / OPEN→CLOSED → 409
      for (const target of ['RESOLVED', 'CLOSED']) {
        const skip = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: target });
        expect(skip.status, `OPEN→${target}`).toBe(409);
        expect(skip.body.error.code).toBe('CONFLICT');
        expect(skip.body.error.details.from).toBe('OPEN');
        expect(skip.body.error.details.allowedNextStatuses).toEqual(['IN_PROGRESS']);
      }

      const inProgress = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'IN_PROGRESS',
        note: '现场已接单，开始核实',
      });
      expect(inProgress.status).toBe(200);
      expect(inProgress.body.data.status).toBe('IN_PROGRESS');
      expect(inProgress.body.data.resolvedAt).toBeNull();
      expect(inProgress.body.data.resolutionNote).toBeNull();

      // 同态幂等：200，不改时间戳、不写审计
      const same = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'IN_PROGRESS' });
      expect(same.status).toBe(200);
      expect(same.body.data.status).toBe('IN_PROGRESS');

      // IN_PROGRESS→CLOSED 跳级 → 409
      expect((await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'CLOSED' })).status).toBe(409);

      // IN_PROGRESS→RESOLVED：写解决信息
      const resolved = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'RESOLVED',
        note: '核对中断原因并已恢复，问题解决',
      });
      expect(resolved.status).toBe(200);
      const r = resolved.body.data;
      expect(r.status).toBe('RESOLVED');
      expect(r.resolutionNote).toBe('核对中断原因并已恢复，问题解决');
      expect(r.resolvedByName).toBe('王运营');
      expect(r.resolvedAt).toBeTruthy();
      expect(r.closedAt).toBeNull();
      alertResolvedSnapshot = {
        resolvedAt: r.resolvedAt,
        resolvedByName: r.resolvedByName,
        resolutionNote: r.resolutionNote,
      };

      // RESOLVED→IN_PROGRESS 回退 → 409（schema 允许 IN_PROGRESS，但状态机拒绝回退）
      const backward = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'IN_PROGRESS' });
      expect(backward.status).toBe(409);
      expect(backward.body.error.code).toBe('CONFLICT');
      expect(backward.body.error.details.from).toBe('RESOLVED');
      expect(backward.body.error.details.allowedNextStatuses).toEqual(['CLOSED']);

      // ALT-03（D5）：关联中断仍 PENDING_VERIFY（未核实处理）→ RESOLVED→CLOSED → 409，且不落库/不写审计
      const closeBlocked = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'CLOSED',
        note: '尝试关闭（中断未核实）',
      });
      expect(closeBlocked.status).toBe(409);
      expect(closeBlocked.body.error.code).toBe('CONFLICT');
      expect(closeBlocked.body.error.message).toContain('关联中断');
      expect(closeBlocked.body.error.message).toContain('尚未核实处理');
      expect(closeBlocked.body.error.message).toContain('待核实');
      expect(closeBlocked.body.error.details.interruptionCode).toMatch(/^INT-/);
      expect(closeBlocked.body.error.details.interruptionStatus).toBe('PENDING_VERIFY');
      expect(closeBlocked.body.error.details.requiredInterruptionStatuses).toEqual(['RESOLVED', 'CLOSED']);
      const dbAfterBlocked = await rawPrisma.alertRecord.findUnique({ where: { id: alertId } });
      expect(dbAfterBlocked?.status).toBe('RESOLVED');
      expect(dbAfterBlocked?.closedAt).toBeNull();
      expect(dbAfterBlocked?.closedByName).toBeNull();
      expect(dbAfterBlocked?.closeNote).toBeNull();
      // 失败的关闭尝试不写审计：当前仅 2 条（IN_PROGRESS / RESOLVED）
      const blockedAudits = await rawPrisma.auditLog.findMany({
        where: { entityType: 'AlertRecord', entityId: alertId, action: 'alert.update' },
        orderBy: { createdAt: 'asc' },
      });
      expect(blockedAudits).toHaveLength(2);
      expect(blockedAudits.map((a) => (a.details as Json).to)).toEqual(['IN_PROGRESS', 'RESOLVED']);

      // 不存在 / 非法目标 400
      expect((await api(tokens['operator'], 'PATCH', '/api/v1/alerts/00000000-0000-4000-8000-000000000000', { status: 'IN_PROGRESS' })).status).toBe(404);
      expect((await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'BOGUS' })).status).toBe(400);
    });

    it('RESUME：中断 RESOLVED、旧派发 STOPPED、新派发 attemptNo+1 且 previousDispatchKey 指向旧键；单一步骤单一活跃派发', async () => {
      const resumed = await act(tokens['field']!, appId, 'RESUME', '现场核实控制模式正常，可继续');
      expect(resumed.status).toBe(200);
      const data = resumed.body.data;
      expect(data.status).toBe('RUNNING');
      expect(data.run.status).toBe('RUNNING');
      expect(data.interruptions.find((i: Json) => i.id === interruption1Id).status).toBe('RESOLVED');
      const dbIntAfter = await rawPrisma.interruptionRecord.findUnique({ where: { id: interruption1Id } });
      expect(dbIntAfter?.resumeDecision).toBe('CONTINUE');
      expect(dbIntAfter?.resolvedAt).toBeTruthy();
      expect(dbIntAfter?.verifiedAt).toBeTruthy();

      // 旧派发（首次 PENDING）被停止；新派发 attempt=2、previousDispatchKey=旧键、仍 PENDING（无可用设备）
      const dbTasks = await rawPrisma.dispatchTask.findMany({
        where: { runId, stepRecordId: data.steps[0].id, action: 'DISPATCH' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(dbTasks).toHaveLength(2);
      const [oldTask, newTask] = dbTasks;
      expect(oldTask?.taskNo).toBe(firstTaskNo);
      expect(oldTask?.status).toBe('STOPPED');
      expect(oldTask?.stopConfirm).toBe('CONFIRMED');
      expect(oldTask?.stopAckAt).toBeTruthy();
      expect(newTask?.attemptNo).toBe(2);
      expect(newTask?.status).toBe('PENDING');
      expect(newTask?.dispatchKey).toMatch(/-a2$/);
      expect(newTask?.previousDispatchKey).toBe(firstDispatchKey);
      expect(newTask?.deviceId).toBeNull();
      expect(newTask?.waitReasonCode).toBe('NO_AVAILABLE_DEVICE');
      // 同一步骤仅有一个活跃（非 STOPPED/COMPLETED）派发任务
      const active = await rawPrisma.dispatchTask.count({
        where: { runId, stepRecordId: data.steps[0].id, action: 'DISPATCH', status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
      });
      expect(active).toBe(1);

      // 审计包含旧派发停止与新派发信息
      const resumeAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: appId, action: 'experiment.resume' },
        orderBy: { createdAt: 'desc' },
      });
      expect(resumeAudit).toBeTruthy();
      const details = resumeAudit!.details as Json;
      expect(details.previousDispatchKey).toBe(firstDispatchKey);
      expect(details.attemptNo).toBe(2);
      expect(details.stoppedDispatchTasks).toEqual([firstTaskNo]);
      expect(resumeAudit!.summary).toContain('previousDispatchKey=' + firstDispatchKey);
      expect(resumeAudit!.summary).toContain('等待原因 NO_AVAILABLE_DEVICE');

      // RESUME 解决中断后，告警已为 RESOLVED（人工解决信息保留，不被系统自动覆盖）→ 满足 ALT-03，可关闭
      const alertAfterResume = await rawPrisma.alertRecord.findUnique({ where: { id: alertId } });
      expect(alertAfterResume?.status).toBe('RESOLVED');
      expect(alertAfterResume?.resolutionNote).toBe('核对中断原因并已恢复，问题解决');
      expect(alertAfterResume?.resolvedByName).toBe('王运营');
      expect(alertAfterResume?.closedAt).toBeNull();
      expect(alertResolvedSnapshot).not.toBeNull();

      const closed = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'CLOSED',
        note: '复核确认关闭',
      });
      expect(closed.status).toBe(200);
      const c = closed.body.data;
      expect(c.status).toBe('CLOSED');
      // 关闭不覆盖解决信息
      expect(c.resolvedAt).toBe(alertResolvedSnapshot!.resolvedAt);
      expect(c.resolvedByName).toBe(alertResolvedSnapshot!.resolvedByName);
      expect(c.resolutionNote).toBe(alertResolvedSnapshot!.resolutionNote);
      expect(c.closedAt).toBeTruthy();
      expect(c.closedByName).toBe('王运营');
      expect(c.closeNote).toBe('复核确认关闭');

      // 关闭后回退/重开 → 409；CLOSED 同态幂等 200 且不覆盖关闭信息
      expect((await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'IN_PROGRESS' })).status).toBe(409);
      expect((await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'RESOLVED' })).status).toBe(409);
      const closedAgain = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'CLOSED',
        note: '幂等重复关闭（不应覆盖）',
      });
      expect(closedAgain.status).toBe(200);
      expect(closedAgain.body.data.closedAt).toBe(c.closedAt);
      expect(closedAgain.body.data.closeNote).toBe('复核确认关闭');

      const dbAlert = await rawPrisma.alertRecord.findUnique({ where: { id: alertId } });
      expect(dbAlert?.status).toBe('CLOSED');
      expect(dbAlert?.resolutionNote).toBe(alertResolvedSnapshot!.resolutionNote);
      expect(dbAlert?.resolvedByName).toBe('王运营');
      expect(dbAlert?.closedByName).toBe('王运营');
      expect(dbAlert?.closeNote).toBe('复核确认关闭');

      // 审计：3 次状态变更（in_progress / resolved / closed），含 note；幂等/失败尝试不写审计
      const alertAudits = await rawPrisma.auditLog.findMany({
        where: { entityType: 'AlertRecord', entityId: alertId, action: 'alert.update' },
        orderBy: { createdAt: 'asc' },
      });
      expect(alertAudits).toHaveLength(3);
      expect(alertAudits.map((a) => (a.details as Json).to)).toEqual(['IN_PROGRESS', 'RESOLVED', 'CLOSED']);
      expect((alertAudits[0]!.details as Json).note).toBe('现场已接单，开始核实');
      expect((alertAudits[1]!.details as Json).note).toBe('核对中断原因并已恢复，问题解决');
      expect((alertAudits[2]!.details as Json).note).toBe('复核确认关闭');
      expect(alertAudits[2]!.summary).toContain('复核确认关闭');
    });

    it('再次 INTERRUPT 后 FAIL：FAILED + 步骤 FAILED/取消 + 中断 RESOLVED + 告警自动 RESOLVED（系统原因）+ 审计链', async () => {
      const interrupt2 = await act(tokens['field']!, appId, 'INTERRUPT', '现场核实样件滑落，无法继续');
      expect(interrupt2.status).toBe(200);
      expect(interrupt2.body.data.status).toBe('INTERRUPTED');
      const dbAlert2 = await rawPrisma.alertRecord.findFirst({
        where: { applicationId: appId, status: 'OPEN', dedupeKey: `EXPERIMENT:${appCode}:INTERRUPTED` },
        orderBy: { createdAt: 'desc' },
      });
      expect(dbAlert2).toBeTruthy();
      expect(dbAlert2!.id).not.toBe(alertId); // 旧告警已 CLOSED → 新事件新建告警
      expect(dbAlert2!.occurrenceCount).toBe(1);

      const failed = await act(tokens['field']!, appId, 'FAIL', '样件滑落不可继续，异常结束');
      expect(failed.status).toBe(200);
      const data = failed.body.data;
      expect(data.status).toBe('FAILED');
      expect(data.run.status).toBe('FAILED');
      expect(data.run.endedAt).toBeTruthy();
      expect(data.steps[0].status).toBe('FAILED');
      expect(data.steps.slice(1).every((s: Json) => s.status === 'CANCELLED')).toBe(true);
      expect(data.interruptions.every((i: Json) => i.status === 'RESOLVED')).toBe(true);
      expect(data.allowedActions).toEqual([]);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { id: runId } });
      expect(dbRun?.archiveStatus).toBe('INCOMPLETE');
      expect(dbRun?.resultSummary).toMatchObject({ conclusion: 'FAILED' });
      const dbInts = await rawPrisma.interruptionRecord.findMany({ where: { runId } });
      expect(dbInts.every((i) => i.status === 'RESOLVED')).toBe(true);
      expect(dbInts.some((i) => i.resumeDecision === 'END')).toBe(true);
      const dbAlerts = await rawPrisma.alertRecord.findMany({ where: { applicationId: appId } });
      expect(dbAlerts.length).toBe(2);
      const autoResolved = dbAlerts.find((a) => a.id === dbAlert2!.id)!;
      expect(autoResolved.status).toBe('RESOLVED');
      expect(autoResolved.resolvedById).toBeNull();
      expect(autoResolved.resolvedByName).toBe('系统自动');
      expect(autoResolved.resolutionNote).toContain('系统自动解决');
      expect(autoResolved.resolutionNote).toContain('异常结束');
      // 已 CLOSED 的旧告警不被覆盖
      expect(dbAlerts.find((a) => a.id === alertId)!.status).toBe('CLOSED');

      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId } });
      expect(dbTasks.every((t) => t.status === 'STOPPED')).toBe(true);
      const audit = await auditActions(appId);
      expect(audit).toEqual(expect.arrayContaining(['experiment.interrupt', 'experiment.fail']));
      expect(audit.filter((a) => a === 'experiment.fail')).toHaveLength(1);
      const failAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: appId, action: 'experiment.fail' },
        orderBy: { createdAt: 'desc' },
      });
      expect((failAudit?.details as Json).resolvedAlerts).toContain(dbAlert2!.code);
      // CR-04：FAIL 终态收口队列（不得残留 SCHEDULED/WAITING）
      const queuesAfterFail = await rawPrisma.queueEntry.findMany({ where: { applicationId: appId } });
      expect(queuesAfterFail).toHaveLength(1);
      expect(queuesAfterFail[0]!.status).toBe('CANCELLED');
      expect(
        await rawPrisma.queueEntry.count({ where: { applicationId: appId, status: { in: ['SCHEDULED', 'WAITING'] } } }),
      ).toBe(0);
      // B-06：START 已将活动队列项收敛为 CANCELLED，终态动作不再重复关闭。
      expect((failAudit?.details as Json).closedQueueEntries).toBe(0);
      expect(failAudit?.summary).toContain('队列项收口 0 条');

      const again = await act(tokens['field']!, appId, 'FAIL');
      expect(again.status).toBe(409);
    });
  });

  /* ====================================================================== */
  describe('实验生命周期 B：取消流（REQUEST_CANCEL → CANCELLING → CONFIRM_CANCEL → CANCELLED）', () => {
    let appId = '';
    let appCode = '';
    let runId = '';
    let alertId = '';

    it('运行中申请取消 → CANCELLING；创建 OPEN 中断、取消告警与 STOP 任务；步骤置待确认；保留占用', async () => {
      // A 区申请（FIELD 仅辖 A 区，后续由现场确认取消）
      const created = await createApp(tokens['researcher']!, {
        name: `${PREFIX}取消流程-${SUFFIX}`,
        priority: 'P3',
      });
      expect(created.status).toBe(201);
      appId = created.body.data.id;
      appCode = created.body.data.code;
      expect(created.body.data.applicant.name).toBe('陈研发');

      expect((await act(tokens['operator']!, appId, 'SCHEDULE')).status).toBe(200);
      const started = await act(tokens['operator']!, appId, 'START');
      expect(started.status).toBe(200);
      expect(started.body.data.status).toBe('RUNNING');
      runId = started.body.data.run.id;

      // 现场不能申请取消（新矩阵无 experiment:cancel）
      expect((await act(tokens['field']!, appId, 'REQUEST_CANCEL')).status).toBe(403);
      // 研发非申请人/运营不可取消他人申请（此处为本人，允许）
      const requested = await act(tokens['operator']!, appId, 'REQUEST_CANCEL', '计划调整，取消实验');
      expect(requested.status).toBe(200);
      const data = requested.body.data;
      expect(data.status).toBe('CANCELLING');
      expect(data.cancelType).toBe('REQUESTED');
      expect(data.run.status).toBe('CANCELLING');
      expect(data.run.endedAt).toBeNull();
      expect(data.interruptions).toHaveLength(1);
      expect(data.interruptions[0].status).toBe('OPEN');
      expect(data.dispatchTasks.some((t: Json) => t.action === 'STOP')).toBe(true);
      // 当前步骤置待确认（未确认前不终止）
      expect(data.steps[0].status).toBe('WAITING_CONFIRM');
      expect(data.steps[0].result).toContain('取消待确认');
      // 新矩阵：operator 无 confirm_cancel → 允许动作为空；field 可确认
      expect(data.allowedActions).toEqual([]);

      const dbInt = await rawPrisma.interruptionRecord.findUnique({ where: { id: data.interruptions[0].id } });
      expect(dbInt?.type).toBe('CANCEL_PENDING');
      expect(dbInt?.status).toBe('OPEN');
      const cancelAlert = await rawPrisma.alertRecord.findFirst({
        where: { applicationId: appId, status: 'OPEN', title: { contains: '取消处理中' } },
      });
      expect(cancelAlert).toBeTruthy();
      alertId = cancelAlert!.id;
      expect(cancelAlert?.level).toBe('WARNING');
      expect(cancelAlert?.source).toBe('EXPERIMENT');
      expect(cancelAlert?.dedupeKey).toBe(`EXPERIMENT:${appCode}:CANCEL_PENDING`);
      expect(cancelAlert?.occurrenceCount).toBe(1);

      // 队列取消；资源保留待确认（无设备 → 仅 STOP 任务；预约保留）
      expect((await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId } }))?.status).toBe('CANCELLED');
      const stopTask = await rawPrisma.dispatchTask.findFirst({ where: { runId, action: 'STOP' } });
      expect(stopTask).toBeTruthy();
      expect(stopTask?.stopConfirm).toBe('UNCONFIRMED');
      expect(stopTask?.verificationRequired).toBe(true);
      // 无可用设备 → STOP 任务 PENDING（未派发到具体设备）
      expect(stopTask?.deviceId).toBeNull();
      expect(stopTask?.status).toBe('PENDING');

      // 原始 DISPATCH 任务收到停止请求但未置 STOPPED（等待现场确认）
      const dispatchTasks = await rawPrisma.dispatchTask.findMany({ where: { runId, action: 'DISPATCH' } });
      expect(dispatchTasks.every((t) => t.stopRequestedAt !== null && t.stopReason === 'CANCEL')).toBe(true);
      expect(dispatchTasks.every((t) => t.status !== 'STOPPED')).toBe(true);

      const audit = await auditActions(appId);
      expect(audit).toContain('experiment.request_cancel');
    });

    it('运营无确认取消权限（403）；现场确认取消 → CANCELLED：步骤终止、中断 CLOSED、派发 STOPPED、告警自动 RESOLVED、审计', async () => {
      const opConfirm = await act(tokens['operator']!, appId, 'CONFIRM_CANCEL');
      expect(opConfirm.status).toBe(403);
      expect(opConfirm.body.error.code).toBe('FORBIDDEN');
      const adminConfirm = await act(tokens['admin']!, appId, 'CONFIRM_CANCEL');
      expect(adminConfirm.status).toBe(403);

      const confirmed = await act(tokens['field']!, appId, 'CONFIRM_CANCEL', '现场已停止，确认取消');
      expect(confirmed.status).toBe(200);
      const data = confirmed.body.data;
      expect(data.status).toBe('CANCELLED');
      expect(data.cancelType).toBe('REQUESTED');
      expect(data.run.status).toBe('CANCELLED');
      expect(data.run.endedAt).toBeTruthy();
      expect(data.interruptions.every((i: Json) => i.status === 'CLOSED')).toBe(true);
      expect(data.steps.every((s: Json) => ['CANCELLED', 'COMPLETED'].includes(s.status))).toBe(true);
      expect(data.steps[0].status).toBe('CANCELLED');
      expect(data.dispatchTasks.every((t: Json) => ['STOPPED', 'COMPLETED'].includes(t.status))).toBe(true);
      expect(data.allowedActions).toEqual([]);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { id: runId } });
      expect(dbRun?.status).toBe('CANCELLED');
      expect(dbRun?.endedAt).toBeTruthy();
      expect(dbRun?.resultSummary).toMatchObject({ conclusion: 'CANCELLED' });

      const dbAlerts = await rawPrisma.alertRecord.findMany({ where: { applicationId: appId } });
      expect(dbAlerts.length).toBeGreaterThanOrEqual(1);
      const autoResolved = dbAlerts.find((a) => a.id === alertId)!;
      expect(autoResolved.status).toBe('RESOLVED');
      expect(autoResolved.resolvedByName).toBe('系统自动');
      expect(autoResolved.resolutionNote).toContain('系统自动解决');
      expect(autoResolved.resolutionNote).toContain('确认取消');

      const dbInts = await rawPrisma.interruptionRecord.findMany({ where: { runId } });
      expect(dbInts.every((i) => i.status === 'CLOSED')).toBe(true);
      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId } });
      expect(dbTasks.every((t) => ['STOPPED', 'COMPLETED'].includes(t.status))).toBe(true);
      expect(dbTasks.filter((t) => t.status === 'STOPPED').every((t) => t.stopConfirm === 'CONFIRMED')).toBe(true);

      const actions = await auditActions(appId);
      expect(actions).toEqual(expect.arrayContaining(['experiment.request_cancel', 'experiment.confirm_cancel']));

      const again = await act(tokens['field']!, appId, 'CONFIRM_CANCEL');
      expect(again.status).toBe(409);
    });

    it('PENDING 无运行直接申请取消也可确认取消（快速取消，无运行实例）；队列 CANCELLED', async () => {
      const created = await createApp(tokens['experimenter']!, {
        name: `${PREFIX}快速取消-${SUFFIX}`,
      });
      expect(created.status).toBe(201);
      const appId2 = created.body.data.id;
      const requested = await act(tokens['operator']!, appId2, 'REQUEST_CANCEL', '未排期，直接取消');
      expect(requested.status).toBe(200);
      expect(requested.body.data.status).toBe('CANCELLING');
      expect(requested.body.data.run).toBeNull();
      expect(requested.body.data.cancelType).toBe('REQUESTED');
      const confirmed = await act(tokens['field']!, appId2, 'CONFIRM_CANCEL');
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.data.status).toBe('CANCELLED');
      expect(confirmed.body.data.cancelType).toBe('REQUESTED');
      const queue = await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId2 } });
      expect(queue?.status).toBe('CANCELLED');
      expect((await act(tokens['field']!, appId2, 'CONFIRM_CANCEL')).status).toBe(409);
    });
  });

  /* ====================================================================== */
  describe('实验生命周期 C：驳回（REJECT）与完成（COMPLETE，真实报告 + 强制完成审计）', () => {
    it('PENDING 驳回 → CANCELLED + cancelType=REJECTED；审计 experiment.reject', async () => {
      const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}驳回-${SUFFIX}` });
      expect(created.status).toBe(201);
      const appId = created.body.data.id;
      const appCode = created.body.data.code;

      const rejected = await act(tokens['operator']!, appId, 'REJECT', '样件未齐备，建议改期后重新提交');
      expect(rejected.status).toBe(200);
      const data = rejected.body.data;
      expect(data.status).toBe('CANCELLED');
      expect(data.cancelType).toBe('REJECTED');
      expect(data.run).toBeNull();
      expect(data.allowedActions).toEqual([]);
      expect(data.auditLogs[0].action).toBe('experiment.reject');
      expect(data.auditLogs[0].summary).toContain('REJECTED');
      expect(data.auditLogs[0].actorName).toBe('王运营');

      const dbApp = await rawPrisma.experimentApplication.findUnique({ where: { id: appId } });
      expect(dbApp?.status).toBe('CANCELLED');
      expect(dbApp?.cancelType).toBe('REJECTED');
      expect(dbApp?.cancelReason).toContain('样件未齐备');
      expect((await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId } }))?.status).toBe('CANCELLED');

      const searchAudit = await api(
        tokens['operator'],
        'GET',
        `/api/v1/audit-logs?entityType=ExperimentApplication&search=${encodeURIComponent(appCode)}`,
      );
      expect(searchAudit.body.data.some((a: Json) => a.action === 'experiment.reject')).toBe(true);
    });

    it('COMPLETE：步骤全部完成；未完成步骤强制完成写入审计 forcedCompletedSteps 与报告；真实报告文件/checksum/size；归档 100%', async () => {
      const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}完成-${SUFFIX}` });
      expect(created.status).toBe(201);
      const appId = created.body.data.id;
      const appCode = created.body.data.code;
      expect((await act(tokens['operator']!, appId, 'SCHEDULE')).status).toBe(200);
      const started = await act(tokens['operator']!, appId, 'START');
      expect(started.status).toBe(200);
      const runId = started.body.data.run.id;
      const runNo = started.body.data.run.runNo;

      const completed = await act(tokens['operator']!, appId, 'COMPLETE', '步骤核对无误，确认完成');
      expect(completed.status).toBe(200);
      const data = completed.body.data;
      expect(data.status).toBe('COMPLETED');
      expect(data.run.status).toBe('COMPLETED');
      expect(data.run.endedAt).toBeTruthy();
      expect(data.steps.every((s: Json) => s.status === 'COMPLETED' && s.endedAt)).toBe(true);
      expect(data.allowedActions).toEqual([]);
      expect(data.auditLogs.some((a: Json) => a.action === 'experiment.complete' && a.actorName === '王运营')).toBe(true);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { id: runId } });
      expect(dbRun?.status).toBe('COMPLETED');
      expect(dbRun?.archiveStatus).toBe('COMPLETE');
      expect(dbRun?.dataCompleteness).toBe(100);
      expect(dbRun?.endedAt).toBeTruthy();
      // 强制完成：从 RUNNING/PENDING 直接完成 → 5 步全部记为强制完成，不静默
      const resultSummary = dbRun?.resultSummary as Json;
      expect(resultSummary.forcedCompletedSteps).toHaveLength(5);
      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId } });
      expect(dbTasks.every((t) => t.status === 'COMPLETED')).toBe(true);

      // 真实报告资产与本地文件（CR-11）
      const reportAsset = await rawPrisma.experimentAsset.findFirst({
        where: { runId, assetType: 'RESULT' },
        include: { links: true },
      });
      expect(reportAsset).toBeTruthy();
      expect(reportAsset?.name).toContain('实验报告');
      expect(reportAsset?.status).toBe('AVAILABLE');
      expect(reportAsset?.requiredForArchive).toBe(true);
      expect(reportAsset?.fileName).toBe(`report-${runNo}.md`);
      expect(reportAsset?.storageUri).toMatch(/^file:\/\//);
      expect(reportAsset?.sizeBytes).toBeGreaterThan(0);
      expect(reportAsset?.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(reportAsset?.links.some((link) => link.targetType === 'EXPERIMENT_RUN' && link.linkRole === 'REPORT')).toBe(true);
      expect(data.assets.some((a: Json) => a.assetType === 'RESULT' && a.fileName === `report-${runNo}.md`)).toBe(true);

      // CR-25：按 STORAGE_DIR + reports/<fileName> 定位（不依赖绝对 storageUri）
      const filePath = reportPathOf(reportAsset!.fileName!);
      expect(filePath).toBe(path.join(env.STORAGE_DIR, 'reports', `report-${runNo}.md`));
      const content = await readFile(filePath, 'utf8');
      expect(reportAsset!.sizeBytes).toBe(Buffer.byteLength(content, 'utf8'));
      expect(createHash('sha256').update(content, 'utf8').digest('hex')).toBe(reportAsset!.checksum);
      expect(content).toContain(appCode);
      expect(content).toContain(runNo);
      expect(content).toContain('结论：通过（PASS）');
      expect(content).toContain('强制完成说明');
      expect(content).toContain('原状态 RUNNING');
      expect(content).toContain('原状态 PENDING');

      // 审计：强制完成清单写入 details.forcedCompletedSteps 与摘要
      const completeAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: appId, action: 'experiment.complete' },
        orderBy: { createdAt: 'desc' },
      });
      expect(completeAudit).toBeTruthy();
      const details = completeAudit!.details as Json;
      expect(details.forcedCompletedSteps).toHaveLength(5);
      expect(details.forcedCompletedSteps[0]).toContain('FEED');
      expect(details.reportFileName).toBe(`report-${runNo}.md`);
      expect(details.reportChecksum).toBe(reportAsset!.checksum);
      expect(details.reportSizeBytes).toBe(reportAsset!.sizeBytes);
      expect(completeAudit!.summary).toContain('强制完成 5 步');
      expect(completeAudit!.summary).toContain('资料完整率 100%');

      // CR-04：COMPLETE 终态收口队列（不得残留 SCHEDULED/WAITING）
      const queuesAfterComplete = await rawPrisma.queueEntry.findMany({ where: { applicationId: appId } });
      expect(queuesAfterComplete).toHaveLength(1);
      expect(queuesAfterComplete[0]!.status).toBe('CANCELLED');
      expect(
        await rawPrisma.queueEntry.count({ where: { applicationId: appId, status: { in: ['SCHEDULED', 'WAITING'] } } }),
      ).toBe(0);
      // B-06：START 已将活动队列项收敛为 CANCELLED，完成动作不再重复关闭。
      expect(details.closedQueueEntries).toBe(0);
      expect(completeAudit!.summary).toContain('队列项收口 0 条');

      // 完成后再操作 → 409
      expect((await act(tokens['operator']!, appId, 'COMPLETE')).status).toBe(409);
    });
  });

  /* ====================================================================== */
  describe('算法版本：提交 / 审批（提交人≠批准人）/ 驳回（新矩阵：R2 提交、R3 审批）', () => {
    let approvedAlgId = '';
    const algName = `${PREFIX}抓取策略-${SUFFIX}`;

    it('管理员/实验人员不可提交（403）；研发提交 → PENDING_REVIEW，提交人=当前用户，审计 algorithm.submit；重复 (name,version) 409', async () => {
      const body = {
        name: algName,
        version: '1.0.0',
        framework: 'PyTorch 2.4',
        description: '自动化测试算法版本',
        evaluationBasis: '离线评测集 200 例，mAP 0.91',
        approvalScope: '全部实验区',
      };
      expect((await api(tokens['admin'], 'POST', '/api/v1/algorithm-versions', body)).status).toBe(403);
      expect((await api(tokens['experimenter'], 'POST', '/api/v1/algorithm-versions', body)).status).toBe(403);

      const res = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', body);
      expect(res.status).toBe(201);
      const alg = res.body.data;
      state.algorithmIds.push(alg.id);
      approvedAlgId = alg.id;
      const algRow = await rawPrisma.algorithmVersion.findUnique({ where: { id: alg.id } });
      expect(algRow?.code).toMatch(/^ALG-\d{8}-\d{4}$/);
      expect(alg.status).toBe('PENDING_REVIEW');
      expect(alg.submittedBy.id).toBe(userIds['researcher']);
      expect(alg.submittedAt).toBeTruthy();
      expect(alg.approvedBy).toBeNull();
      const audits = await auditActions(alg.id, 'AlgorithmVersion');
      expect(audits).toContain('algorithm.submit');
      const audit = await rawPrisma.auditLog.findFirst({ where: { entityType: 'AlgorithmVersion', entityId: alg.id, action: 'algorithm.submit' } });
      expect(audit?.summary).toContain(algName);
      expect(audit?.summary).toContain('mAP 0.91');

      const dup = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', body);
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('CONFLICT');
    });

    it('研发自审 → 403（无权限）；管理员审批 → 403；运营批准 → APPROVED；非待审核再审 409', async () => {
      const self = await api(tokens['researcher'], 'POST', `/api/v1/algorithm-versions/${approvedAlgId}/review`, {
        decision: 'APPROVE',
        comment: '自审尝试',
      });
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('FORBIDDEN');

      const admin = await api(tokens['admin'], 'POST', `/api/v1/algorithm-versions/${approvedAlgId}/review`, {
        decision: 'APPROVE',
      });
      expect(admin.status).toBe(403);

      const approved = await api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${approvedAlgId}/review`, {
        decision: 'APPROVE',
        comment: '评测依据充分，满足上线要求',
        approvalScope: '全部实验区（A 区、B 区）',
      });
      expect(approved.status).toBe(200);
      const a = approved.body.data;
      expect(a.status).toBe('APPROVED');
      expect(a.approvedBy.id).toBe(userIds['operator']);
      expect(a.approvedAt).toBeTruthy();
      expect(a.approvalScope).toContain('A 区、B 区');
      const dbAlg = await rawPrisma.algorithmVersion.findUnique({ where: { id: approvedAlgId } });
      expect(dbAlg?.reviewComment).toContain('评测依据充分');
      expect(dbAlg?.status).toBe('APPROVED');
      const audits = await auditActions(approvedAlgId, 'AlgorithmVersion');
      expect(audits).toContain('algorithm.approve');

      const again = await api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${approvedAlgId}/review`, {
        decision: 'REJECT',
        comment: '重复审核',
      });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('CONFLICT');
      expect(again.body.error.details.currentStatus).toBe('APPROVED');

      // 不存在的算法 → 404
      expect((await api(tokens['operator'], 'POST', '/api/v1/algorithm-versions/00000000-0000-4000-8000-000000000000/review', { decision: 'APPROVE' })).status).toBe(404);
    });

    it('运营驳回 → RETIRED，审核意见追加到 description 并写审计 algorithm.reject；研发不能自批（403）', async () => {
      const created = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', {
        name: algName,
        version: '1.0.1',
        framework: 'PyTorch 2.4',
        description: '待驳回版本',
      });
      expect(created.status).toBe(201);
      const id = created.body.data.id;
      state.algorithmIds.push(id);

      // 研发即使有 approve 权限之外也无法自审；运营是审批人
      const self = await api(tokens['researcher'], 'POST', `/api/v1/algorithm-versions/${id}/review`, { decision: 'APPROVE' });
      expect(self.status).toBe(403);

      const rejected = await api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${id}/review`, {
        decision: 'REJECT',
        comment: '缺少安全联锁说明，请补充后重新提交',
      });
      expect(rejected.status).toBe(200);
      const data = rejected.body.data;
      expect(data.status).toBe('RETIRED');
      expect(data.description).toContain('【审核驳回】缺少安全联锁说明');
      expect(data.approvedBy).toBeNull();
      const audits = await auditActions(id, 'AlgorithmVersion');
      expect(audits).toContain('algorithm.reject');
      const audit = await rawPrisma.auditLog.findFirst({ where: { entityType: 'AlgorithmVersion', entityId: id, action: 'algorithm.reject' } });
      expect(audit?.summary).toContain('驳回');
      expect((audit?.details as Json).comment).toContain('安全联锁');
    });
  });

  /* ====================================================================== */
  describe('登录限流（路由级 20 次/分钟）', () => {
    it('超过 20 次登录尝试 → 429 RATE_LIMITED（统一错误信封；触发后持续 429）', async () => {
      const statuses: number[] = [];
      let envelope: Json = null;
      for (let i = 0; i < 25; i += 1) {
        const res = await api(null, 'POST', '/api/v1/auth/login', {
          username: 'operator',
          password: `Wrong-${i}@12345`,
        });
        statuses.push(res.status);
        if (res.status === 429 && !envelope) {
          envelope = res.body;
          expect(res.headers['x-request-id']).toBeTruthy();
        }
      }
      const first429 = statuses.indexOf(429);
      expect(first429, `25 次尝试内应触发 429（实际状态：${statuses.join(',')}）`).toBeGreaterThanOrEqual(0);
      // 触发后持续 429（窗口内不再放行）
      expect(statuses.slice(first429).every((s) => s === 429)).toBe(true);
      expect(envelope).toBeTruthy();
      expect(envelope.error.code).toBe('RATE_LIMITED');
      expect(envelope.error.message).toContain('频繁');
    });
  });

  /* ====================================================================== */
  describe('审计、错误信封与协议细节', () => {
    it('审计日志可按 entityType/entityId/search 查询，倒序且只追加（createdAt desc, id desc）', async () => {
      const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}审计查询-${SUFFIX}` });
      expect(created.status).toBe(201);
      const appId = created.body.data.id;

      const filtered = await api(
        tokens['operator'],
        'GET',
        `/api/v1/audit-logs?entityType=ExperimentApplication&entityId=${appId}&pageSize=50`,
      );
      expect(filtered.status).toBe(200);
      expect(filtered.body.meta.total).toBe(1);
      expect(filtered.body.data[0]).toMatchObject({
        actorName: '赵实验',
        actorRole: '实验人员',
        action: 'experiment.create',
        entityType: 'ExperimentApplication',
        entityId: appId,
      });
      const rows = filtered.body.data as Json[];
      for (let i = 1; i < rows.length; i += 1) {
        expect(rows[i - 1].createdAt >= rows[i].createdAt).toBe(true);
      }

      const bySearch = await api(
        tokens['manager'],
        'GET',
        `/api/v1/audit-logs?search=${encodeURIComponent(`审计查询-${SUFFIX}`)}&pageSize=20`,
      );
      expect(bySearch.status).toBe(200);
      expect(bySearch.body.data.some((a: Json) => a.entityId === appId)).toBe(true);
    });

    it('错误信封：未知路由 404、分页越界 400、非法 JSON 400、415 保留、请求 ID 一致', async () => {
      const notFound = await api(tokens['operator'], 'GET', '/api/v1/no-such-route');
      expect(notFound.status).toBe(404);
      expect(notFound.body.error.code).toBe('NOT_FOUND');
      expect(notFound.body.error.requestId).toBeTruthy();
      expect(notFound.headers['x-request-id']).toBe(notFound.body.error.requestId);

      const badPage = await api(tokens['operator'], 'GET', '/api/v1/experiment-applications?page=0&pageSize=10');
      expect(badPage.status).toBe(400);
      expect(badPage.body.error.code).toBe('VALIDATION_ERROR');

      const badSize = await api(tokens['operator'], 'GET', '/api/v1/experiment-applications?page=1&pageSize=1000');
      expect(badSize.status).toBe(400);

      // 非法 JSON：使用非登录接口（避免与登录限流窗口耦合）→ 400 BAD_REQUEST
      const badJson = await app.inject({
        method: 'POST',
        url: '/api/v1/experiment-applications',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens['experimenter']}` },
        payload: '{"name": ',
      });
      expect(badJson.statusCode).toBe(400);
      const badJsonBody = badJson.json();
      expect(badJsonBody.error.code).toBe('BAD_REQUEST');
      expect(badJsonBody.error.requestId).toBeTruthy();

      // 不支持的 Content-Type（application/xml 无解析器；text/plain 由 Fastify 默认解析为字符串）→ 415
      const unsupported = await api(
        tokens['experimenter']!,
        'POST',
        '/api/v1/experiment-applications',
        '<xml>test</xml>',
        { 'content-type': 'application/xml' },
      );
      expect(unsupported.status).toBe(415);
      expect(unsupported.body.error.code).toBe('BAD_REQUEST');
      expect(unsupported.body.error.message).toContain('Content-Type');

      // 非法 ID 形态（idParamSchema 允许非 UUID 字符串）→ 记录不存在 404（统一信封）
      const badId = await api(tokens['operator'], 'GET', '/api/v1/experiment-applications/not-a-uuid');
      expect(badId.status).toBe(404);
      expect(badId.body.error.code).toBe('NOT_FOUND');
      expect(badId.body.error.requestId).toBeTruthy();
    });
  });
});
