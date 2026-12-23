/**
 * 加固专项集成测试（task-15 / D8 CR-01/02/03/04/05/10/11/18）：
 *  - CR-01 并发：双 INTERRUPT、双 SCHEDULE、双 START、RESUME∥FAIL、双 REQUEST_CANCEL、APPROVE∥REJECT
 *    （恰一个成功、其余 409、无 500/死锁，最终状态与审计/告警/派发/中断一致）；
 *  - CR-02 严格派发与设备占用保护（无可用设备 → PENDING + 等待原因；不绑占用/失联/维护设备；活跃占用 409）；
 *  - CR-03 RESUME 旧派发 STOPPED + 新派发 attemptNo+1 + previousDispatchKey + 单活跃派发；
 *  - CR-04 预约/队列/资源释放（不得释放他人占用）、COMPLETE 释放资源；
 *  - CR-05 对象级授权（EXPERIMENTER 仅本人、REQUEST_CANCEL 仅申请人/运营、FIELD 现场动作限所辖实验区）；
 *  - CR-10 告警去重累计（raiseAlert 同 dedupeKey 不新建、occurrenceCount 累加）；
 *  - CR-11 真实报告文件（种子 FAILED 报告与真实 sha256/字节数、COMPLETE 报告与强制完成审计）；
 *  - CR-18 CSRF 纵深（Cookie 写请求 Origin 白名单；Origin 缺失/Bearer 放行；登录同规则）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from '../../src/app';
import { env } from '../../src/config/env';
import { createPrismaClient } from '../../src/db/prisma';
import { raiseAlert } from '../../src/lib/alerts';

type App = Awaited<ReturnType<typeof buildApp>>;
type Client = ReturnType<typeof createPrismaClient>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const PREFIX = '加固测试-';
const SUFFIX = Date.now().toString(36).trim();
/** 测试套件启动时间：用于识别并清理本套件对种子告警/角色产生的审计与变更 */
const SUITE_STARTED_AT = new Date();

/** CR-25：报告文件统一按 STORAGE_DIR + reports/<fileName> 解析（不依赖 DB 中绝对 storageUri） */
const reportPathOf = (fileName: string): string => path.join(env.STORAGE_DIR, 'reports', fileName);

interface SeedAlertSnapshot {
  status: string;
  resolvedAt: Date | null;
  resolvedById: string | null;
  resolvedByName: string | null;
  resolutionNote: string | null;
  closedAt: Date | null;
  closedById: string | null;
  closedByName: string | null;
  closeNote: string | null;
  updatedAt: Date;
}

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const [users, apps] = await Promise.all([prisma.user.count(), prisma.experimentApplication.count()]);
    await prisma.$disconnect();
    if (users < 6 || apps < 1) {
      console.warn('[hardening] 数据库尚未种子化，跳过加固集成测试');
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[hardening] 数据库不可用，跳过加固集成测试：', error instanceof Error ? error.message : String(error));
    return false;
  }
})();

