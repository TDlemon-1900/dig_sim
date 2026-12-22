/**
 * 集成测试（buildApp + app.inject + 真实 PostgreSQL）：
 * 登录/Cookie/Bearer、401/403、设备、孪生、实验全生命周期（创建→排期→开工→中断→恢复→异常结束 / 完成 / 取消 / 驳回）、
 * 算法提交+审批（提交人≠批准人）、告警处理、审计可查、错误信封。
 *
 * - 依赖已迁移 + 已种子的数据库；DB 不可用或未种子化时整体 skip（单元测试仍会运行）。
 * - 测试只创建/清理名称以「自动化测试-」开头的记录（含审计/告警），不改动种子数据；
 *   afterAll 会尽力清理（即使断言失败）。
 * - 断言避免依赖易变的全局精确计数（允许前端并行联调新增记录），仅对结构/种子关键记录/自建记录做精确断言。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAFETY_BOUNDARY_NOTICE } from '@lab/shared';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';

type App = Awaited<ReturnType<typeof buildApp>>;
type Client = ReturnType<typeof createPrismaClient>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const PREFIX = '自动化测试-';
const SUFFIX = Date.now().toString(36);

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
  const state = {
    applicationIds: [] as string[],
    deviceIds: [] as string[],
    algorithmIds: [] as string[],
  };

  async function api(
    token: string | null,
    method: 'GET' | 'POST' | 'PATCH',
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

  beforeAll(async () => {
    rawPrisma = createPrismaClient();
    app = await buildApp({ logger: false });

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
  });

  afterAll(async () => {
    // 尽力清理（不因清理失败影响测试结论）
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
    await safe('查询测试告警', async () => {
      if (apps.length === 0) return;
      const alerts = await rawPrisma.alertRecord.findMany({
        where: { applicationId: { in: apps } },
        select: { id: true },
      });
      alertIds = alerts.map((alert) => alert.id);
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
      expect(res.body.version).toBe('0.1.0');
      expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
      expect(typeof res.body.uptimeSeconds).toBe('number');
      expect(res.body).not.toHaveProperty('data');
      expect(res.headers['x-request-id']).toBeTruthy();
    });

    it('数据库不可用时 /health 返回 503 + status=degraded、database=down', async () => {
      // 用指向不可达端口的独立 Prisma 客户端构造「DB 挂掉」场景（不影响主应用连接）
      const brokenPrisma = createPrismaClient(
        'postgresql://lab:lab_dev_password@127.0.0.1:59999/lab_twin?schema=public',
      );
      const brokenApp = await buildApp({ logger: false, prisma: brokenPrisma });
      try {
        const res = await brokenApp.inject({ method: 'GET', url: '/health' });
        expect(res.statusCode).toBe(503);
        const body = res.json();
        expect(body.status).toBe('degraded');
        expect(body.database).toBe('down');
        expect(body.version).toBe('0.1.0');
        expect(body).not.toHaveProperty('data');
      } finally {
        await brokenApp.close();
      }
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
      for (const path of expectedPaths) {
        expect(spec.paths[path], `OpenAPI path ${path}`).toBeTruthy();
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
    it('登录写入 httpOnly Cookie：HttpOnly / SameSite=Lax / Path=/ / Max-Age=28800', () => {
      expect(opSetCookie).toMatch(/lab_session=/);
      expect(opSetCookie).toMatch(/HttpOnly/i);
      expect(opSetCookie).toMatch(/SameSite=Lax/i);
      expect(opSetCookie).toMatch(/Path=\//);
      expect(opSetCookie).toMatch(/Max-Age=28800/);
      expect(opSetCookie).not.toMatch(/Secure/i); // COOKIE_SECURE=false（开发环境）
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
      // Web 端仅需 user 字段；token 为附加字段，不破坏 shared LoginResponse 的 user 契约
      expect(me.body.data.user.permissions).toContain('experiment:read');
    });

    it('GET /auth/me：Cookie 与 Bearer 均可，返回用户 + 权限；未登录 401', async () => {
      const viaCookie = await api(null, 'GET', '/api/v1/auth/me', undefined, {
        cookie: `lab_session=${tokens['operator']}`,
      });
      expect(viaCookie.status).toBe(200);
      expect(viaCookie.body.data.user.username).toBe('operator');
      expect(viaCookie.body.data.user.role.code).toBe('OPERATOR');
      expect(viaCookie.body.data.user.permissions).toContain('experiment:schedule');
      expect(viaCookie.body.data.user.permissions).not.toContain('algorithm:create');

      const viaBearer = await api(tokens['field'], 'GET', '/api/v1/auth/me');
      expect(viaBearer.status).toBe(200);
      expect(viaBearer.body.data.user.username).toBe('field');
      expect(viaBearer.body.data.user.permissions).toContain('experiment:field');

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

      const noUser = await api(null, 'POST', '/api/v1/auth/login', {
        username: 'no-such-user',
        password: 'Wrong@12345',
      });
      expect(noUser.status).toBe(401);
      expect(noUser.body.error.message).toBe('用户名或密码错误');

      const badBody = await api(null, 'POST', '/api/v1/auth/login', { username: 'x' });
      expect(badBody.status).toBe(400);
      expect(badBody.body.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(badBody.body.error.details)).toBe(true);
      expect(badBody.body.error.details[0]).toHaveProperty('path');
      expect(badBody.body.error.details[0]).toHaveProperty('message');
    });

    it('POST /auth/logout 清除 Cookie（幂等，未登录也可调用）', async () => {
      const res = await api(null, 'POST', '/api/v1/auth/logout', undefined, {
        cookie: `lab_session=${tokens['operator']}`,
      });
      expect(res.status).toBe(200);
      expect(res.body.data.message).toBe('已退出登录');
      const cookies = res.raw.cookies ?? [];
      const cleared = cookies.find((cookie: Json) => cookie.name === 'lab_session');
      expect(cleared).toBeTruthy();
      expect(cleared?.value).toBe('');
      const raw = res.headers['set-cookie'];
      const rawText = Array.isArray(raw) ? raw.join('\n') : (raw ?? '');
      expect(rawText).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    });

    it('所有受保护接口未登录均返回 401', async () => {
      const protectedPaths = [
        '/api/v1/auth/me',
        '/api/v1/dashboard/summary',
        '/api/v1/lookups',
        '/api/v1/experiment-templates',
        '/api/v1/devices',
        '/api/v1/twin/map',
        '/api/v1/experiment-applications',
        '/api/v1/virtual-batches',
        '/api/v1/algorithm-versions',
        '/api/v1/alerts',
        '/api/v1/users',
        '/api/v1/audit-logs',
      ];
      for (const path of protectedPaths) {
        const res = await api(null, 'GET', path);
        expect(res.status, `401 for ${path}`).toBe(401);
        expect(res.body.error.code, `UNAUTHORIZED for ${path}`).toBe('UNAUTHORIZED');
      }
    });
  });

  /* ====================================================================== */
  describe('RBAC 权限边界', () => {
    it('越权访问返回 403 FORBIDDEN', async () => {
      const seedAlert = await rawPrisma.alertRecord.findFirst({ orderBy: { createdAt: 'desc' } });
      expect(seedAlert).toBeTruthy();
      const seedAlertId = seedAlert?.id ?? '';
      // 注意：Fastify 先做请求体 Zod 校验、再执行 preHandler（认证/RBAC），
      // 因此越权用例必须携带「 Schema 合法」的请求体，才能进入 403 分支。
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
        ['experimenter', 'GET', '/api/v1/users', 'R1 无 user:read'],
        ['experimenter', 'GET', '/api/v1/audit-logs', 'R1 无 audit:read'],
        ['field', 'GET', '/api/v1/users', 'R4 无 user:read'],
        ['field', 'GET', '/api/v1/audit-logs', 'R4 无 audit:read'],
        ['field', 'POST', '/api/v1/experiment-applications', 'R4 无 experiment:create', validAppBody],
        ['manager', 'POST', '/api/v1/experiment-applications', 'R6 只读（无 experiment:create）', validAppBody],
        ['manager', 'POST', '/api/v1/devices', 'R6 无 device:write', validDeviceBody],
        ['experimenter', 'POST', '/api/v1/devices', 'R1 无 device:write', validDeviceBody],
        ['experimenter', 'POST', '/api/v1/algorithm-versions', 'R1 无 algorithm:create', { name: '越权算法', version: '1.0.0' }],
        ['researcher', 'POST', `/api/v1/algorithm-versions/${ctx.alg2.id}/review`, 'R2 无 algorithm:approve', { decision: 'APPROVE' }],
        ['researcher', 'PATCH', `/api/v1/alerts/${seedAlertId}`, 'R2 无 alerts:manage', { status: 'IN_PROGRESS' }],
        ['experimenter', 'PATCH', `/api/v1/alerts/${seedAlertId}`, 'R1 无 alerts:manage', { status: 'IN_PROGRESS' }],
      ];
      for (const [user, method, path, label, payload] of cases) {
        const res = await api(tokens[user]!, method as 'GET' | 'POST' | 'PATCH', path, payload);
        expect(res.status, `${label} → 403`).toBe(403);
        expect(res.body.error.code, `${label} code`).toBe('FORBIDDEN');
      }
    });

    it('有权限的角色可访问对应运营接口', async () => {
      expect((await api(tokens['manager'], 'GET', '/api/v1/users')).status).toBe(200);
      expect((await api(tokens['manager'], 'GET', '/api/v1/audit-logs')).status).toBe(200);
      expect((await api(tokens['admin'], 'GET', '/api/v1/users')).status).toBe(200);
      expect((await api(tokens['operator'], 'GET', '/api/v1/audit-logs')).status).toBe(200);
      expect((await api(tokens['field'], 'GET', '/api/v1/alerts')).status).toBe(200);
      expect((await api(tokens['researcher'], 'GET', '/api/v1/virtual-batches')).status).toBe(200);
      expect((await api(tokens['experimenter'], 'GET', '/api/v1/devices')).status).toBe(200);
    });
  });

  /* ====================================================================== */
  describe('只读数据契约（种子数据）', () => {
    it('仪表盘结构：9 个申请状态 / 4 个设备状态 / 统计自洽 / 最近 5 条申请 / 活跃告警 / 活跃批次', async () => {
      const res = await api(tokens['operator'], 'GET', '/api/v1/dashboard/summary');
      expect(res.status).toBe(200);
      const data = res.body.data;
      const stats = data.stats;
      for (const key of [
        'applicationsTotal',
        'applicationsActive',
        'devicesTotal',
        'devicesOnline',
        'devicesInMaintenance',
        'openAlerts',
        'runningBatches',
        'publishedTemplates',
      ]) {
        expect(typeof stats[key], `stats.${key}`).toBe('number');
      }
      expect(stats.applicationsTotal).toBeGreaterThanOrEqual(12);
      expect(stats.devicesTotal).toBeGreaterThanOrEqual(10);
      expect(stats.publishedTemplates).toBeGreaterThanOrEqual(3);

      expect(Object.keys(data.applicationsByStatus)).toHaveLength(9);
      const appStatusCounts = Object.values(data.applicationsByStatus as Record<string, number>);
      expect(appStatusCounts.reduce((a, b) => a + b, 0)).toBe(stats.applicationsTotal);
      expect(data.applicationsByStatus.COMPLETED).toBeGreaterThanOrEqual(3);
      expect(Object.keys(data.devicesByStatus)).toHaveLength(4);
      const deviceStatusCounts = Object.values(data.devicesByStatus as Record<string, number>);
      expect(deviceStatusCounts.reduce((a, b) => a + b, 0)).toBe(stats.devicesTotal);
      expect(data.devicesByStatus.MAINTENANCE).toBeGreaterThanOrEqual(1);
      expect(data.devicesByStatus.DISABLED).toBeGreaterThanOrEqual(1);

      expect(data.recentApplications.length).toBeLessThanOrEqual(5);
      expect(data.recentApplications.length).toBeGreaterThan(0);
      expect(
        data.recentApplications.every(
          (item: Json, index: number, arr: Json[]) =>
            index === 0 || Date.parse(arr[index - 1].createdAt) >= Date.parse(item.createdAt),
        ),
      ).toBe(true);
      expect(data.recentApplications[0]).toHaveProperty('applicant.name');

      expect(data.openAlerts.length).toBeLessThanOrEqual(5);
      expect(data.openAlerts.every((alert: Json) => ['OPEN', 'IN_PROGRESS'].includes(alert.status))).toBe(true);
      expect(data.runningBatches.length).toBeLessThanOrEqual(3);
      expect(
        data.runningBatches.every((batch: Json) => ['QUEUED', 'RUNNING', 'PARTIAL_FAILED'].includes(batch.status)),
      ).toBe(true);
    });

    it('lookups 与模板：A/B 区、3 模板、5 算法、4 样件、3 场景；标准流程 5 步含交接确认', async () => {
      const lookups = await api(tokens['operator'], 'GET', '/api/v1/lookups');
      expect(lookups.status).toBe(200);
      const data = lookups.body.data;
      expect(data.labAreas.map((a: Json) => a.code).sort()).toEqual(['AREA-A', 'AREA-B']);
      expect(data.templates.length).toBeGreaterThanOrEqual(3);
      expect(data.algorithms.length).toBeGreaterThanOrEqual(5);
      expect(data.samples.map((s: Json) => s.code).sort()).toEqual(['SMP-001', 'SMP-002', 'SMP-003', 'SMP-004']);
      expect(data.scenarios.map((s: Json) => s.code).sort()).toEqual(['SCN-001', 'SCN-002', 'SCN-003']);
      expect(['APPROVED', 'PENDING_REVIEW', 'RETIRED', 'DRAFT']).toEqual(
        expect.arrayContaining(data.algorithms.map((a: Json) => a.status)),
      );
      const visual = data.algorithms.find((a: Json) => a.name === '视觉复核模型');
      expect(visual.approvalScope).toMatch(/A 区/);

      const templates = await api(tokens['operator'], 'GET', '/api/v1/experiment-templates');
      expect(templates.status).toBe(200);
      const tplList = templates.body.data as Json[];
      expect(Array.isArray(tplList)).toBe(true);
      const std = tplList.find((t) => t.code === 'TPL-001');
      const current = std.flowVersions.find((f: Json) => f.id === std.currentFlowVersionId);
      expect(current.version).toBe('1.2');
      expect(current.status).toBe('PUBLISHED');
      expect(current.steps).toHaveLength(5);
      expect(current.steps[1]).toMatchObject({
        order: 2,
        code: 'HANDOVER_CONFIRM',
        requiredConfirmation: true,
      });
      expect(std.flowVersions.some((f: Json) => f.version === '1.0' && f.status === 'RETIRED')).toBe(true);
    });

    it('设备列表/筛选/搜索/详情与默认能力', async () => {
      const all = await api(tokens['operator'], 'GET', '/api/v1/devices?page=1&pageSize=100');
      expect(all.status).toBe(200);
      const list = all.body.data as Json[];
      expect(list.length).toBeGreaterThanOrEqual(10);
      const codes = list.map((d) => d.code);
      for (const code of ['AMR-01', 'AMR-02', 'ARM-01', 'CAM-01', 'CAM-03', 'AMR-04']) {
        expect(codes).toContain(code);
      }
      expect(all.body.meta.total).toBeGreaterThanOrEqual(10);
      expect(list.every((d) => Array.isArray(d.capabilities) && d.capabilities.length > 0)).toBe(true);

      const amr01 = list.find((d) => d.code === 'AMR-01');
      const detail = await api(tokens['operator'], 'GET', `/api/v1/devices/${amr01.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data.capabilities.map((c: Json) => c.code)).toEqual([
        'MOBILE_TRANSPORT',
        'POSITIONING',
      ]);
      expect(detail.body.data.labAreaName).toMatch(/A 区/);

      const lost = await api(tokens['operator'], 'GET', '/api/v1/devices?connectivity=LOST');
      expect(lost.body.data.map((d: Json) => d.code)).toContain('AMR-02');
      const amrSearch = await api(tokens['operator'], 'GET', '/api/v1/devices?search=AMR');
      expect(amrSearch.body.data.map((d: Json) => d.code)).toEqual(
        expect.arrayContaining(['AMR-01', 'AMR-02', 'AMR-03', 'AMR-04']),
      );
      const occupied = await api(tokens['operator'], 'GET', '/api/v1/devices?status=OCCUPIED&pageSize=100');
      expect(occupied.body.data.map((d: Json) => d.code)).toContain('AMR-01');
      expect(occupied.body.data.every((d: Json) => d.status === 'OCCUPIED')).toBe(true);
      const notFound = await api(tokens['operator'], 'GET', '/api/v1/devices/00000000-0000-4000-8000-000000000000');
      expect(notFound.status).toBe(404);
      expect(notFound.body.error.code).toBe('NOT_FOUND');
    });

    it('孪生地图：布局 1000×620、坐标覆盖、B 区回退实体坐标、serverTime', async () => {
      const twinA = await api(tokens['operator'], 'GET', '/api/v1/twin/map');
      expect(twinA.status).toBe(200);
      const mapA = twinA.body.data;
      expect(mapA.labArea.code).toBe('AREA-A');
      expect(mapA.layout).toMatchObject({ version: 'v1.0', width: 1000, height: 620 });
      expect(Number.isNaN(Date.parse(mapA.layout.updatedAt))).toBe(false);
      expect(Number.isNaN(Date.parse(mapA.serverTime))).toBe(false);
      const amr01 = mapA.devices.find((d: Json) => d.code === 'AMR-01');
      expect(amr01).toMatchObject({ x: 170, y: 190, status: 'OCCUPIED' });
      expect(amr01.capabilities).toContain('MOBILE_TRANSPORT');
      expect(amr01).toHaveProperty('currentApplicationCode');
      expect(amr01).toHaveProperty('currentApplicationId');
      const stA1 = mapA.stations.find((s: Json) => s.code === 'ST-A1');
      expect(stA1).toMatchObject({ x: 420, y: 90, width: 180, height: 140 });
      expect(mapA.sharedRegions.find((r: Json) => r.code === 'SR-A1')).toMatchObject({
        x: 80,
        y: 70,
        width: 200,
        height: 120,
      });
      // 允许联调并行新增设备/工位/共享区：种子至少 6 设备 / 3 工位 / 3 共享区
      expect(mapA.devices.length).toBeGreaterThanOrEqual(6);
      expect(mapA.stations.length).toBeGreaterThanOrEqual(3);
      expect(mapA.sharedRegions.length).toBeGreaterThanOrEqual(3);

      const twinB = await api(tokens['operator'], 'GET', `/api/v1/twin/map?labAreaId=${ctx.areaB.id}`);
      const mapB = twinB.body.data;
      expect(mapB.labArea.code).toBe('AREA-B');
      const amr04 = mapB.devices.find((d: Json) => d.code === 'AMR-04');
      expect(amr04).toMatchObject({ x: 160, y: 540, status: 'DISABLED' });
      expect(mapB.stations.find((s: Json) => s.code === 'ST-B1')).toMatchObject({
        x: 430,
        y: 320,
        width: 200,
        height: 160,
      });
      expect(mapB.stations.map((s: Json) => s.code)).toEqual(
        expect.arrayContaining(['ST-B1', 'ST-B2', 'ST-B3']),
      );
      expect((await api(tokens['operator'], 'GET', '/api/v1/twin/map?labAreaId=nope')).status).toBe(404);
    });

    it('实验列表/详情：种子标准流程实验（EXP-20261218-0001）完整闭环记录', async () => {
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
      expect(d.run.endedAt).toBeTruthy();
      expect(d.steps).toHaveLength(5);
      expect(d.steps.every((s: Json) => s.status === 'COMPLETED')).toBe(true);
      expect(d.events.length).toBeGreaterThanOrEqual(5);
      expect(d.events.map((e: Json) => e.eventType)).toEqual(
        expect.arrayContaining(['FEED_ARRIVED', 'HANDOVER_CONFIRMED', 'GRASP_COMPLETED', 'REVIEW_COMPLETED', 'ARCHIVE_COMPLETED']),
      );
      expect(d.assets.map((a: Json) => a.assetType)).toEqual(expect.arrayContaining(['IMAGE', 'LOG', 'RESULT']));
      expect(d.dispatchTasks.length).toBeGreaterThanOrEqual(5);
      expect(d.auditLogs.map((a: Json) => a.action)).toEqual(
        expect.arrayContaining(['experiment.create', 'experiment.schedule', 'experiment.start', 'experiment.complete']),
      );
      expect(d.safetyNotice).toBe(SAFETY_BOUNDARY_NOTICE);
      expect(d.allowedActions).toEqual([]);
      expect(d.detail ?? null).toBeNull(); // 多余字段不存在（严格 DTO）
    });

    it('虚拟批次：实时统计（75% / 100% / 60% / null）与失败原因聚合', async () => {
      const list = await api(tokens['operator'], 'GET', '/api/v1/virtual-batches?page=1&pageSize=100');
      expect(list.status).toBe(200);
      const batches = list.body.data as Json[];
      const byNo = (no: string) => batches.find((b) => b.batchNo === no);
      expect(byNo('BATCH-20261220-0001')).toMatchObject({
        status: 'PARTIAL_FAILED',
        totalRuns: 8,
        succeededRuns: 6,
        failedRuns: 2,
        successRate: 75,
        evaluationRuleName: '抓取评测规则 v1',
      });
      expect(byNo('BATCH-20261220-0001').createdBy.name).toBe('陈研发');
      expect(byNo('BATCH-20261218-0001')).toMatchObject({
        status: 'COMPLETED',
        totalRuns: 6,
        succeededRuns: 6,
        failedRuns: 0,
        successRate: 100,
      });
      expect(byNo('BATCH-20261222-0001')).toMatchObject({
        status: 'RUNNING',
        totalRuns: 5,
        succeededRuns: 3,
        failedRuns: 0,
        successRate: 60,
      });
      expect(byNo('BATCH-20261222-0002')).toMatchObject({
        status: 'QUEUED',
        totalRuns: 0,
        succeededRuns: 0,
        failedRuns: 0,
        successRate: null,
      });

      const detail = await api(tokens['operator'], 'GET', `/api/v1/virtual-batches/${byNo('BATCH-20261220-0001').id}`);
      expect(detail.status).toBe(200);
      const d = detail.body.data;
      expect(d.runs).toHaveLength(8);
      expect(d.runs[0]).toHaveProperty('runNo');
      expect(d.runs[0]).toHaveProperty('scenarioName');
      expect(d.runs[0]).toHaveProperty('sampleName');
      expect(d.runs[0]).toHaveProperty('attempt');
      const failed = d.runs.filter((r: Json) => r.status === 'FAILED');
      expect(failed).toHaveLength(2);
      expect(failed.map((r: Json) => r.failureReason).sort()).toEqual(['样件滑落', '定位超时'].sort());
      expect(d.failureReasons).toHaveLength(2);
      expect(d.failureReasons).toEqual(
        expect.arrayContaining([
          { reason: '样件滑落', count: 1 },
          { reason: '定位超时', count: 1 },
        ]),
      );
      expect((await api(tokens['operator'], 'GET', '/api/v1/virtual-batches/nope')).status).toBe(404);
    });

    it('用户列表与审计日志（种子）', async () => {
      const users = await api(tokens['operator'], 'GET', '/api/v1/users?page=1&pageSize=100');
      expect(users.status).toBe(200);
      const list = users.body.data as Json[];
      expect(list.length).toBeGreaterThanOrEqual(6);
      expect(list.map((u) => u.username)).toEqual(
        expect.arrayContaining(['admin', 'operator', 'field', 'researcher', 'experimenter', 'manager']),
      );
      expect(list.every((u) => typeof u.isActive === 'boolean' && u.role?.code && Array.isArray(u.permissions))).toBe(true);
      expect(list.find((u) => u.username === 'admin').permissions).toHaveLength(18);
      expect((await api(tokens['operator'], 'GET', '/api/v1/users?search=陈')).body.data.map((u: Json) => u.username)).toContain('researcher');

      const audits = await api(tokens['operator'], 'GET', '/api/v1/audit-logs?page=1&pageSize=5');
      expect(audits.status).toBe(200);
      expect(audits.body.meta.total).toBeGreaterThanOrEqual(50);
      expect(audits.body.data).toHaveLength(5);
      expect(audits.body.data[0]).toHaveProperty('actorName');
      expect(audits.body.data[0]).toHaveProperty('actorRole');
      expect(audits.body.data[0]).toHaveProperty('action');
      expect(audits.body.data[0]).toHaveProperty('entityType');
      expect(audits.body.data[0]).toHaveProperty('summary');
    });
  });

  /* ====================================================================== */
  describe('设备新增 / 维护（设备台账）', () => {
    let deviceId = '';
    let deviceCode = '';
    const deviceName = `${PREFIX}视觉相机-${SUFFIX}`;

    it('新增设备：自动编号 DEV-A-NN、默认能力、默认状态/位置、审计 device.create', async () => {
      const res = await api(tokens['operator'], 'POST', '/api/v1/devices', {
        name: deviceName,
        type: 'CAMERA',
        labAreaId: ctx.areaA.id,
        model: 'TestCam X1',
        maintenanceOwner: '李现场',
      });
      expect(res.status).toBe(201);
      const device = res.body.data;
      deviceId = device.id;
      deviceCode = device.code;
      state.deviceIds.push(device.id);
      expect(device.code).toMatch(/^DEV-A-\d{2}$/);
      expect(device.name).toBe(deviceName);
      expect(device.status).toBe('AVAILABLE');
      expect(device.connectivity).toBe('ONLINE');
      expect(device.labAreaId).toBe(ctx.areaA.id);
      expect(device.maintenanceOwner).toBe('李现场');
      expect(device.capabilities.map((c: Json) => c.code)).toEqual(['VISUAL_INSPECTION']);
      expect(device.positionX).toBeGreaterThanOrEqual(0);
      expect(device.positionX).toBeLessThanOrEqual(1000);
      expect(device.positionY).toBeGreaterThanOrEqual(0);
      expect(device.positionY).toBeLessThanOrEqual(620);

      const audits = await api(
        tokens['operator'],
        'GET',
        `/api/v1/audit-logs?entityType=Device&entityId=${device.id}`,
      );
      expect(audits.body.data.some((a: Json) => a.action === 'device.create' && a.actorName === '王运营')).toBe(true);
    });

    it('PATCH → MAINTENANCE：写维护记录、阻断派发、twin 同步；恢复 AVAILABLE 关闭维护记录', async () => {
      const toMaint = await api(tokens['operator'], 'PATCH', `/api/v1/devices/${deviceId}`, {
        status: 'MAINTENANCE',
      });
      expect(toMaint.status).toBe(200);
      expect(toMaint.body.data.status).toBe('MAINTENANCE');

      const dbDevice = await rawPrisma.device.findUnique({ where: { id: deviceId } });
      expect(dbDevice?.dispatchBlocked).toBe(true);
      expect(dbDevice?.blockReason).toBe('MAINTENANCE');
      const maintenance = await rawPrisma.maintenanceRecord.findFirst({
        where: { resourceType: 'DEVICE', resourceId: deviceId, status: 'IN_PROGRESS' },
      });
      expect(maintenance).toBeTruthy();
      expect(maintenance?.code).toMatch(/^MNT-\d{8}-\d{4}$/);

      const twin = await api(tokens['operator'], 'GET', '/api/v1/twin/map');
      const twinDevice = twin.body.data.devices.find((d: Json) => d.code === deviceCode);
      expect(twinDevice).toBeTruthy();
      expect(twinDevice.status).toBe('MAINTENANCE');

      const back = await api(tokens['operator'], 'PATCH', `/api/v1/devices/${deviceId}`, {
        status: 'AVAILABLE',
        name: `${deviceName}-已恢复`,
        positionX: 880,
        positionY: 560,
      });
      expect(back.status).toBe(200);
      expect(back.body.data).toMatchObject({
        status: 'AVAILABLE',
        name: `${deviceName}-已恢复`,
        positionX: 880,
        positionY: 560,
      });
      const dbAfter = await rawPrisma.device.findUnique({ where: { id: deviceId } });
      expect(dbAfter?.dispatchBlocked).toBe(false);
      expect(dbAfter?.blockReason).toBeNull();
      const closedMaintenance = await rawPrisma.maintenanceRecord.findFirst({
        where: { resourceType: 'DEVICE', resourceId: deviceId, status: 'IN_PROGRESS' },
      });
      expect(closedMaintenance).toBeNull();

      const audits = await api(
        tokens['operator'],
        'GET',
        `/api/v1/audit-logs?entityType=Device&entityId=${deviceId}`,
      );
      expect(audits.body.data.filter((a: Json) => a.action === 'device.update').length).toBeGreaterThanOrEqual(2);
    });

    it('PATCH 校验：空 body 400、非法状态 400、不存在 404', async () => {
      const empty = await api(tokens['operator'], 'PATCH', `/api/v1/devices/${deviceId}`, {});
      expect(empty.status).toBe(400);
      expect(empty.body.error.code).toBe('VALIDATION_ERROR');
      const badStatus = await api(tokens['operator'], 'PATCH', `/api/v1/devices/${deviceId}`, {
        status: 'BROKEN',
      });
      expect(badStatus.status).toBe(400);
      expect(badStatus.body.error.code).toBe('VALIDATION_ERROR');
      const missing = await api(tokens['operator'], 'PATCH', '/api/v1/devices/00000000-0000-4000-8000-000000000000', {
        name: '不存在设备',
      });
      expect(missing.status).toBe(404);
    });
  });

  /* ====================================================================== */
  describe('实验生命周期 A：创建校验 → 排期 → 开工 → 中断 → 恢复 → 重复中断 → 异常结束', () => {
    let appId = '';
    let appCode = '';
    let runId = '';
    let interruption1Id = '';
    let alertId = '';

    it('创建校验：算法未批准 / 流程未发布 / 流程不属于模板 / 算法范围不含实验区 / 模板不存在 → 400', async () => {
      const badAlgo = await createApp(tokens['experimenter']!, { algorithmVersionId: ctx.alg2.id });
      expect(badAlgo.status).toBe(400);
      expect(badAlgo.body.error.code).toBe('VALIDATION_ERROR');
      expect(badAlgo.body.error.message).toContain('APPROVED');

      const badFlow = await createApp(tokens['experimenter']!, { flowVersionId: ctx.fv10.id });
      expect(badFlow.status).toBe(400);
      expect(badFlow.body.error.message).toContain('PUBLISHED');

      const mismatched = await createApp(tokens['experimenter']!, { flowVersionId: ctx.fv3.id });
      expect(mismatched.status).toBe(400);
      expect(mismatched.body.error.message).toContain('不属于');

      const badScope = await createApp(tokens['experimenter']!, {
        name: `${PREFIX}越界算法-${SUFFIX}`,
        templateId: ctx.tpl3.id,
        flowVersionId: ctx.fv4.id,
        algorithmVersionId: ctx.alg3.id,
        sampleId: ctx.smp3.id,
        labAreaId: ctx.areaB.id,
      });
      expect(badScope.status).toBe(400);
      expect(badScope.body.error.message).toContain('适用范围');

      const missingTpl = await createApp(tokens['experimenter']!, {
        templateId: '00000000-0000-4000-8000-000000000000',
      });
      expect(missingTpl.status).toBe(400);
      expect(missingTpl.body.error.details.some((d: Json) => d.path.includes('templateId'))).toBe(true);
    });

    it('创建：201 + PENDING + 编号 EXP-YYYYMMDD-NNNN；忽略客户端传入的 status/applicantId；写审计并入队', async () => {
      const res = await createApp(tokens['experimenter']!, {
        name: `${PREFIX}中断异常结束-${SUFFIX}`,
        status: 'COMPLETED',
        applicantId: '00000000-0000-4000-8000-000000000000',
        plannedStartAt: '2026-12-22T14:30:00+08:00',
      });
      expect(res.status).toBe(201);
      const data = res.body.data;
      appId = data.id;
      appCode = data.code;
      expect(appCode).toMatch(/^EXP-\d{8}-\d{4}$/);
      expect(data.status).toBe('PENDING');
      expect(data.applicant.name).toBe('赵实验');
      expect(data.priority).toBe('P2');
      expect(data.run).toBeNull();
      expect(data.steps).toEqual([]);
      expect(data.events).toEqual([]);
      expect(data.allowedActions).toEqual(['REQUEST_CANCEL']);
      expect(data.safetyNotice).toBe(SAFETY_BOUNDARY_NOTICE);
      expect(data.auditLogs.some((a: Json) => a.action === 'experiment.create')).toBe(true);
      const queue = await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId } });
      expect(queue?.status).toBe('WAITING');
    });

    it('非法动作与状态冲突：动作不存在 400、不存在申请 404、PENDING 直接 START 409、越权 403', async () => {
      const invalidAction = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'FLY',
      });
      expect(invalidAction.status).toBe(400);
      expect(invalidAction.body.error.code).toBe('VALIDATION_ERROR');

      const missing = await api(
        tokens['operator'],
        'POST',
        '/api/v1/experiment-applications/00000000-0000-4000-8000-000000000000/actions',
        { action: 'SCHEDULE' },
      );
      expect(missing.status).toBe(404);

      const tooEarly = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'START',
      });
      expect(tooEarly.status).toBe(409);
      expect(tooEarly.body.error.code).toBe('CONFLICT');
      expect(tooEarly.body.error.message).toContain('待开工');
      expect(tooEarly.body.error.message).toContain('排期');
      expect(tooEarly.body.error.details.allowedActions).toEqual(['SCHEDULE', 'REQUEST_CANCEL', 'REJECT']);

      const forbidden = await api(tokens['experimenter'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'REJECT',
        note: '越权驳回',
      });
      expect(forbidden.status).toBe(403);
      expect(forbidden.body.error.code).toBe('FORBIDDEN');
    });

    it('排期 → 开工：SCHEDULED→RUNNING；创建运行/5 步/首步派发；DB 落库', async () => {
      const scheduled = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'SCHEDULE',
        note: '资源已确认',
      });
      expect(scheduled.status).toBe(200);
      expect(scheduled.body.data.status).toBe('SCHEDULED');
      expect(scheduled.body.data.allowedActions).toEqual(['START', 'REQUEST_CANCEL']);

      const forbiddenStart = await api(tokens['experimenter'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'START',
      });
      expect(forbiddenStart.status).toBe(403);

      const started = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'START',
      });
      expect(started.status).toBe(200);
      const data = started.body.data;
      expect(data.status).toBe('RUNNING');
      expect(data.run.runNo).toMatch(/^RUN-\d{8}-\d{4}$/);
      expect(data.run.status).toBe('RUNNING');
      expect(data.run.startedAt).toBeTruthy();
      runId = data.run.id;
      expect(data.steps).toHaveLength(5);
      expect(data.steps[0]).toMatchObject({ order: 1, code: 'FEED', status: 'RUNNING' });
      expect(data.steps[0].startedAt).toBeTruthy();
      expect(data.steps.slice(1).every((s: Json) => s.status === 'PENDING')).toBe(true);
      expect(data.dispatchTasks).toHaveLength(1);
      expect(data.dispatchTasks[0]).toMatchObject({ action: 'DISPATCH', status: 'DISPATCHED' });
      expect(data.dispatchTasks[0].deviceName).toBeTruthy();
      expect(data.dispatchTasks[0].taskNo).toMatch(/^DSP-\d{8}-\d{4}$/);
      expect(data.allowedActions).toEqual(['COMPLETE', 'REQUEST_CANCEL']);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { applicationId: appId } });
      expect(dbRun?.id).toBe(runId);
      expect(dbRun?.status).toBe('RUNNING');
      expect(await rawPrisma.stepRecord.count({ where: { runId } })).toBe(5);
      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId }, orderBy: { createdAt: 'asc' } });
      expect(dbTasks).toHaveLength(1);
      expect(dbTasks[0]?.attemptNo).toBe(1);
      expect(dbTasks[0]?.dispatchKey).toMatch(/-a1$/);
    });

    it('执行失败不得直连：RUNNING 下 field FAIL → 409；operator FAIL → 403；状态保持 RUNNING', async () => {
      const fieldFail = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'FAIL',
      });
      expect(fieldFail.status).toBe(409);
      expect(fieldFail.body.error.code).toBe('CONFLICT');
      expect(fieldFail.body.error.message).toContain('进行中');
      expect(fieldFail.body.error.details.allowedActions).toEqual(['INTERRUPT']);

      const opFail = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'FAIL',
      });
      expect(opFail.status).toBe(403);

      const after = await api(tokens['operator'], 'GET', `/api/v1/experiment-applications/${appId}`);
      expect(after.body.data.status).toBe('RUNNING');
    });

    it('INTERRUPT：INTERRUPTED + 步骤 WAITING_CONFIRM + 中断 PENDING_VERIFY + 告警 OPEN + 保留占用', async () => {
      const res = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'INTERRUPT',
        note: '抓取过程中设备反馈超时，等待现场核实',
      });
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
      expect(dbInt?.type).toBe('LINK_LOST'); // 备注含「超时」→ 失联类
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
      expect(dbAlert?.message).toContain('步骤 1「送料」');

      const audit = await auditActions(appId);
      expect(audit).toEqual(expect.arrayContaining(['experiment.create', 'experiment.schedule', 'experiment.start', 'experiment.interrupt']));
    });

    it('告警处理：OPEN→IN_PROGRESS→(RESUME 自动 RESOLVED)→CLOSED；非法目标 400；回退 409；同态幂等', async () => {
      const inProgress = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'IN_PROGRESS',
      });
      expect(inProgress.status).toBe(200);
      expect(inProgress.body.data.status).toBe('IN_PROGRESS');
      expect(inProgress.body.data.resolvedAt).toBeNull();

      const invalidTarget = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'OPEN',
      });
      expect(invalidTarget.status).toBe(400);
      expect(invalidTarget.body.error.code).toBe('VALIDATION_ERROR');

      // RESUME 会把 OPEN/IN_PROGRESS 的关联告警置为 RESOLVED
      const resumed = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'RESUME',
        note: '现场核实控制模式正常，可继续',
      });
      expect(resumed.status).toBe(200);
      const rdata = resumed.body.data;
      expect(rdata.status).toBe('RUNNING');
      expect(rdata.run.status).toBe('RUNNING');
      expect(rdata.interruptions.find((i: Json) => i.id === interruption1Id).status).toBe('RESOLVED');
      expect(rdata.dispatchTasks).toHaveLength(2);
      expect(rdata.dispatchTasks[1]).toMatchObject({ action: 'DISPATCH', status: 'DISPATCHED' });
      const dbTasks = await rawPrisma.dispatchTask.findMany({
        where: { runId, stepRecordId: rdata.steps[0].id },
        orderBy: { createdAt: 'asc' },
      });
      expect(dbTasks.map((t) => t.attemptNo)).toEqual([1, 2]);
      expect(dbTasks[1]?.dispatchKey).toMatch(/-a2$/);

      const dbAlertAfter = await rawPrisma.alertRecord.findUnique({ where: { id: alertId } });
      expect(dbAlertAfter?.status).toBe('RESOLVED');
      expect(dbAlertAfter?.resolvedAt).toBeTruthy();
      expect(dbAlertAfter?.resolvedById).toBeTruthy();

      const closed = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'CLOSED' });
      expect(closed.status).toBe(200);
      expect(closed.body.data.status).toBe('CLOSED');
      expect(closed.body.data.resolvedAt).toBeTruthy();

      const sameState = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, { status: 'CLOSED' });
      expect(sameState.status).toBe(200);
      expect(sameState.body.data.status).toBe('CLOSED');

      const reopen = await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${alertId}`, {
        status: 'IN_PROGRESS',
      });
      expect(reopen.status).toBe(409);
      expect(reopen.body.error.code).toBe('CONFLICT');

      const missing = await api(tokens['operator'], 'PATCH', '/api/v1/alerts/00000000-0000-4000-8000-000000000000', {
        status: 'IN_PROGRESS',
      });
      expect(missing.status).toBe(404);

      expect((await auditActions(appId)).filter((a) => a === 'experiment.resume').length).toBe(1);
    });

    it('再次 INTERRUPT 后 FAIL：FAILED + 步骤 FAILED/取消 + 中断 RESOLVED + 告警 RESOLVED + 审计链', async () => {
      const interrupt2 = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'INTERRUPT',
        note: '安全联锁触发，等待现场核实',
      });
      expect(interrupt2.status).toBe(200);
      expect(interrupt2.body.data.status).toBe('INTERRUPTED');
      expect(interrupt2.body.data.interruptions).toHaveLength(2);
      const secondInt = interrupt2.body.data.interruptions.find((i: Json) => i.id !== interruption1Id);
      expect(secondInt.status).toBe('PENDING_VERIFY');
      expect((await rawPrisma.interruptionRecord.findUnique({ where: { id: secondInt.id } }))?.type).toBe('SAFETY_INTERLOCK');

      const activeAlert = await rawPrisma.alertRecord.findFirst({
        where: { applicationId: appId, interruptionId: secondInt.id },
      });
      expect(activeAlert?.status).toBe('OPEN');

      const failed = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'FAIL',
        note: '现场核实抓取失败，样件损坏，确认异常结束',
      });
      expect(failed.status).toBe(200);
      const data = failed.body.data;
      expect(data.status).toBe('FAILED');
      expect(data.run.status).toBe('FAILED');
      expect(data.run.endedAt).toBeTruthy();
      expect(data.steps[0].status).toBe('FAILED');
      expect(data.steps.slice(1).every((s: Json) => ['CANCELLED', 'COMPLETED'].includes(s.status))).toBe(true);
      expect(data.interruptions.every((i: Json) => ['RESOLVED', 'CLOSED'].includes(i.status))).toBe(true);
      expect(data.allowedActions).toEqual([]);
      expect(data.auditLogs.some((a: Json) => a.action === 'experiment.fail' && a.actorName === '李现场')).toBe(true);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { id: runId } });
      expect(dbRun?.status).toBe('FAILED');
      expect(dbRun?.endedAt).toBeTruthy();
      const alerts = await rawPrisma.alertRecord.findMany({ where: { applicationId: appId } });
      expect(alerts.length).toBeGreaterThanOrEqual(2);
      // 第一条告警此前已被 CLOSED（终态保持）；其余告警在 FAIL 时置为 RESOLVED
      expect(alerts.every((a) => ['RESOLVED', 'CLOSED'].includes(a.status))).toBe(true);
      expect(alerts.some((a) => a.status === 'RESOLVED')).toBe(true);
      const tasks = await rawPrisma.dispatchTask.findMany({ where: { runId } });
      expect(tasks.every((t) => ['STOPPED', 'COMPLETED'].includes(t.status))).toBe(true);

      const actions = await auditActions(appId);
      expect(actions).toEqual(
        expect.arrayContaining([
          'experiment.create',
          'experiment.schedule',
          'experiment.start',
          'experiment.interrupt',
          'experiment.resume',
          'experiment.fail',
        ]),
      );

      const again = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'FAIL',
      });
      expect(again.status).toBe(409);
    });
  });

  /* ====================================================================== */
  describe('实验生命周期 B：取消流（REQUEST_CANCEL → CANCELLING → CONFIRM_CANCEL → CANCELLED）', () => {
    let appId = '';
    let appCode = '';
    let runId = '';

    it('运行中申请取消 → CANCELLING；创建 OPEN 中断、取消告警与 STOP 任务', async () => {
      const created = await createApp(tokens['researcher']!, {
        name: `${PREFIX}取消流程-${SUFFIX}`,
        templateId: ctx.tpl2.id,
        flowVersionId: ctx.fv3.id,
        algorithmVersionId: ctx.alg1.id,
        sampleId: ctx.smp4.id,
        labAreaId: ctx.areaB.id,
        priority: 'P3',
      });
      expect(created.status).toBe(201);
      appId = created.body.data.id;
      appCode = created.body.data.code;
      expect(created.body.data.applicant.name).toBe('陈研发');

      const scheduled = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'SCHEDULE',
      });
      expect(scheduled.status).toBe(200);
      const started = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'START',
      });
      expect(started.status).toBe(200);
      expect(started.body.data.status).toBe('RUNNING');
      runId = started.body.data.run.id;

      const requested = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'REQUEST_CANCEL',
        note: '计划调整，取消实验',
      });
      expect(requested.status).toBe(200);
      const data = requested.body.data;
      expect(data.status).toBe('CANCELLING');
      expect(data.cancelType).toBe('REQUESTED');
      expect(data.run.status).toBe('CANCELLING');
      expect(data.run.endedAt).toBeNull();
      expect(data.interruptions).toHaveLength(1);
      expect(data.interruptions[0].status).toBe('OPEN');
      expect(data.dispatchTasks.some((t: Json) => t.action === 'STOP')).toBe(true);
      expect(data.steps[0].status).toBe('RUNNING'); // 未确认前不终止步骤
      expect(data.allowedActions).toEqual(['CONFIRM_CANCEL']);

      const dbInt = await rawPrisma.interruptionRecord.findUnique({
        where: { id: data.interruptions[0].id },
      });
      expect(dbInt?.type).toBe('CANCEL_PENDING');
      expect(dbInt?.status).toBe('OPEN');
      const cancelAlert = await rawPrisma.alertRecord.findFirst({
        where: { applicationId: appId, status: 'OPEN', title: { contains: '取消处理中' } },
      });
      expect(cancelAlert).toBeTruthy();
      expect(cancelAlert?.level).toBe('WARNING');
      expect(cancelAlert?.source).toBe('EXPERIMENT');
      const stopTask = await rawPrisma.dispatchTask.findFirst({
        where: { runId, action: 'STOP' },
      });
      expect(stopTask).toBeTruthy();
      expect(stopTask?.status).toBe('DISPATCHED');
      expect(stopTask?.stopConfirm).toBe('UNCONFIRMED');
      expect(stopTask?.verificationRequired).toBe(true);
    });

    it('现场确认取消 → CANCELLED；run CANCELLED、步骤终止、中断 CLOSED、派发 STOPPED、告警 RESOLVED', async () => {
      const confirmed = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'CONFIRM_CANCEL',
        note: '现场已停止，确认取消',
      });
      expect(confirmed.status).toBe(200);
      const data = confirmed.body.data;
      expect(data.status).toBe('CANCELLED');
      expect(data.run.status).toBe('CANCELLED');
      expect(data.run.endedAt).toBeTruthy();
      expect(data.interruptions.every((i: Json) => i.status === 'CLOSED')).toBe(true);
      expect(data.steps.every((s: Json) => ['CANCELLED', 'COMPLETED'].includes(s.status))).toBe(true);
      expect(data.dispatchTasks.every((t: Json) => ['STOPPED', 'COMPLETED'].includes(t.status))).toBe(true);
      expect(data.allowedActions).toEqual([]);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { id: runId } });
      expect(dbRun?.status).toBe('CANCELLED');
      expect(dbRun?.endedAt).toBeTruthy();
      const dbAlerts = await rawPrisma.alertRecord.findMany({ where: { applicationId: appId } });
      expect(dbAlerts.length).toBeGreaterThanOrEqual(1);
      expect(dbAlerts.every((a) => a.status === 'RESOLVED' && a.resolvedAt !== null)).toBe(true);
      const dbInts = await rawPrisma.interruptionRecord.findMany({ where: { runId } });
      expect(dbInts.every((i) => i.status === 'CLOSED')).toBe(true);
      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId } });
      expect(dbTasks.every((t) => ['STOPPED', 'COMPLETED'].includes(t.status))).toBe(true);
      expect(dbTasks.filter((t) => t.status === 'STOPPED').every((t) => t.stopConfirm === 'CONFIRMED')).toBe(true);

      const actions = await auditActions(appId);
      expect(actions).toEqual(expect.arrayContaining(['experiment.request_cancel', 'experiment.confirm_cancel']));

      const again = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'CONFIRM_CANCEL',
      });
      expect(again.status).toBe(409);
    });

    it('PENDING 无运行直接申请取消也可确认取消（快速取消，无运行实例）', async () => {
      const created = await createApp(tokens['experimenter']!, {
        name: `${PREFIX}快速取消-${SUFFIX}`,
        labAreaId: ctx.areaB.id,
      });
      expect(created.status).toBe(201);
      const appId2 = created.body.data.id;
      const requested = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId2}/actions`, {
        action: 'REQUEST_CANCEL',
        note: '未排期，直接取消',
      });
      expect(requested.status).toBe(200);
      expect(requested.body.data.status).toBe('CANCELLING');
      expect(requested.body.data.run).toBeNull();
      const confirmed = await api(tokens['field'], 'POST', `/api/v1/experiment-applications/${appId2}/actions`, {
        action: 'CONFIRM_CANCEL',
      });
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.data.status).toBe('CANCELLED');
      expect(confirmed.body.data.cancelType).toBe('REQUESTED');
      const queue = await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId2 } });
      expect(queue?.status).toBe('CANCELLED');
    });
  });

  /* ====================================================================== */
  describe('实验生命周期 C：驳回（REJECT）与完成（COMPLETE）', () => {
    it('PENDING 驳回 → CANCELLED + cancelType=REJECTED；审计 experiment.reject', async () => {
      const created = await createApp(tokens['operator']!, { name: `${PREFIX}驳回-${SUFFIX}` });
      expect(created.status).toBe(201);
      const appId = created.body.data.id;
      const appCode = created.body.data.code;

      const rejected = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'REJECT',
        note: '样件未齐备，建议改期后重新提交',
      });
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
      const queue = await rawPrisma.queueEntry.findFirst({ where: { applicationId: appId } });
      expect(queue?.status).toBe('CANCELLED');

      const searchAudit = await api(
        tokens['operator'],
        'GET',
        `/api/v1/audit-logs?entityType=ExperimentApplication&search=${encodeURIComponent(appCode)}`,
      );
      expect(searchAudit.body.data.some((a: Json) => a.action === 'experiment.reject')).toBe(true);
    });

    it('COMPLETE：RUNNING→COMPLETED；步骤全部完成、生成报告资产、归档完整率 100%、审计 experiment.complete', async () => {
      const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}完成-${SUFFIX}` });
      expect(created.status).toBe(201);
      const appId = created.body.data.id;
      await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, { action: 'SCHEDULE' });
      const started = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'START',
      });
      expect(started.status).toBe(200);
      const runId = started.body.data.run.id;

      const completed = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'COMPLETE',
        note: '步骤核对无误，确认完成',
      });
      expect(completed.status).toBe(200);
      const data = completed.body.data;
      expect(data.status).toBe('COMPLETED');
      expect(data.run.status).toBe('COMPLETED');
      expect(data.run.endedAt).toBeTruthy();
      expect(data.steps.every((s: Json) => s.status === 'COMPLETED' && s.endedAt)).toBe(true);
      expect(data.assets.some((a: Json) => a.assetType === 'RESULT' && a.status === 'AVAILABLE')).toBe(true);
      expect(data.allowedActions).toEqual([]);
      expect(data.auditLogs.some((a: Json) => a.action === 'experiment.complete' && a.actorName === '王运营')).toBe(true);

      const dbRun = await rawPrisma.experimentRun.findUnique({ where: { id: runId } });
      expect(dbRun?.status).toBe('COMPLETED');
      expect(dbRun?.archiveStatus).toBe('COMPLETE');
      expect(dbRun?.dataCompleteness).toBe(100);
      expect(dbRun?.endedAt).toBeTruthy();
      expect(await rawPrisma.stepRecord.count({ where: { runId, status: 'COMPLETED' } })).toBe(5);
      const reportAsset = await rawPrisma.experimentAsset.findFirst({
        where: { runId, assetType: 'RESULT' },
        include: { links: true },
      });
      expect(reportAsset).toBeTruthy();
      expect(reportAsset?.name).toContain('实验报告');
      expect(reportAsset?.links.some((link) => link.targetType === 'EXPERIMENT_RUN' && link.linkRole === 'REPORT')).toBe(true);
      const dbTasks = await rawPrisma.dispatchTask.findMany({ where: { runId } });
      expect(dbTasks.every((t) => t.status === 'COMPLETED')).toBe(true);

      // 完成后再操作 → 409
      const after = await api(tokens['operator'], 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
        action: 'COMPLETE',
      });
      expect(after.status).toBe(409);
    });
  });

  /* ====================================================================== */
  describe('算法版本：提交 / 审批（提交人≠批准人）/ 驳回', () => {
    it('提交算法版本 → PENDING_REVIEW，提交人=当前用户，审计 algorithm.submit；重复 (name,version) 409', async () => {
      const name = `${PREFIX}抓取策略-${SUFFIX}`;
      const res = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', {
        name,
        version: '1.0.0',
        framework: 'PyTorch 2.5',
        description: '自动化测试算法',
        evaluationBasis: '虚拟评测 8 次运行 7 成功',
        approvalScope: 'A 区 · 抓取与复核实验区；用途：实机复核',
      });
      expect(res.status).toBe(201);
      const alg = res.body.data;
      state.algorithmIds.push(alg.id);
      expect(alg.status).toBe('PENDING_REVIEW');
      expect(alg.submittedBy.name).toBe('陈研发');
      expect(alg.approvedBy).toBeNull();
      expect(alg.approvedAt).toBeNull();
      expect(alg.evaluationBasis).toContain('7 成功');
      expect(Number.isNaN(Date.parse(alg.submittedAt))).toBe(false);
      const dbAlg = await rawPrisma.algorithmVersion.findUnique({ where: { id: alg.id } });
      expect(dbAlg?.code).toMatch(/^ALG-\d{8}-\d{4}$/);

      const duplicate = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', {
        name,
        version: '1.0.0',
      });
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe('CONFLICT');

      expect((await auditActions(alg.id, 'AlgorithmVersion')).filter((a) => a === 'algorithm.submit')).toHaveLength(1);

      const badVersion = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', {
        name: `${PREFIX}非法版本-${SUFFIX}`,
        version: 'v 1.0',
      });
      expect(badVersion.status).toBe(400);
      expect(badVersion.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('提交人自审 → 403 FORBIDDEN（admin 提交后自审）；operator 批准 → APPROVED；非待审核再审 409', async () => {
      const created = await api(tokens['admin'], 'POST', '/api/v1/algorithm-versions', {
        name: `${PREFIX}管理员算法-${SUFFIX}`,
        version: '1.0.0',
        evaluationBasis: '自动化测试',
      });
      expect(created.status).toBe(201);
      const alg = created.body.data;
      state.algorithmIds.push(alg.id);
      expect(alg.submittedBy.name).toBe('系统管理员');

      const selfReview = await api(tokens['admin'], 'POST', `/api/v1/algorithm-versions/${alg.id}/review`, {
        decision: 'APPROVE',
      });
      expect(selfReview.status).toBe(403);
      expect(selfReview.body.error.code).toBe('FORBIDDEN');
      expect(selfReview.body.error.message).toContain('提交人');
      const stillPending = await rawPrisma.algorithmVersion.findUnique({ where: { id: alg.id } });
      expect(stillPending?.status).toBe('PENDING_REVIEW');

      const approved = await api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${alg.id}/review`, {
        decision: 'APPROVE',
        approvalScope: 'B 区 · 移动操作实验区；用途：实机复核',
        comment: '评测依据充分，限定 B 区使用',
      });
      expect(approved.status).toBe(200);
      const data = approved.body.data;
      expect(data.status).toBe('APPROVED');
      expect(data.approvedBy.name).toBe('王运营');
      expect(data.approvedBy.id).not.toBe(alg.submittedBy.id);
      expect(Number.isNaN(Date.parse(data.approvedAt))).toBe(false);
      expect(data.approvalScope).toContain('B 区');
      expect((await auditActions(alg.id, 'AlgorithmVersion')).filter((a) => a === 'algorithm.approve')).toHaveLength(1);

      const again = await api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${alg.id}/review`, {
        decision: 'APPROVE',
      });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('CONFLICT');

      const missing = await api(
        tokens['operator'],
        'POST',
        '/api/v1/algorithm-versions/00000000-0000-4000-8000-000000000000/review',
        { decision: 'APPROVE' },
      );
      expect(missing.status).toBe(404);
    });

    it('运营驳回 → RETIRED，审核意见追加到 description 并写审计 algorithm.reject', async () => {
      const created = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', {
        name: `${PREFIX}驳回算法-${SUFFIX}`,
        version: '0.1.0',
        description: '原描述',
        evaluationBasis: '仅有 2 次评测',
      });
      expect(created.status).toBe(201);
      const alg = created.body.data;
      state.algorithmIds.push(alg.id);

      const rejected = await api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${alg.id}/review`, {
        decision: 'REJECT',
        comment: '评测依据不足，需补充遮挡场景结果',
      });
      expect(rejected.status).toBe(200);
      const data = rejected.body.data;
      expect(data.status).toBe('RETIRED');
      expect(data.approvedBy).toBeNull();
      expect(data.approvedAt).toBeNull();
      expect(data.description).toContain('原描述');
      expect(data.description).toContain('【审核驳回】评测依据不足');
      const actions = await auditActions(alg.id, 'AlgorithmVersion');
      expect(actions).toContain('algorithm.reject');
      expect(actions.filter((a) => a === 'algorithm.submit')).toHaveLength(1);

      const list = await api(
        tokens['researcher'],
        'GET',
        `/api/v1/algorithm-versions?search=${encodeURIComponent(`${PREFIX}驳回算法-${SUFFIX}`)}`,
      );
      expect(list.body.data.some((a: Json) => a.id === alg.id && a.status === 'RETIRED')).toBe(true);
    });
  });

  /* ====================================================================== */
  describe('登录限流（路由级 20 次/分钟）', () => {
    it('同一 IP 超过 20 次登录尝试 → 429 RATE_LIMITED（统一错误信封）', async () => {
      // 独立 app（独立限流存储），避免影响主应用的登录配额
      const ratePrisma = createPrismaClient();
      const rateApp = await buildApp({ logger: false, prisma: ratePrisma });
      try {
        let lastStatus = 0;
        let lastBody: Json = null;
        for (let i = 0; i < 21; i += 1) {
          const res = await rateApp.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            payload: { username: 'rate-limit-probe', password: 'Wrong@12345' },
          });
          lastStatus = res.statusCode;
          lastBody = res.json();
          if (i < 20) {
            expect(res.statusCode, `attempt ${i + 1}`).toBe(401);
          }
        }
        expect(lastStatus).toBe(429);
        expect(lastBody.error.code).toBe('RATE_LIMITED');
        expect(lastBody.error.message).toContain('请求过于频繁');
        expect(lastBody.error.requestId).toBeTruthy();
      } finally {
        await rateApp.close();
      }
    });
  });

  /* ====================================================================== */
  describe('审计与错误信封', () => {
    it('审计日志可按 entityType/entityId/search 查询，倒序且只追加', async () => {
      const appId = state.applicationIds[0]!;
      const res = await api(
        tokens['operator'],
        'GET',
        `/api/v1/audit-logs?entityType=ExperimentApplication&entityId=${appId}&pageSize=100`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(4);
      const dates = res.body.data.map((a: Json) => Date.parse(a.createdAt));
      expect([...dates].sort((a, b) => b - a)).toEqual(dates);
      expect(res.body.data.every((a: Json) => a.actorName && a.actorRole && a.action && a.summary)).toBe(true);

      const badFilter = await api(tokens['operator'], 'GET', '/api/v1/experiment-applications?status=UNKNOWN');
      expect(badFilter.status).toBe(400);
      expect(badFilter.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('错误信封：未知路由 404、分页越界 400、非法 JSON 400、请求 ID 一致', async () => {
      const notFound = await api(tokens['operator'], 'GET', '/api/v1/not-exist');
      expect(notFound.status).toBe(404);
      expect(notFound.body.error.code).toBe('NOT_FOUND');
      expect(notFound.body.error.requestId).toBe(notFound.headers['x-request-id']);

      const badPage = await api(tokens['operator'], 'GET', '/api/v1/devices?page=0&pageSize=999');
      expect(badPage.status).toBe(400);
      expect(badPage.body.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(badPage.body.error.details)).toBe(true);
      expect(badPage.body.error.details.every((d: Json) => Array.isArray(d.path) && typeof d.message === 'string')).toBe(true);

      const badJsonRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: '{not-json',
      });
      expect(badJsonRes.statusCode).toBe(400);
      const badJson = badJsonRes.json();
      expect(['BAD_REQUEST', 'VALIDATION_ERROR']).toContain(badJson.error.code);
      expect(badJson.error.requestId).toBeTruthy();
    });
  });
});