const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('加固专项集成测试（并发 / 派发 / 授权 / 告警 / 归档 / CSRF）', () => {
  let app: App;
  let rawPrisma: Client;
  let tokens: Record<string, string> = {};
  const csrfTokens: Record<string, string> = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ctx: any;
  const state = {
    applicationIds: [] as string[],
    deviceIds: [] as string[],
    algorithmIds: [] as string[],
    alertIds: [] as string[],
  };
  /** 种子告警快照：ALT-03 用例会临时推进/关闭种子告警，测试后必须恢复原状（不改种子） */
  const seedAlertSnapshots = new Map<string, SeedAlertSnapshot>();
  const seedAlertIds: string[] = [];

  /** 恢复单个种子告警到测试前快照，并删除本套件对其新增的审计 */
  async function restoreSeedAlert(id: string): Promise<void> {
    const snap = seedAlertSnapshots.get(id);
    if (!snap) throw new Error(`未知种子告警 id=${id}`);
    await rawPrisma.alertRecord.update({ where: { id }, data: { ...snap } });
    await rawPrisma.auditLog.deleteMany({
      where: { entityType: 'AlertRecord', entityId: id, createdAt: { gte: SUITE_STARTED_AT } },
    });
  }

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
    return { status: res.statusCode, body, headers: res.headers };
  }

  async function loginAs(username: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password },
    });
    expect(res.statusCode, `login ${username}`).toBe(200);
    const session = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session');
    expect(session?.value).toBeTruthy();
    const csrf = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_csrf')?.value ?? '';
    csrfTokens[username] = csrf;
    return session?.value ?? '';
  }

  async function createApp(token: string, overrides: Record<string, unknown> = {}): Promise<Json> {
    const res = await api(token, 'POST', '/api/v1/experiment-applications', {
      name: `${PREFIX}实验-${SUFFIX}-${Math.random().toString(36).slice(2, 7)}`,
      templateId: ctx.tpl1.id,
      flowVersionId: ctx.fv12.id,
      algorithmVersionId: ctx.alg1.id,
      sampleId: ctx.smp1.id,
      labAreaId: ctx.areaA.id,
      priority: 'P2',
      note: `加固测试创建 ${SUFFIX}`,
      ...overrides,
    });
    expect(res.status, `create app: ${JSON.stringify(res.body?.error ?? {})}`).toBe(201);
    state.applicationIds.push(res.body.data.id);
    return res.body.data;
  }

  async function createAppB(token: string, overrides: Record<string, unknown> = {}): Promise<Json> {
    return createApp(token, {
      templateId: ctx.tpl2.id,
      flowVersionId: ctx.fv3.id,
      algorithmVersionId: ctx.alg1.id,
      sampleId: ctx.smp4.id,
      labAreaId: ctx.areaB.id,
      ...overrides,
    });
  }

  async function createDevice(overrides: Record<string, unknown> = {}): Promise<Json> {
    const res = await api(tokens['admin'], 'POST', '/api/v1/devices', {
      name: `${PREFIX}设备-${SUFFIX}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'MOBILE_ROBOT',
      labAreaId: ctx.areaA.id,
      model: 'Hardening-Bot',
      ...overrides,
    });
    expect(res.status, `create device: ${JSON.stringify(res.body?.error ?? {})}`).toBe(201);
    state.deviceIds.push(res.body.data.id);
    return res.body.data;
  }

  async function act(token: string, appId: string, action: string, note?: string) {
    return api(token, 'POST', `/api/v1/experiment-applications/${appId}/actions`, {
      action,
      ...(note !== undefined ? { note } : {}),
    });
  }

  async function auditActions(entityId: string, entityType = 'ExperimentApplication'): Promise<string[]> {
    const rows = await rawPrisma.auditLog.findMany({ where: { entityType, entityId }, select: { action: true } });
    return rows.map((row) => row.action);
  }

  interface Prepared {
    appId: string;
    appCode: string;
    runId: string;
    deviceId: string;
    deviceCode: string;
    dispatchTaskNo: string;
    dispatchKey: string;
  }

  /**
   * 创建一台 AVAILABLE 移动机器人 + 申请 → 排期 → 开工（首步派发到该设备、占用并建预约）。
   * 为保证「新建设备是 A 区唯一可用移动机器人」：先把此前用例遗留的测试移动机器人（AVAILABLE）置为 MAINTENANCE，
   * 这样首步派发、以及后续「无可用设备」场景都可确定复现；遗留设备由 afterAll 清理。
   */
  async function prepareRunningApp(label = '加固'): Promise<Prepared> {
    const device = await createDevice();
    await rawPrisma.device.updateMany({
      where: {
        name: { startsWith: PREFIX },
        labAreaId: ctx.areaA.id,
        type: 'MOBILE_ROBOT',
        status: 'AVAILABLE',
        id: { not: device.id },
      },
      data: { status: 'MAINTENANCE', dispatchBlocked: true, blockReason: 'MAINTENANCE' },
    });
    const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}${label}-${SUFFIX}-${Math.random().toString(36).slice(2, 6)}` });
    expect((await act(tokens['operator']!, created.id, 'SCHEDULE')).status).toBe(200);
    const started = await act(tokens['operator']!, created.id, 'START');
    expect(started.status, `start ${JSON.stringify(started.body?.error ?? {})}`).toBe(200);
    const run = await rawPrisma.experimentRun.findUnique({ where: { applicationId: created.id } });
    expect(run).toBeTruthy();
    const task = await rawPrisma.dispatchTask.findFirst({
      where: { runId: run!.id, action: 'DISPATCH' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(task).toBeTruthy();
    expect(task!.deviceId, 'START 应派发到新建的 AVAILABLE 移动机器人').toBe(device.id);
    expect(task!.status).toBe('DISPATCHED');
    return {
      appId: created.id,
      appCode: created.code,
      runId: run!.id,
      deviceId: device.id,
      deviceCode: device.code,
      dispatchTaskNo: task!.taskNo,
      dispatchKey: task!.dispatchKey!,
    };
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
      tokens[username] = await loginAs(username, password);
    }
    const lookups = (await api(tokens['operator'], 'GET', '/api/v1/lookups')).body.data;
    const tpl1 = lookups.templates.find((t: Json) => t.code === 'TPL-001');
    const tpl2 = lookups.templates.find((t: Json) => t.code === 'TPL-002');
    ctx = {
      areaA: lookups.labAreas.find((a: Json) => a.code === 'AREA-A'),
      areaB: lookups.labAreas.find((a: Json) => a.code === 'AREA-B'),
      tpl1,
      tpl2,
      fv12: tpl1.flowVersions.find((f: Json) => f.version === '1.2'),
      fv3: tpl2.flowVersions.find((f: Json) => f.version === '1.1'),
      alg1: lookups.algorithms.find((a: Json) => a.name === '抓取策略' && a.version === '1.2.0'),
      smp1: lookups.samples.find((s: Json) => s.code === 'SMP-001'),
      smp4: lookups.samples.find((s: Json) => s.code === 'SMP-004'),
      deviceIds: Object.fromEntries(
        (await rawPrisma.device.findMany({ select: { id: true, code: true } })).map((d) => [d.code, d.id]),
      ),
      appIds: Object.fromEntries(
        (await rawPrisma.experimentApplication.findMany({ select: { id: true, code: true } })).map((a) => [a.code, a.id]),
      ),
    };
    // 记录种子告警快照（ALT-03 用例会临时操作种子告警并在用例后/afterAll 恢复）
    const seedAlerts = await rawPrisma.alertRecord.findMany({ orderBy: { code: 'asc' } });
    for (const alert of seedAlerts) {
      seedAlertIds.push(alert.id);
      seedAlertSnapshots.set(alert.id, {
        status: alert.status,
        resolvedAt: alert.resolvedAt,
        resolvedById: alert.resolvedById,
        resolvedByName: alert.resolvedByName,
        resolutionNote: alert.resolutionNote,
        closedAt: alert.closedAt,
        closedById: alert.closedById,
        closedByName: alert.closedByName,
        closeNote: alert.closeNote,
        updatedAt: alert.updatedAt,
      });
    }
  });

  afterAll(async () => {
    const safe = async (label: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        console.warn(`[hardening] 清理 ${label} 失败（非致命）：`, error instanceof Error ? error.message : String(error));
      }
    };
    const apps = state.applicationIds;
    const devices = state.deviceIds;
    const algorithms = state.algorithmIds;
    const alerts = state.alertIds;

    // 兜底：恢复种子告警/角色（即使 ALT-03、CR-14 用例中途失败），并删除本套件对种子告警新增的审计
    await safe('恢复种子告警与角色状态', async () => {
      await rawPrisma.role.updateMany({ where: { code: 'MANAGER' }, data: { status: 'ACTIVE' } });
      for (const id of seedAlertIds) {
        const snap = seedAlertSnapshots.get(id);
        if (snap) await rawPrisma.alertRecord.update({ where: { id }, data: { ...snap } });
      }
      if (seedAlertIds.length > 0) {
        await rawPrisma.auditLog.deleteMany({
          where: { entityType: 'AlertRecord', entityId: { in: seedAlertIds }, createdAt: { gte: SUITE_STARTED_AT } },
        });
      }
    });

    let derivedAlertIds: string[] = [];
    let runNos: string[] = [];
    await safe('查询测试告警/运行', async () => {
      if (apps.length === 0) return;
      const [a, r] = await Promise.all([
        rawPrisma.alertRecord.findMany({ where: { applicationId: { in: apps } }, select: { id: true } }),
        rawPrisma.experimentRun.findMany({ where: { applicationId: { in: apps } }, select: { runNo: true } }),
      ]);
      derivedAlertIds = a.map((x) => x.id);
      runNos = r.map((x) => x.runNo);
    });

    await safe('释放资源', async () => {
      if (apps.length === 0) return;
      const held = await rawPrisma.device.findMany({ where: { currentApplicationId: { in: apps } } });
      for (const device of held) {
        await rawPrisma.device.update({
          where: { id: device.id },
          data: { currentApplicationId: null, status: 'AVAILABLE', dispatchBlocked: false, blockReason: null },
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
      const allAlertIds = [...new Set([...derivedAlertIds, ...alerts])];
      const or = [
        ...(apps.length ? [{ entityType: 'ExperimentApplication', entityId: { in: apps } }] : []),
        ...(devices.length ? [{ entityType: 'Device', entityId: { in: devices } }] : []),
        ...(algorithms.length ? [{ entityType: 'AlgorithmVersion', entityId: { in: algorithms } }] : []),
        ...(allAlertIds.length ? [{ entityType: 'AlertRecord', entityId: { in: allAlertIds } }] : []),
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

    await safe('清理去重测试告警', async () => {
      if (alerts.length === 0) return;
      await rawPrisma.alertRecord.deleteMany({ where: { id: { in: alerts } } });
    });

    await safe('清理生成的报告文件', async () => {
      for (const runNo of runNos) {
        await rm(path.join(env.STORAGE_DIR, 'reports', `report-${runNo}.md`), { force: true });
      }
    });

    await safe('清理测试设备', async () => {
      if (devices.length === 0) return;
      await rawPrisma.maintenanceRecord.deleteMany({ where: { resourceType: 'DEVICE', resourceId: { in: devices } } });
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
  describe('CR-18 CSRF 纵深（Cookie 会话写请求 Origin 白名单；CR-27：CORS_ORIGIN 含 localhost/127.0.0.1:3000）', () => {
    const allowedOrigins = env.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    const evilOrigin = 'http://evil.example';
    const validBody = () => ({
      name: `${PREFIX}CSRF-${SUFFIX}-${Math.random().toString(36).slice(2, 6)}`,
      templateId: ctx.tpl1.id,
      flowVersionId: ctx.fv12.id,
      algorithmVersionId: ctx.alg1.id,
      sampleId: ctx.smp1.id,
      labAreaId: ctx.areaA.id,
      priority: 'P2',
    });

    it('登录：Origin 不在白名单 → 403（不发 Cookie）；白名单各 Origin（含 127.0.0.1:3000）/ 无 Origin → 200', async () => {
      expect(allowedOrigins.length).toBeGreaterThanOrEqual(1);
      const evil = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'operator', password: 'Operator@12345' },
        headers: { origin: evilOrigin },
      });
      expect(evil.statusCode).toBe(403);
      expect(evil.json().error.code).toBe('FORBIDDEN');
      const setCookie = evil.headers['set-cookie'];
      expect(String(setCookie ?? '')).not.toContain('lab_session=');

      // CR-27：CORS_ORIGIN 各项均放行（本地 .env 含 http://localhost:3000 与 http://127.0.0.1:3000）
      for (const origin of allowedOrigins) {
        const good = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username: 'operator', password: 'Operator@12345' },
          headers: { origin },
        });
        expect(good.statusCode, `login Origin ${origin}`).toBe(200);
      }

      const noOrigin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'operator', password: 'Operator@12345' },
      });
      expect(noOrigin.statusCode).toBe(200);
    });

    it('Cookie 写请求：恶意 Origin → 403（不落库）；白名单 Origin / 无 Origin / Bearer 均放行', async () => {
      // Cookie 会话 + 恶意 Origin → 403，且不创建申请
      const before = await rawPrisma.experimentApplication.count();
      const evil = await app.inject({
        method: 'POST',
        url: '/api/v1/experiment-applications',
        payload: validBody(),
        headers: { cookie: `lab_session=${tokens['experimenter']}`, origin: evilOrigin },
      });
      expect(evil.statusCode).toBe(403);
      expect(evil.json().error.code).toBe('FORBIDDEN');
      expect(await rawPrisma.experimentApplication.count()).toBe(before);

      // Cookie 会话 + 白名单各 Origin → 201
      for (const origin of allowedOrigins) {
        const good = await app.inject({
          method: 'POST',
          url: '/api/v1/experiment-applications',
          payload: validBody(),
          headers: {
            cookie: `lab_session=${tokens['experimenter']}; lab_csrf=${csrfTokens['experimenter']}`,
            origin,
            'x-csrf-token': csrfTokens['experimenter']!,
          },
        });
        expect(good.statusCode, `create Origin ${origin}`).toBe(201);
        state.applicationIds.push(good.json().data.id);
      }

      // Cookie 会话 + 无 Origin（curl/脚本）→ 201
      const noOrigin = await app.inject({
        method: 'POST',
        url: '/api/v1/experiment-applications',
        payload: validBody(),
        headers: {
          cookie: `lab_session=${tokens['experimenter']}; lab_csrf=${csrfTokens['experimenter']}`,
          'x-csrf-token': csrfTokens['experimenter']!,
        },
      });
      expect(noOrigin.statusCode).toBe(201);
      state.applicationIds.push(noOrigin.json().data.id);

      // Bearer 请求 + 恶意 Origin → 放行（非浏览器自动凭据，不构成 CSRF）→ 201
      const bearer = await app.inject({
        method: 'POST',
        url: '/api/v1/experiment-applications',
        payload: validBody(),
        headers: { authorization: `Bearer ${tokens['experimenter']}`, origin: evilOrigin },
      });
      expect(bearer.statusCode).toBe(201);
      state.applicationIds.push(bearer.json().data.id);

      // 写请求（PATCH）同样受保护：恶意 Origin 的 Cookie 请求在进入 handler 前即 403（即使目标不存在）
      const patchEvil = await app.inject({
        method: 'PATCH',
        url: `/api/v1/alerts/00000000-0000-4000-8000-000000000000`,
        payload: { status: 'IN_PROGRESS' },
        headers: { cookie: `lab_session=${tokens['operator']}`, origin: evilOrigin },
      });
      expect(patchEvil.statusCode).toBe(403);
      expect(patchEvil.json().error.code).toBe('FORBIDDEN');

      // 读请求不受 Origin 限制（GET /health）
      const read = await api(null, 'GET', '/health', undefined, { origin: evilOrigin });
      expect(read.status).toBe(200);
    });
  });

  /* ====================================================================== */
  describe('CR-01 并发控制（行锁 + 有限重试；恰一个成功、其余 409、无 500/死锁）', () => {
    it('双 INTERRUPT：恰一个 200、一个 409；仅 1 条中断、1 条告警、1 条审计；设备阻断且占用保留', async () => {
      const p = await prepareRunningApp('双中断');
      const [r1, r2] = await Promise.all([
        act(tokens['field']!, p.appId, 'INTERRUPT', '并发中断 A：设备反馈超时'),
        act(tokens['field']!, p.appId, 'INTERRUPT', '并发中断 B：设备反馈超时'),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      const loser = r1.status === 409 ? r1 : r2;
      expect(loser.body.error.code).toBe('CONFLICT');

      const appRow = await rawPrisma.experimentApplication.findUnique({ where: { id: p.appId } });
      expect(appRow?.status).toBe('INTERRUPTED');
      expect(await rawPrisma.interruptionRecord.count({ where: { runId: p.runId } })).toBe(1);
      expect(await rawPrisma.alertRecord.count({ where: { applicationId: p.appId } })).toBe(1);
      expect(await rawPrisma.alertRecord.count({ where: { applicationId: p.appId, dedupeKey: `EXPERIMENT:${p.appCode}:INTERRUPTED` } })).toBe(1);
      expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: 'WAITING_CONFIRM' } })).toBe(1);

      const device = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(device?.dispatchBlocked).toBe(true);
      expect(device?.blockReason).toBe('INTERRUPTED');
      expect(device?.currentApplicationId).toBe(p.appId);
      expect(device?.status).toBe('OCCUPIED');

      const audits = await auditActions(p.appId);
      expect(audits.filter((a) => a === 'experiment.interrupt')).toHaveLength(1);
      expect(audits.filter((a) => a === 'experiment.start')).toHaveLength(1);
    });

    it('双 SCHEDULE / 双 START：各自恰一个成功；仅 1 个运行、5 个步骤、1 条首步派发、审计各 1 次', async () => {
      const created = await createApp(tokens['experimenter']!, { name: `${PREFIX}双排期开工-${SUFFIX}` });
      const [s1, s2] = await Promise.all([
        act(tokens['operator']!, created.id, 'SCHEDULE', '并发排期 A'),
        act(tokens['operator']!, created.id, 'SCHEDULE', '并发排期 B'),
      ]);
      expect([s1.status, s2.status].sort((a, b) => a - b)).toEqual([200, 409]);
      const appAfterSchedule = await rawPrisma.experimentApplication.findUnique({ where: { id: created.id } });
      expect(appAfterSchedule?.status).toBe('SCHEDULED');
      expect(await rawPrisma.experimentRun.count({ where: { applicationId: created.id } })).toBe(0);

      const [t1, t2] = await Promise.all([
        act(tokens['operator']!, created.id, 'START', '并发开工 A'),
        act(tokens['operator']!, created.id, 'START', '并发开工 B'),
      ]);
      expect([t1.status, t2.status].sort((a, b) => a - b)).toEqual([200, 409]);

      const appRow = await rawPrisma.experimentApplication.findUnique({ where: { id: created.id } });
      expect(appRow?.status).toBe('RUNNING');
      const runs = await rawPrisma.experimentRun.findMany({ where: { applicationId: created.id } });
      expect(runs).toHaveLength(1);
      expect(await rawPrisma.stepRecord.count({ where: { runId: runs[0]!.id } })).toBe(5);
      expect(await rawPrisma.dispatchTask.count({ where: { runId: runs[0]!.id } })).toBe(1);
      const audits = await auditActions(created.id);
      expect(audits.filter((a) => a === 'experiment.schedule')).toHaveLength(1);
      expect(audits.filter((a) => a === 'experiment.start')).toHaveLength(1);
    });

    it('RESUME ∥ FAIL（两轮）：恰一个成功；最终状态与中断/告警/派发/设备/预约/审计自洽，无 500', async () => {
      const outcomes: string[] = [];
      for (let round = 0; round < 2; round += 1) {
        const p = await prepareRunningApp(`恢复异常竞态${round}`);
        const interrupted = await act(tokens['field']!, p.appId, 'INTERRUPT', '现场急停触发安全联锁，等待核实');
        expect(interrupted.status).toBe(200);
        // 中断后设备被阻断、预约 HELD
        const devInterrupted = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
        expect(devInterrupted?.dispatchBlocked).toBe(true);
        expect(
          await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, resourceType: 'DEVICE', status: 'HELD' } }),
        ).toBe(1);

        const [resumeRes, failRes] = await Promise.all([
          act(tokens['field']!, p.appId, 'RESUME', '并发恢复：现场核实可继续'),
          act(tokens['field']!, p.appId, 'FAIL', '并发异常结束：现场核实不可继续'),
        ]);
        expect([resumeRes.status, failRes.status].sort((a, b) => a - b)).toEqual([200, 409]);
        expect(resumeRes.status).not.toBe(500);
        expect(failRes.status).not.toBe(500);

        const appRow = await rawPrisma.experimentApplication.findUnique({ where: { id: p.appId } });
        const run = await rawPrisma.experimentRun.findUnique({ where: { id: p.runId } });
        const device = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
        const interruptions = await rawPrisma.interruptionRecord.findMany({ where: { runId: p.runId } });
        const alerts = await rawPrisma.alertRecord.findMany({ where: { applicationId: p.appId } });
        const tasks = await rawPrisma.dispatchTask.findMany({ where: { runId: p.runId } });
        const reservations = await rawPrisma.resourceReservation.findMany({ where: { applicationId: p.appId } });
        const audits = await auditActions(p.appId);
        const resumeAudits = audits.filter((a) => a === 'experiment.resume').length;
        const failAudits = audits.filter((a) => a === 'experiment.fail').length;

        expect(appRow?.status === 'RUNNING' || appRow?.status === 'FAILED').toBe(true);
        expect(run?.status).toBe(appRow?.status);
        // 中断均已解决、告警均不再 OPEN/IN_PROGRESS（自动解决保留系统原因）
        expect(interruptions.length).toBe(1);
        expect(interruptions.every((i) => i.status === 'RESOLVED')).toBe(true);
        expect(alerts.every((a) => ['RESOLVED', 'CLOSED'].includes(a.status))).toBe(true);
        expect(alerts.length).toBeGreaterThanOrEqual(1);
        if (alerts.some((a) => a.resolvedAt !== null)) {
          expect(alerts.filter((a) => a.resolvedAt !== null).every((a) => a.resolvedByName === '系统自动')).toBe(true);
        }
        expect(resumeAudits + failAudits).toBe(1);

        if (appRow?.status === 'RUNNING') {
          outcomes.push('RESUME');
          expect(resumeAudits).toBe(1);
          expect(failAudits).toBe(0);
          // 旧派发 STOPPED + 新派发 DISPATCHED → 单活跃派发；设备仍占用且已解除阻断；预约恢复 ACTIVE
          const activeDispatches = tasks.filter((t) => t.action === 'DISPATCH' && ['PENDING', 'DISPATCHED', 'RUNNING'].includes(t.status));
          expect(activeDispatches).toHaveLength(1);
          expect(activeDispatches[0]!.status).toBe('DISPATCHED');
          expect(activeDispatches[0]!.deviceId).toBe(p.deviceId);
          expect(activeDispatches[0]!.attemptNo).toBe(2);
          expect(activeDispatches[0]!.previousDispatchKey).toBe(p.dispatchKey);
          expect(tasks.filter((t) => t.action === 'DISPATCH' && t.status === 'STOPPED')).toHaveLength(1);
          expect(device?.status).toBe('OCCUPIED');
          expect(device?.currentApplicationId).toBe(p.appId);
          expect(device?.dispatchBlocked).toBe(false);
          expect(reservations.filter((r) => r.status === 'ACTIVE')).toHaveLength(1);
          expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: 'RUNNING' } })).toBe(1);
          const resumeAudit = await rawPrisma.auditLog.findFirst({
            where: { entityType: 'ExperimentApplication', entityId: p.appId, action: 'experiment.resume' },
          });
          expect((resumeAudit?.details as Json).attemptNo).toBe(2);
        } else {
          outcomes.push('FAIL');
          expect(failAudits).toBe(1);
          expect(resumeAudits).toBe(0);
          expect(run?.status).toBe('FAILED');
          expect(tasks.every((t) => t.status === 'STOPPED')).toBe(true);
          expect(device?.status).toBe('AVAILABLE');
          expect(device?.currentApplicationId).toBeNull();
          expect(device?.dispatchBlocked).toBe(false);
          expect(device?.blockReason).toBeNull();
          expect(reservations.every((r) => r.status === 'RELEASED')).toBe(true);
          expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: 'FAILED' } })).toBe(1);
          expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: 'CANCELLED' } })).toBeGreaterThanOrEqual(1);
        }
        // 无论谁胜出，都不应出现冲突残留：同一申请只保留 1 条中断、至多 1 条活跃告警
        expect(await rawPrisma.alertRecord.count({ where: { applicationId: p.appId, status: { in: ['OPEN', 'IN_PROGRESS'] } } })).toBe(0);
        expect(await rawPrisma.dispatchTask.count({ where: { runId: p.runId, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } } })).toBeLessThanOrEqual(1);
      }
      // 两轮至少覆盖一种胜出路径；若均为 FAIL 或均为 RESUME 也允许（由数据库行锁决定先后）
      expect(outcomes).toHaveLength(2);
    });

    it('双 REQUEST_CANCEL：恰一个成功；仅 1 条取消中断/告警/STOP 任务/审计；现场确认后释放设备与预约、告警自动解决', async () => {
      const p = await prepareRunningApp('双取消');
      const [c1, c2] = await Promise.all([
        act(tokens['experimenter']!, p.appId, 'REQUEST_CANCEL', '并发取消 A：计划调整'),
        act(tokens['operator']!, p.appId, 'REQUEST_CANCEL', '并发取消 B：计划调整'),
      ]);
      expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([200, 409]);
      const appRow = await rawPrisma.experimentApplication.findUnique({ where: { id: p.appId } });
      expect(appRow?.status).toBe('CANCELLING');
      expect(appRow?.cancelType).toBe('REQUESTED');
      const ints = await rawPrisma.interruptionRecord.findMany({ where: { runId: p.runId } });
      expect(ints).toHaveLength(1);
      expect(ints[0]!.type).toBe('CANCEL_PENDING');
      const alerts = await rawPrisma.alertRecord.findMany({ where: { applicationId: p.appId } });
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.dedupeKey).toBe(`EXPERIMENT:${p.appCode}:CANCEL_PENDING`);
      const stopTasks = await rawPrisma.dispatchTask.findMany({ where: { runId: p.runId, action: 'STOP' } });
      expect(stopTasks).toHaveLength(1);
      expect(stopTasks[0]!.deviceId).toBe(p.deviceId);
      expect(stopTasks[0]!.status).toBe('DISPATCHED');
      expect(stopTasks[0]!.stopConfirm).toBe('UNCONFIRMED');
      // 保留占用：设备仍 OCCUPIED、预约 HELD、原派发未 STOPPED 但带停止请求
      const devHeld = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(devHeld?.status).toBe('OCCUPIED');
      expect(devHeld?.currentApplicationId).toBe(p.appId);
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, status: 'HELD' } })).toBe(1);
      const dispatchTasks = await rawPrisma.dispatchTask.findMany({ where: { runId: p.runId, action: 'DISPATCH' } });
      expect(dispatchTasks.every((t) => t.stopRequestedAt !== null && t.stopReason === 'CANCEL')).toBe(true);
      expect(dispatchTasks.every((t) => t.status !== 'STOPPED')).toBe(true);
      expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: 'WAITING_CONFIRM' } })).toBe(1);
      expect(await rawPrisma.queueEntry.count({ where: { applicationId: p.appId, status: 'CANCELLED' } })).toBe(1);
      const audits = await auditActions(p.appId);
      expect(audits.filter((a) => a === 'experiment.request_cancel')).toHaveLength(1);

      // 现场确认取消（A 区，FIELD 有权限）→ 释放设备/预约，告警自动解决
      const confirm = await act(tokens['field']!, p.appId, 'CONFIRM_CANCEL', '现场已停止，确认取消');
      expect(confirm.status).toBe(200);
      expect(confirm.body.data.status).toBe('CANCELLED');
      const device = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(device?.status).toBe('AVAILABLE');
      expect(device?.currentApplicationId).toBeNull();
      expect(device?.dispatchBlocked).toBe(false);
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, status: 'RELEASED' } })).toBe(1);
      expect(await rawPrisma.dispatchTask.count({ where: { runId: p.runId, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } } })).toBe(0);
      expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: { in: ['RUNNING', 'WAITING_CONFIRM', 'PENDING'] } } })).toBe(0);
      const alertAfter = await rawPrisma.alertRecord.findUnique({ where: { id: alerts[0]!.id } });
      expect(alertAfter?.status).toBe('RESOLVED');
      expect(alertAfter?.resolvedByName).toBe('系统自动');
      expect(alertAfter?.resolutionNote).toContain('系统自动解决');
      const confirmAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: p.appId, action: 'experiment.confirm_cancel' },
      });
      expect(confirmAudit).toBeTruthy();
      expect((confirmAudit?.details as Json).releasedDevices).toContain(p.deviceCode);
      expect(confirmAudit?.summary).toContain('确认取消');
      // 种子资源未被误释放（AMR-01/ST-A1/SR-A1 仍属种子 A 区 RUNNING 申请 EXP-20261222-0002）
      const seedAppA = ctx.appIds['EXP-20261222-0002'];
      const amr01 = await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['AMR-01'] } });
      expect(amr01?.currentApplicationId).toBe(seedAppA);
      expect(await rawPrisma.station.count({ where: { currentApplicationId: seedAppA } })).toBeGreaterThanOrEqual(1);
      expect(await rawPrisma.sharedRegion.count({ where: { currentApplicationId: seedAppA } })).toBeGreaterThanOrEqual(1);
    });

    it('APPROVE ∥ REJECT（同一算法版本）：恰一个成功；状态与审计唯一；无 500', async () => {
      const name = `${PREFIX}并发审批算法-${SUFFIX}`;
      const created = await api(tokens['researcher'], 'POST', '/api/v1/algorithm-versions', {
        name,
        version: '1.0.0',
        framework: 'PyTorch 2.4',
        description: '并发审批测试',
        evaluationBasis: '离线评测 100 例',
        approvalScope: '全部实验区',
      });
      expect(created.status).toBe(201);
      const id = created.body.data.id;
      state.algorithmIds.push(id);

      const [a, r] = await Promise.all([
        api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${id}/review`, {
          decision: 'APPROVE',
          comment: '同意上线',
          approvalScope: '全部实验区',
        }),
        api(tokens['operator'], 'POST', `/api/v1/algorithm-versions/${id}/review`, {
          decision: 'REJECT',
          comment: '补充材料后再提交',
        }),
      ]);
      expect([a.status, r.status].sort((x, y) => x - y)).toEqual([200, 409]);
      expect(a.status).not.toBe(500);
      expect(r.status).not.toBe(500);

      const row = await rawPrisma.algorithmVersion.findUnique({ where: { id } });
      expect(['APPROVED', 'RETIRED']).toContain(row?.status);
      const audits = await auditActions(id, 'AlgorithmVersion');
      const approveCount = audits.filter((x) => x === 'algorithm.approve').length;
      const rejectCount = audits.filter((x) => x === 'algorithm.reject').length;
      expect(approveCount + rejectCount).toBe(1);
      if (row?.status === 'APPROVED') {
        expect(approveCount).toBe(1);
        expect(row.approvedById).toBeTruthy();
        expect(row.approvedAt).toBeTruthy();
        expect(row.reviewComment).toContain('同意上线');
      } else {
        expect(rejectCount).toBe(1);
        expect(row?.approvedById).toBeNull();
        expect(row?.approvedAt).toBeNull();
        expect(row?.description).toContain('【审核驳回】');
        expect(row?.reviewComment).toContain('补充材料');
      }
    });
  });

  /* ====================================================================== */
  describe('CR-02/03/04 派发、占用保护、RESUME 新派发与资源释放', () => {
    it('START 派发到可用设备并占用+预约；活跃占用期间设备 PATCH 受保护；第二申请无可用设备 → PENDING 不绑占用/失联设备', async () => {
      const p = await prepareRunningApp('派发占用');
      const run = await rawPrisma.experimentRun.findUnique({ where: { id: p.runId } });
      const steps = await rawPrisma.stepRecord.findMany({ where: { runId: p.runId }, orderBy: { order: 'asc' } });
      expect(steps[0]!.assignedDeviceId).toBe(p.deviceId);
      expect(steps[0]!.status).toBe('RUNNING');
      expect(steps.slice(1).every((s) => s.status === 'PENDING' && s.assignedDeviceId === null)).toBe(true);

      const device = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(device?.status).toBe('OCCUPIED');
      expect(device?.currentApplicationId).toBe(p.appId);
      expect(device?.dispatchBlocked).toBe(false);
      // 预约与种子口径一致（应用/run/DEVICE/ACTIVE/起止窗口）
      const reservations = await rawPrisma.resourceReservation.findMany({ where: { applicationId: p.appId } });
      expect(reservations).toHaveLength(1);
      const resv = reservations[0]!;
      expect(resv.resourceType).toBe('DEVICE');
      expect(resv.resourceId).toBe(p.deviceId);
      expect(resv.runId).toBe(p.runId);
      expect(resv.status).toBe('ACTIVE');
      expect(resv.source).toBe('PLATFORM');
      expect(resv.reservedFrom.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
      expect(resv.reservedTo.getTime()).toBeGreaterThan(resv.reservedFrom.getTime());
      expect(resv.code).toMatch(/^RSV-\d{8}-\d{4}$/);
      // B-06：START 离开排队阶段，活动队列项收敛为 CANCELLED（不再参与调度队列）。
      expect(await rawPrisma.queueEntry.count({ where: { applicationId: p.appId, status: 'CANCELLED' } })).toBeGreaterThanOrEqual(1);
      expect(
        await rawPrisma.queueEntry.count({ where: { applicationId: p.appId, status: { in: ['WAITING', 'SCHEDULED'] } } }),
      ).toBe(0);
      // 审计 start 记录设备与预约
      const startAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: p.appId, action: 'experiment.start' },
      });
      expect((startAudit?.details as Json).deviceCode).toBe(p.deviceCode);
      expect((startAudit?.details as Json).reservationCodes).toContain(resv.code);

      // 活跃占用期间：改状态/实验区/类型 → 409；改名称 → 200 且不影响占用；手动置 OCCUPIED → 400
      for (const status of ['AVAILABLE', 'MAINTENANCE', 'DISABLED']) {
        const res = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${p.deviceId}`, { status });
        expect(res.status, `占用设备 → ${status}`).toBe(409);
        expect(res.body.error.message).toMatch(/中断|结束|取消/);
      }
      expect((await api(tokens['admin'], 'PATCH', `/api/v1/devices/${p.deviceId}`, { labAreaId: ctx.areaB.id })).status).toBe(409);
      expect((await api(tokens['admin'], 'PATCH', `/api/v1/devices/${p.deviceId}`, { type: 'CAMERA' })).status).toBe(409);
      expect((await api(tokens['admin'], 'PATCH', `/api/v1/devices/${p.deviceId}`, { status: 'OCCUPIED' })).status).toBe(400);
      const renamed = await api(tokens['admin'], 'PATCH', `/api/v1/devices/${p.deviceId}`, { name: `${PREFIX}占用中更名-${SUFFIX}` });
      expect(renamed.status).toBe(200);
      expect(renamed.body.data.name).toBe(`${PREFIX}占用中更名-${SUFFIX}`);
      expect(renamed.body.data.status).toBe('OCCUPIED');
      expect(renamed.body.data.currentApplicationId ?? p.appId).toBeTruthy();

      // 第二申请：A 区已无可用移动机器人（我们的设备被占、AMR-01 占用、AMR-02 失联）→ 不派发
      const created2 = await createApp(tokens['experimenter']!, { name: `${PREFIX}无设备待派发-${SUFFIX}` });
      expect((await act(tokens['operator']!, created2.id, 'SCHEDULE')).status).toBe(200);
      const started2 = await act(tokens['operator']!, created2.id, 'START');
      expect(started2.status).toBe(200);
      expect(started2.body.data.status).toBe('RUNNING');
      const run2 = await rawPrisma.experimentRun.findUnique({ where: { applicationId: created2.id } });
      const task2 = await rawPrisma.dispatchTask.findFirst({ where: { runId: run2!.id, action: 'DISPATCH' } });
      expect(task2).toBeTruthy();
      expect(task2!.status).toBe('PENDING');
      expect(task2!.deviceId).toBeNull();
      expect(task2!.deviceName).toBeNull();
      expect(task2!.waitReasonCode).toBe('NO_AVAILABLE_DEVICE');
      expect(task2!.waitReasonDetail).toContain('送料');
      expect(task2!.dispatchedAt).toBeNull();
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: created2.id } })).toBe(0);
      expect(await rawPrisma.stepRecord.count({ where: { runId: run2!.id, assignedDeviceId: { not: null } } })).toBe(0);
      // 未绑定占用/失联/维护/停用设备
      const amr01 = await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['AMR-01'] } });
      const amr02 = await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['AMR-02'] } });
      expect(amr01?.currentApplicationId).not.toBe(created2.id);
      expect(amr02?.currentApplicationId).not.toBe(created2.id);
      expect(amr02?.dispatchBlocked).toBe(true);
      const app2 = await rawPrisma.experimentApplication.findUnique({ where: { id: created2.id } });
      expect(app2?.waitReasonCode).toBe('NO_AVAILABLE_DEVICE');

      // 第二申请申请取消（无设备）→ 取消告警 + STOP 任务 PENDING；确认取消释放（不误释放他人资源）
      const req = await act(tokens['experimenter']!, created2.id, 'REQUEST_CANCEL', '不再需要');
      expect(req.status).toBe(200);
      const stopTask2 = await rawPrisma.dispatchTask.findFirst({ where: { runId: run2!.id, action: 'STOP' } });
      expect(stopTask2).toBeTruthy();
      expect(stopTask2!.deviceId).toBeNull();
      expect(stopTask2!.status).toBe('PENDING');
      const confirm2 = await act(tokens['field']!, created2.id, 'CONFIRM_CANCEL', '现场无设备，确认取消');
      expect(confirm2.status).toBe(200);
      expect(confirm2.body.data.status).toBe('CANCELLED');
      expect(await rawPrisma.dispatchTask.count({ where: { runId: run2!.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } } })).toBe(0);
      // 原设备仍属于第一申请（未误释放）
      const deviceAfter = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(deviceAfter?.currentApplicationId).toBe(p.appId);
      expect(deviceAfter?.status).toBe('OCCUPIED');
    });

    it('INTERRUPT 阻断占用设备（INTERRUPTED）→ RESUME 解除并复用设备（旧派发 STOPPED、attempt+1、previousDispatchKey、预约 HELD→ACTIVE）→ 再中断 FAIL 释放资源', async () => {
      const p = await prepareRunningApp('中断恢复释放');
      // 中断：设备阻断、预约 HELD、步骤 WAITING_CONFIRM、告警 CRITICAL（安全联锁）
      const interrupted = await act(tokens['field']!, p.appId, 'INTERRUPT', '现场急停触发安全联锁，等待核实');
      expect(interrupted.status).toBe(200);
      const devBlocked = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(devBlocked?.dispatchBlocked).toBe(true);
      expect(devBlocked?.blockReason).toBe('INTERRUPTED');
      expect(devBlocked?.currentApplicationId).toBe(p.appId);
      expect(devBlocked?.status).toBe('OCCUPIED');
      expect(
        await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, status: 'HELD' } }),
      ).toBe(1);
      const alert1 = await rawPrisma.alertRecord.findFirst({
        where: { applicationId: p.appId, dedupeKey: `EXPERIMENT:${p.appCode}:INTERRUPTED` },
      });
      expect(alert1).toBeTruthy();
      expect(alert1!.level).toBe('CRITICAL');
      expect(alert1!.status).toBe('OPEN');
      expect(alert1!.occurrenceCount).toBe(1);
      const int1 = await rawPrisma.interruptionRecord.findFirst({ where: { runId: p.runId } });
      expect(int1?.type).toBe('SAFETY_INTERLOCK');
      expect(int1?.status).toBe('PENDING_VERIFY');
      // 其它申请的同类设备（AMR-01）不受影响
      const amr01 = await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['AMR-01'] } });
      expect(amr01?.dispatchBlocked).toBe(false);

      // RESUME：解除阻断、复用设备、旧派发 STOPPED、新派发 attempt=2 且 previousDispatchKey 指向旧键、预约 HELD→ACTIVE
      const resumed = await act(tokens['field']!, p.appId, 'RESUME', '现场核实安全联锁已复位，可继续');
      expect(resumed.status).toBe(200);
      expect(resumed.body.data.status).toBe('RUNNING');
      const devResumed = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(devResumed?.dispatchBlocked).toBe(false);
      expect(devResumed?.blockReason).toBeNull();
      expect(devResumed?.currentApplicationId).toBe(p.appId);
      expect(devResumed?.status).toBe('OCCUPIED');
      expect(
        await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, status: 'ACTIVE' } }),
      ).toBe(1);
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId } })).toBe(1); // 复用设备不重复建预约

      const dispatchTasks = await rawPrisma.dispatchTask.findMany({
        where: { runId: p.runId, action: 'DISPATCH' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(dispatchTasks).toHaveLength(2);
      expect(dispatchTasks[0]!.taskNo).toBe(p.dispatchTaskNo);
      expect(dispatchTasks[0]!.status).toBe('STOPPED');
      expect(dispatchTasks[0]!.stopConfirm).toBe('CONFIRMED');
      expect(dispatchTasks[1]!.attemptNo).toBe(2);
      expect(dispatchTasks[1]!.status).toBe('DISPATCHED');
      expect(dispatchTasks[1]!.deviceId).toBe(p.deviceId);
      expect(dispatchTasks[1]!.dispatchKey).toMatch(/-a2$/);
      expect(dispatchTasks[1]!.previousDispatchKey).toBe(p.dispatchKey);
      expect(
        await rawPrisma.dispatchTask.count({
          where: { runId: p.runId, action: 'DISPATCH', status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
        }),
      ).toBe(1);
      const steps = await rawPrisma.stepRecord.findMany({ where: { runId: p.runId }, orderBy: { order: 'asc' } });
      expect(steps[0]!.assignedDeviceId).toBe(p.deviceId);
      expect(steps[0]!.status).toBe('RUNNING');
      // 告警自动解决（保留系统原因）；中断 RESOLVED；预约 ACTIVE；审计记录
      const alertAfterResume = await rawPrisma.alertRecord.findUnique({ where: { id: alert1!.id } });
      expect(alertAfterResume?.status).toBe('RESOLVED');
      expect(alertAfterResume?.resolvedByName).toBe('系统自动');
      expect(alertAfterResume?.resolvedById).toBeNull();
      expect(alertAfterResume?.resolutionNote).toContain('系统自动解决');
      expect(alertAfterResume?.resolutionNote).toContain('恢复执行');
      const intAfter = await rawPrisma.interruptionRecord.findUnique({ where: { id: int1!.id } });
      expect(intAfter?.status).toBe('RESOLVED');
      expect(intAfter?.resumeDecision).toBe('CONTINUE');
      const resumeAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: p.appId, action: 'experiment.resume' },
      });
      expect((resumeAudit?.details as Json).previousDispatchKey).toBe(p.dispatchKey);
      expect((resumeAudit?.details as Json).attemptNo).toBe(2);
      expect((resumeAudit?.details as Json).unblockedDevices).toContain(p.deviceCode);
      expect(resumeAudit?.summary).toContain('新建派发');
      expect(resumeAudit?.summary).toContain(p.deviceCode);

      // 再次中断（告警新建，因为旧告警已 RESOLVED）→ FAIL：释放设备/预约、任务 STOPPED、告警 RESOLVED、资源不误释放
      const interrupted2 = await act(tokens['field']!, p.appId, 'INTERRUPT', '现场核实样件滑落，无法继续');
      expect(interrupted2.status).toBe(200);
      const alertsOpen = await rawPrisma.alertRecord.findMany({
        where: { applicationId: p.appId, status: 'OPEN', dedupeKey: `EXPERIMENT:${p.appCode}:INTERRUPTED` },
      });
      expect(alertsOpen).toHaveLength(1);
      expect(alertsOpen[0]!.id).not.toBe(alert1!.id);

      const failed = await act(tokens['field']!, p.appId, 'FAIL', '样件滑落不可继续，异常结束');
      expect(failed.status).toBe(200);
      const devFailed = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(devFailed?.status).toBe('AVAILABLE');
      expect(devFailed?.currentApplicationId).toBeNull();
      expect(devFailed?.dispatchBlocked).toBe(false);
      expect(devFailed?.blockReason).toBeNull();
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, status: 'RELEASED' } })).toBe(1);
      expect(
        await rawPrisma.dispatchTask.count({ where: { runId: p.runId, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } } }),
      ).toBe(0);
      expect(await rawPrisma.stepRecord.count({ where: { runId: p.runId, status: 'RUNNING' } })).toBe(0);
      const alertsAfterFail = await rawPrisma.alertRecord.findMany({ where: { applicationId: p.appId } });
      expect(alertsAfterFail.every((a) => ['RESOLVED', 'CLOSED'].includes(a.status))).toBe(true);
      const failAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: p.appId, action: 'experiment.fail' },
      });
      expect((failAudit?.details as Json).releasedDevices).toContain(p.deviceCode);
      expect((failAudit?.details as Json).resolvedAlerts).toContain(alertsOpen[0]!.code);
      // CR-04：FAIL 终态收口队列（不得残留 SCHEDULED/WAITING）
      const queuesAfterFail = await rawPrisma.queueEntry.findMany({ where: { applicationId: p.appId } });
      expect(queuesAfterFail).toHaveLength(1);
      expect(queuesAfterFail[0]!.status).toBe('CANCELLED');
      expect(
        await rawPrisma.queueEntry.count({ where: { applicationId: p.appId, status: { in: ['SCHEDULED', 'WAITING'] } } }),
      ).toBe(0);
      // B-06：START 已将活动队列项收敛为 CANCELLED，终态动作不再重复关闭。
      expect((failAudit?.details as Json).closedQueueEntries).toBe(0);
      expect(failAudit?.summary).toContain('队列项收口 0 条');
      // 种子资源未受影响
      expect((await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['AMR-01'] } }))?.currentApplicationId).toBe(
        ctx.appIds['EXP-20261222-0002'],
      );
    });

    it('COMPLETE 释放占用设备与预约、生成报告，并保留强制完成审计；不影响其他申请资源', async () => {
      const p = await prepareRunningApp('完成释放');
      const completed = await act(tokens['operator']!, p.appId, 'COMPLETE', '步骤核对无误，确认完成');
      expect(completed.status).toBe(200);
      expect(completed.body.data.status).toBe('COMPLETED');
      const device = await rawPrisma.device.findUnique({ where: { id: p.deviceId } });
      expect(device?.status).toBe('AVAILABLE');
      expect(device?.currentApplicationId).toBeNull();
      expect(device?.dispatchBlocked).toBe(false);
      expect(await rawPrisma.resourceReservation.count({ where: { applicationId: p.appId, status: 'RELEASED' } })).toBe(1);
      const run = await rawPrisma.experimentRun.findUnique({ where: { id: p.runId } });
      expect(run?.status).toBe('COMPLETED');
      expect(run?.archiveStatus).toBe('COMPLETE');
      expect(run?.dataCompleteness).toBe(100);
      const report = await rawPrisma.experimentAsset.findFirst({ where: { runId: p.runId, assetType: 'RESULT' } });
      expect(report).toBeTruthy();
      expect(report?.fileName).toBe(`report-${run!.runNo}.md`);
      expect(report?.storageUri).toMatch(/^file:\/\//);
      // CR-25：按 STORAGE_DIR + reports/<fileName> 定位（不依赖绝对 storageUri）
      const content = await readFile(reportPathOf(report!.fileName!), 'utf8');
      expect(createHash('sha256').update(content, 'utf8').digest('hex')).toBe(report!.checksum);
      expect(report!.sizeBytes).toBe(Buffer.byteLength(content, 'utf8'));
      expect(content).toContain('强制完成说明');
      const completeAudit = await rawPrisma.auditLog.findFirst({
        where: { entityType: 'ExperimentApplication', entityId: p.appId, action: 'experiment.complete' },
      });
      const details = completeAudit?.details as Json;
      expect(details.releasedDevices).toContain(p.deviceCode);
      expect(details.forcedCompletedSteps).toHaveLength(5);
      expect(details.reportChecksum).toBe(report!.checksum);
      // CR-04：COMPLETE 终态收口队列（不得残留 SCHEDULED/WAITING）
      const queuesAfterComplete = await rawPrisma.queueEntry.findMany({ where: { applicationId: p.appId } });
      expect(queuesAfterComplete).toHaveLength(1);
      expect(queuesAfterComplete[0]!.status).toBe('CANCELLED');
      expect(
        await rawPrisma.queueEntry.count({ where: { applicationId: p.appId, status: { in: ['SCHEDULED', 'WAITING'] } } }),
      ).toBe(0);
      // B-06：START 已将活动队列项收敛为 CANCELLED，完成动作不再重复关闭。
      expect(details.closedQueueEntries).toBe(0);
      expect(completeAudit?.summary).toContain('队列项收口 0 条');
      // 种子运行申请的资源不被释放
      expect((await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['AMR-01'] } }))?.currentApplicationId).toBe(
        ctx.appIds['EXP-20261222-0002'],
      );
      expect((await rawPrisma.device.findUnique({ where: { id: ctx.deviceIds['CAM-02'] } }))?.currentApplicationId).toBe(
        ctx.appIds['EXP-20261222-0005'],
      );
    });
  });

  /* ====================================================================== */
  describe('CR-05 对象级授权（IDOR）与 FIELD 实验区范围', () => {
    it('EXPERIMENTER 仅见/仅读/仅取消本人申请；RESEARCHER 可读但不可取消他人；OPERATOR 可取消；FIELD 可确认取消（A 区）', async () => {
      const e1 = await createApp(tokens['experimenter']!, { name: `${PREFIX}IDOR-实验员-${SUFFIX}` });
      const e2 = await createApp(tokens['researcher']!, { name: `${PREFIX}IDOR-研发-${SUFFIX}` });

      // 列表：R1 仅本人
      const expList = await api(tokens['experimenter'], 'GET', '/api/v1/experiment-applications?page=1&pageSize=100');
      expect(expList.status).toBe(200);
      const expIds = expList.body.data.map((a: Json) => a.id);
      expect(expIds).toContain(e1.id);
      expect(expIds).not.toContain(e2.id);
      expect(expIds).not.toContain(ctx.appIds['EXP-20261222-0001']); // 种子中研发的申请
      expect(expList.body.data.every((a: Json) => a.applicant.name === '赵实验')).toBe(true);
      const expSearchOther = await api(tokens['experimenter'], 'GET', `/api/v1/experiment-applications?search=${e2.code}`);
      expect(expSearchOther.body.data).toHaveLength(0);
      expect(expSearchOther.body.meta.total).toBe(0);

      // 详情：R1 他人 → 403 统一文案；本人 200
      const readOther = await api(tokens['experimenter'], 'GET', `/api/v1/experiment-applications/${e2.id}`);
      expect(readOther.status).toBe(403);
      expect(readOther.body.error.code).toBe('FORBIDDEN');
      expect(readOther.body.error.message).toBe('无权访问该实验申请（仅可查看本人申请）');
      expect((await api(tokens['experimenter'], 'GET', `/api/v1/experiment-applications/${e1.id}`)).status).toBe(200);

      // 取消：R1 他人 → 403；R2 他人 → 403（仅本人/运营）；R2 本人 → 200
      const expCancelOther = await act(tokens['experimenter']!, e2.id, 'REQUEST_CANCEL', '越权取消');
      expect(expCancelOther.status).toBe(403);
      expect(expCancelOther.body.error.code).toBe('FORBIDDEN');
      expect((await rawPrisma.experimentApplication.findUnique({ where: { id: e2.id } }))?.status).toBe('PENDING');

      const resCancelOther = await act(tokens['researcher']!, e1.id, 'REQUEST_CANCEL', '越权取消');
      expect(resCancelOther.status).toBe(403);
      expect(resCancelOther.body.error.message).toBe('仅申请人本人或实验运营负责人可申请取消该实验');
      expect((await rawPrisma.experimentApplication.findUnique({ where: { id: e1.id } }))?.status).toBe('PENDING');

      // 研发可读取本人申请与非本人申请（单项目读范围）
      expect((await api(tokens['researcher'], 'GET', `/api/v1/experiment-applications/${e2.id}`)).status).toBe(200);
      expect((await api(tokens['researcher'], 'GET', `/api/v1/experiment-applications/${e1.id}`)).status).toBe(200);

      // 研发取消本人申请 → 200
      const resCancelOwn = await act(tokens['researcher']!, e2.id, 'REQUEST_CANCEL', '研发本人取消');
      expect(resCancelOwn.status).toBe(200);
      expect(resCancelOwn.body.data.status).toBe('CANCELLING');

      // 实验员取消本人申请（e1）→ 200；运营可确认他人申请取消（允许取消）→ 走 OPERATOR 路径
      const expCancelOwn = await act(tokens['experimenter']!, e1.id, 'REQUEST_CANCEL', '实验员本人取消');
      expect(expCancelOwn.status).toBe(200);
      const opConfirm = await act(tokens['operator']!, e1.id, 'CONFIRM_CANCEL');
      expect(opConfirm.status).toBe(403);
      const adminConfirm = await act(tokens['admin']!, e1.id, 'CONFIRM_CANCEL');
      expect(adminConfirm.status).toBe(403);
      const fieldConfirm = await act(tokens['field']!, e1.id, 'CONFIRM_CANCEL', '现场确认取消');
      expect(fieldConfirm.status).toBe(200);
      expect(fieldConfirm.body.data.status).toBe('CANCELLED');

      // OPERATOR 可对他人（实验员 e1 已终态；用 e3 验证运营发起取消）
      const e3 = await createApp(tokens['experimenter']!, { name: `${PREFIX}IDOR-运营取消-${SUFFIX}` });
      const opCancel = await act(tokens['operator']!, e3.id, 'REQUEST_CANCEL', '运营代申请人取消');
      expect(opCancel.status).toBe(200);
      expect(opCancel.body.data.status).toBe('CANCELLING');
      const fieldConfirm3 = await act(tokens['field']!, e3.id, 'CONFIRM_CANCEL', '现场确认取消');
      expect(fieldConfirm3.status).toBe(200);
      expect((await act(tokens['field']!, e3.id, 'CONFIRM_CANCEL')).status).toBe(409);
    });

    it('FIELD 现场动作限所辖 A 区：对 B 区申请 INTERRUPT/RESUME/FAIL/CONFIRM_CANCEL 均 403；A 区允许', async () => {
      const b1 = await createAppB(tokens['researcher']!, { name: `${PREFIX}IDOR-B区申请-${SUFFIX}` });
      expect((await act(tokens['operator']!, b1.id, 'SCHEDULE')).status).toBe(200);
      expect((await act(tokens['operator']!, b1.id, 'START')).status).toBe(200);

      // B 区运行中：FIELD 现场动作全部 403（实验区范围），申请保持 RUNNING
      for (const [action, note] of [
        ['INTERRUPT', '越区中断'],
        ['FAIL', '越区异常结束'],
        ['RESUME', '越区恢复'],
      ] as const) {
        const res = await act(tokens['field']!, b1.id, action, note);
        expect(res.status, `FIELD ${action} on B app → 403`).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
        expect(res.body.error.message).toContain('所辖实验区');
      }
      expect((await rawPrisma.experimentApplication.findUnique({ where: { id: b1.id } }))?.status).toBe('RUNNING');

      // 运营（非 FIELD）无 field 权限 → 403；管理员同样
      expect((await act(tokens['admin']!, b1.id, 'INTERRUPT', '越权')).status).toBe(403);

      // B 区申请取消：运营可发起；FIELD 不能确认取消（越区）；运营/管理员无 confirm_cancel 权限
      const req = await act(tokens['operator']!, b1.id, 'REQUEST_CANCEL', '计划调整');
      expect(req.status).toBe(200);
      expect(req.body.data.status).toBe('CANCELLING');
      const fieldConfirmB = await act(tokens['field']!, b1.id, 'CONFIRM_CANCEL', '越区确认');
      expect(fieldConfirmB.status).toBe(403);
      expect(fieldConfirmB.body.error.message).toContain('所辖实验区');
      expect((await act(tokens['operator']!, b1.id, 'CONFIRM_CANCEL')).status).toBe(403);
      expect((await act(tokens['admin']!, b1.id, 'CONFIRM_CANCEL')).status).toBe(403);
      expect((await rawPrisma.experimentApplication.findUnique({ where: { id: b1.id } }))?.status).toBe('CANCELLING');

      // A 区申请：FIELD 现场动作正常（CREATE → SCHEDULE → START → INTERRUPT → RESUME → FAIL）
      const a1 = await createApp(tokens['experimenter']!, { name: `${PREFIX}IDOR-A区申请-${SUFFIX}` });
      expect((await act(tokens['operator']!, a1.id, 'SCHEDULE')).status).toBe(200);
      expect((await act(tokens['operator']!, a1.id, 'START')).status).toBe(200);
      expect((await act(tokens['field']!, a1.id, 'INTERRUPT', 'A 区正常中断')).status).toBe(200);
      expect((await act(tokens['field']!, a1.id, 'RESUME', 'A 区正常恢复')).status).toBe(200);
      expect((await act(tokens['field']!, a1.id, 'INTERRUPT', 'A 区再次中断')).status).toBe(200);
      expect((await act(tokens['field']!, a1.id, 'FAIL', 'A 区正常异常结束')).status).toBe(200);
      expect((await rawPrisma.experimentApplication.findUnique({ where: { id: a1.id } }))?.status).toBe('FAILED');
    });
  });

  /* ====================================================================== */
  describe('CR-10 告警去重累计（raiseAlert：同 dedupeKey 且 OPEN/IN_PROGRESS 不新建）', () => {
    it('同 dedupeKey 重复触发：不新建、occurrenceCount 累加、lastOccurredAt 更新；不同 dedupeKey 新建；解决后再触发新建', async () => {
      const dedupeKey = `HARDENING:DEDUPE:${SUFFIX}`;
      const now1 = new Date(Date.now() - 2000);
      const now2 = new Date(Date.now() - 1000);
      const now3 = new Date();

      const result = await rawPrisma.$transaction(async (tx) => {
        const r1 = await raiseAlert(tx, {
          dedupeKey,
          level: 'WARNING',
          title: '加固去重测试告警',
          message: '第一次触发',
          source: 'EXPERIMENT',
          now: now1,
        });
        const r2 = await raiseAlert(tx, {
          dedupeKey,
          level: 'WARNING',
          title: '加固去重测试告警',
          message: '第二次触发（不应覆盖标题/消息）',
          source: 'EXPERIMENT',
          now: now2,
        });
        const r3 = await raiseAlert(tx, {
          dedupeKey,
          level: 'CRITICAL',
          title: '加固去重测试告警',
          message: '第三次触发',
          source: 'EXPERIMENT',
          now: now3,
        });
        return { r1, r2, r3 };
      });
      state.alertIds.push(result.r1.alert.id);

      expect(result.r1.created).toBe(true);
      expect(result.r2.created).toBe(false);
      expect(result.r3.created).toBe(false);
      expect(result.r2.alert.id).toBe(result.r1.alert.id);
      expect(result.r3.alert.id).toBe(result.r1.alert.id);
      expect(result.r1.alert.occurrenceCount).toBe(1);
      expect(result.r2.alert.occurrenceCount).toBe(2);
      expect(result.r3.alert.occurrenceCount).toBe(3);

      const row = await rawPrisma.alertRecord.findUnique({ where: { id: result.r1.alert.id } });
      expect(row?.status).toBe('OPEN');
      expect(row?.occurrenceCount).toBe(3);
      expect(row?.dedupeKey).toBe(dedupeKey);
      expect(row?.level).toBe('WARNING'); // 重复触发只累加计数/时间，不覆盖原始等级/标题/消息
      expect(row?.message).toBe('第一次触发');
      expect(row?.lastOccurredAt?.getTime()).toBe(now3.getTime());
      expect(row?.detectedAt.getTime()).toBe(now1.getTime());
      expect(await rawPrisma.alertRecord.count({ where: { dedupeKey } })).toBe(1);

      // 不同 dedupeKey → 新建
      const other = await rawPrisma.$transaction((tx) =>
        raiseAlert(tx, {
          dedupeKey: `${dedupeKey}:OTHER`,
          level: 'INFO',
          title: '另一个告警',
          message: '不同 dedupeKey',
          source: 'MAINTENANCE',
        }),
      );
      expect(other.created).toBe(true);
      expect(other.alert.id).not.toBe(result.r1.alert.id);
      state.alertIds.push(other.alert.id);

      // 处理（OPEN→IN_PROGRESS→RESOLVED）后同一 dedupeKey 再次触发 → 新建（旧告警非 OPEN/IN_PROGRESS）
      expect((await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${result.r1.alert.id}`, { status: 'IN_PROGRESS' })).status).toBe(200);
      expect((await api(tokens['operator'], 'PATCH', `/api/v1/alerts/${result.r1.alert.id}`, { status: 'RESOLVED', note: '去重测试解决' })).status).toBe(200);
      const afterResolved = await rawPrisma.$transaction((tx) =>
        raiseAlert(tx, {
          dedupeKey,
          level: 'WARNING',
          title: '加固去重测试告警',
          message: '解决后再次触发',
          source: 'EXPERIMENT',
        }),
      );
      expect(afterResolved.created).toBe(true);
      expect(afterResolved.alert.id).not.toBe(result.r1.alert.id);
      expect(afterResolved.alert.occurrenceCount).toBe(1);
      state.alertIds.push(afterResolved.alert.id);
      expect(await rawPrisma.alertRecord.count({ where: { dedupeKey } })).toBe(2);
    });
  });

  /* ====================================================================== */
  describe('CR-11 真实本地归档（种子 FAILED 报告真实校验；真实文件/checksum/大小）', () => {
    it('种子异常结束运行（RUN-20261220-0001）报告为真实文件：sha256/字节数一致、缺失资料计入完整率 66.67%、content 含中断与 FAILED', async () => {
      const run = await rawPrisma.experimentRun.findFirst({ where: { runNo: 'RUN-20261220-0001' } });
      expect(run).toBeTruthy();
      expect(run?.status).toBe('FAILED');
      expect(run?.archiveStatus).toBe('INCOMPLETE');
      expect(run?.dataCompleteness).toBe(66.67);

      const assets = await rawPrisma.experimentAsset.findMany({ where: { runId: run!.id } });
      const required = assets.filter((a) => a.requiredForArchive);
      const missing = required.filter((a) => a.status === 'MISSING');
      expect(required).toHaveLength(3);
      expect(missing).toHaveLength(1);
      expect(Math.round(((required.length - missing.length) / required.length) * 10000) / 100).toBe(66.67);
      expect(required.filter((a) => a.status === 'MISSING')[0]!.missingReasonCode).toBe('SOURCE_UNAVAILABLE');

      const report = assets.find((a) => a.assetType === 'RESULT');
      expect(report).toBeTruthy();
      expect(report!.status).toBe('AVAILABLE');
      expect(report!.fileName).toBe('report-RUN-20261220-0001.md');
      expect(report!.storageUri).toMatch(/^file:\/\//);
      expect(report!.storageUri!.startsWith('file://')).toBe(true);
      expect(report!.checksum).toMatch(/^[a-f0-9]{64}$/);
      // CR-25：按 STORAGE_DIR + reports/<fileName> 定位（storageUri 仅信息字段；容器 seed 时为 file:///app/...）
      const filePath = reportPathOf(report!.fileName!);
      expect(filePath).toBe(path.join(env.STORAGE_DIR, 'reports', 'report-RUN-20261220-0001.md'));
      const content = await readFile(filePath, 'utf8');
      expect(report!.sizeBytes).toBe(Buffer.byteLength(content, 'utf8'));
      expect(createHash('sha256').update(content, 'utf8').digest('hex')).toBe(report!.checksum);
      expect(content).toContain('EXP-20261220-0001');
      expect(content).toContain('结论：异常结束（FAILED）');
      expect(content).toContain('INT-20261220-0001');
      expect(content).toContain('样件滑落');
      expect(content).toContain('MISSING');
      expect(content).toContain('资料完整率 66.67%');
      // 失败运行无伪造报告：报告资产关联到 run 且标记 requiredForArchive
      const link = await rawPrisma.assetLink.findFirst({ where: { assetId: report!.id } });
      expect(link?.targetType).toBe('EXPERIMENT_RUN');
      expect(link?.targetId).toBe(run!.id);
      expect(link?.linkRole).toBe('REPORT');
    });

    it('种子 COMPLETED 运行（RUN-20261218-0001）报告内容包含全部步骤与真实资料清单', async () => {
      const run = await rawPrisma.experimentRun.findFirst({ where: { runNo: 'RUN-20261218-0001' } });
      expect(run).toBeTruthy();
      const report = await rawPrisma.experimentAsset.findFirst({ where: { runId: run!.id, assetType: 'RESULT' } });
      expect(report).toBeTruthy();
      // CR-25：按 STORAGE_DIR + reports/<fileName> 定位
      const content = await readFile(reportPathOf(report!.fileName!), 'utf8');
      expect(content).toContain('# 实验运行报告 · RUN-20261218-0001');
      expect(content).toContain('EXP-20261218-0001');
      expect(content).toContain('送料');
      expect(content).toContain('交接确认');
      expect(content).toContain('抓取');
      expect(content).toContain('视觉复核');
      expect(content).toContain('归档');
      expect(content).toContain('review_001.jpg');
      expect(content).toContain('run.log');
      expect(content).toContain('资料完整率 100%');
      expect(content).toContain('结论：通过（PASS）');
      expect(content).not.toContain('强制完成说明');
      expect(createHash('sha256').update(content, 'utf8').digest('hex')).toBe(report!.checksum);
      expect(report!.sizeBytes).toBe(Buffer.byteLength(content, 'utf8'));
    });
  });

  /* ====================================================================== */
  describe('CR-10 / ALT-03 关闭前置：关联中断须已核实处理（RESOLVED/CLOSED）', () => {
    it('种子 ALT-20261222-0002（关联 PENDING_VERIFY 中断）：推进到 RESOLVED 后关闭 → 409（ALT-03）；失败不写审计；用例后恢复种子', async () => {
      const alert = await rawPrisma.alertRecord.findUnique({ where: { code: 'ALT-20261222-0002' } });
      expect(alert).toBeTruthy();
      expect(alert?.status).toBe('OPEN');
      expect(alert?.interruptionId).toBeTruthy();
      const interruption = await rawPrisma.interruptionRecord.findUnique({ where: { id: alert!.interruptionId! } });
      expect(interruption?.status).toBe('PENDING_VERIFY');
      const auditsBefore = await rawPrisma.auditLog.count({
        where: { entityType: 'AlertRecord', entityId: alert!.id },
      });
      try {
        const inProgress = await api(tokens['operator']!, 'PATCH', `/api/v1/alerts/${alert!.id}`, {
          status: 'IN_PROGRESS',
          note: '种子 ALT-03：接单核实',
        });
        expect(inProgress.status).toBe(200);
        expect(inProgress.body.data.status).toBe('IN_PROGRESS');

        // 人工标记已解决（关联中断仍 PENDING_VERIFY；D5 允许先标 RESOLVED，但关闭须等中断核实）
        const resolved = await api(tokens['operator']!, 'PATCH', `/api/v1/alerts/${alert!.id}`, {
          status: 'RESOLVED',
          note: '种子 ALT-03：人工标记解决（中断仍待核实）',
        });
        expect(resolved.status).toBe(200);
        expect(resolved.body.data.status).toBe('RESOLVED');
        expect(resolved.body.data.resolvedByName).toBe('王运营');

        // ALT-03：关联中断未 RESOLVED/CLOSED → 关闭 409
        const closed = await api(tokens['operator']!, 'PATCH', `/api/v1/alerts/${alert!.id}`, {
          status: 'CLOSED',
          note: '种子 ALT-03：尝试关闭',
        });
        expect(closed.status).toBe(409);
        expect(closed.body.error.code).toBe('CONFLICT');
        expect(closed.body.error.message).toContain('关联中断');
        expect(closed.body.error.message).toContain('尚未核实处理');
        expect(closed.body.error.message).toContain('待核实');
        expect(closed.body.error.details.interruptionCode).toBe(interruption!.code);
        expect(closed.body.error.details.interruptionStatus).toBe('PENDING_VERIFY');
        expect(closed.body.error.details.requiredInterruptionStatuses).toEqual(['RESOLVED', 'CLOSED']);

        // 未落库：仍为 RESOLVED，无关闭信息；失败尝试不写审计
        const after = await rawPrisma.alertRecord.findUnique({ where: { id: alert!.id } });
        expect(after?.status).toBe('RESOLVED');
        expect(after?.closedAt).toBeNull();
        expect(after?.closedByName).toBeNull();
        expect(after?.closeNote).toBeNull();
        const audits = await rawPrisma.auditLog.findMany({
          where: { entityType: 'AlertRecord', entityId: alert!.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        expect(audits.length).toBe(auditsBefore + 2);
        expect(audits.slice(-2).map((a) => (a.details as Json).to)).toEqual(['IN_PROGRESS', 'RESOLVED']);
      } finally {
        await restoreSeedAlert(alert!.id);
      }
      // 种子恢复
      const restored = await rawPrisma.alertRecord.findUnique({ where: { id: alert!.id } });
      expect(restored?.status).toBe('OPEN');
      expect(restored?.resolvedAt).toBeNull();
      expect(restored?.resolutionNote).toBeNull();
      expect(await rawPrisma.auditLog.count({ where: { entityType: 'AlertRecord', entityId: alert!.id } })).toBe(auditsBefore);
    });

    it('种子 ALT-20261220-0001（关联 RESOLVED 中断）：RESOLVED→CLOSED 可关闭，且不覆盖解决信息；用例后恢复种子', async () => {
      const alert = await rawPrisma.alertRecord.findUnique({ where: { code: 'ALT-20261220-0001' } });
      expect(alert).toBeTruthy();
      expect(alert?.status).toBe('RESOLVED');
      expect(alert?.interruptionId).toBeTruthy();
      const interruption = await rawPrisma.interruptionRecord.findUnique({ where: { id: alert!.interruptionId! } });
      expect(interruption?.status).toBe('RESOLVED');
      const auditsBefore = await rawPrisma.auditLog.count({
        where: { entityType: 'AlertRecord', entityId: alert!.id },
      });
      try {
        const closed = await api(tokens['operator']!, 'PATCH', `/api/v1/alerts/${alert!.id}`, {
          status: 'CLOSED',
          note: '种子 ALT-03：中断已核实，复核关闭',
        });
        expect(closed.status).toBe(200);
        const c = closed.body.data;
        expect(c.status).toBe('CLOSED');
        // 不覆盖既有解决信息
        expect(c.resolvedAt).toBe(alert!.resolvedAt!.toISOString());
        expect(c.resolvedByName).toBe('王运营');
        expect(c.resolutionNote).toBe(alert!.resolutionNote);
        expect(c.closedAt).toBeTruthy();
        expect(c.closedByName).toBe('王运营');
        expect(c.closeNote).toBe('种子 ALT-03：中断已核实，复核关闭');
        const dbRow = await rawPrisma.alertRecord.findUnique({ where: { id: alert!.id } });
        expect(dbRow?.status).toBe('CLOSED');
        expect(dbRow?.resolutionNote).toBe(alert!.resolutionNote);
        expect(dbRow?.closedByName).toBe('王运营');
        expect(dbRow?.closeNote).toBe('种子 ALT-03：中断已核实，复核关闭');
        expect(await rawPrisma.auditLog.count({ where: { entityType: 'AlertRecord', entityId: alert!.id } })).toBe(auditsBefore + 1);
      } finally {
        await restoreSeedAlert(alert!.id);
      }
      const restored = await rawPrisma.alertRecord.findUnique({ where: { id: alert!.id } });
      expect(restored?.status).toBe('RESOLVED');
      expect(restored?.closedAt).toBeNull();
      expect(restored?.closeNote).toBeNull();
      expect(restored?.resolutionNote).toBe(alert!.resolutionNote);
      expect(await rawPrisma.auditLog.count({ where: { entityType: 'AlertRecord', entityId: alert!.id } })).toBe(auditsBefore);
    });

    it('无关联中断的告警可正常 OPEN→IN_PROGRESS→RESOLVED→CLOSED（ALT-03 仅约束有关联中断的告警）', async () => {
      const dedupeKey = `HARDENING:NO_INTERRUPTION:${SUFFIX}`;
      const created = await rawPrisma.$transaction((tx) =>
        raiseAlert(tx, {
          dedupeKey,
          level: 'WARNING',
          title: '无关联中断告警',
          message: 'ALT-03 负向用例：无 interruptionId',
          source: 'MAINTENANCE',
        }),
      );
      state.alertIds.push(created.alert.id);
      expect(created.alert).toBeTruthy();
      const row0 = await rawPrisma.alertRecord.findUnique({ where: { id: created.alert.id } });
      expect(row0?.interruptionId).toBeNull();

      for (const [status, note] of [
        ['IN_PROGRESS', '接单'],
        ['RESOLVED', '已处理'],
        ['CLOSED', '复核关闭'],
      ] as const) {
        const res = await api(tokens['operator']!, 'PATCH', `/api/v1/alerts/${created.alert.id}`, { status, note });
        expect(res.status, `无关联中断 ${status}`).toBe(200);
        expect(res.body.data.status).toBe(status);
      }
      const dbRow = await rawPrisma.alertRecord.findUnique({ where: { id: created.alert.id } });
      expect(dbRow?.status).toBe('CLOSED');
      expect(dbRow?.interruptionId).toBeNull();
      expect(dbRow?.closeNote).toBe('复核关闭');
      expect(dbRow?.resolvedByName).toBe('王运营');
    });
  });

  /* ====================================================================== */
  describe('CR-14 登录路径角色状态校验', () => {
    it('角色 INACTIVE：登录 401（统一文案、不发 Cookie）、既有会话请求 401；恢复 ACTIVE 后可登录', async () => {
      const roleBefore = await rawPrisma.role.findUnique({ where: { code: 'MANAGER' } });
      expect(roleBefore?.status).toBe('ACTIVE');
      try {
        // 既有会话（角色停用前登录）
        const existing = await loginAs('manager', 'Manager@12345');
        expect((await api(existing, 'GET', '/api/v1/auth/me')).status).toBe(200);

        await rawPrisma.role.update({ where: { code: 'MANAGER' }, data: { status: 'INACTIVE' } });

        // 登录路径：角色非 ACTIVE → 401 + 统一文案，不发 Cookie
        const login = await api(null, 'POST', '/api/v1/auth/login', {
          username: 'manager',
          password: 'Manager@12345',
        });
        expect(login.status).toBe(401);
        expect(login.body.error.code).toBe('UNAUTHORIZED');
        expect(login.body.error.message).toBe('账号角色已停用或不可用，请联系管理员');
        expect(String(login.headers['set-cookie'] ?? '')).not.toContain('lab_session=');

        // 请求路径：既有 token 同样被拒（角色状态参与鉴权）
        const me = await api(existing, 'GET', '/api/v1/auth/me');
        expect(me.status).toBe(401);
        expect(me.body.error.code).toBe('UNAUTHORIZED');
        expect(me.body.error.message).toBe('账号角色已停用或不可用，请联系管理员');
      } finally {
        await rawPrisma.role.update({ where: { code: 'MANAGER' }, data: { status: 'ACTIVE' } });
      }
      // 恢复后正常登录与访问
      const restored = await loginAs('manager', 'Manager@12345');
      const meAfter = await api(restored, 'GET', '/api/v1/auth/me');
      expect(meAfter.status).toBe(200);
      expect(meAfter.body.data.user.role.code).toBe('MANAGER');
    });
  });
});
