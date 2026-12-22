#!/usr/bin/env node
/**
 * API 冒烟验证脚本（针对已启动的后端 + 已迁移/已种子的数据库运行）。
 *
 *   pnpm --filter @lab/api start        # 或 pnpm --filter @lab/api dev
 *   node apps/api/scripts/verify-api.mjs [baseUrl]
 *
 * 说明：脚本会创建少量测试数据（设备/实验/算法等）并推进其状态，用于端到端验证；
 * 验证完成后建议执行 `SEED_RESET=true pnpm --filter @lab/api db:seed` 恢复演示种子数据。
 */
const BASE = process.argv[2] ?? process.env.API_BASE ?? 'http://127.0.0.1:4000';

const SAFETY_NOTICE =
  '现场急停、防护与安全联锁由甲方现场控制系统执行；平台仅负责实验安排、派发/停止派发、记录现场反馈并提示核实。';

let passed = 0;
const failures = [];
function check(name, condition, extra) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}${extra !== undefined ? `  → ${JSON.stringify(extra)}` : ''}`);
  }
}
function section(title) {
  console.log(`\n== ${title} ==`);
}
const isIso = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Client {
  constructor(name, base = BASE) {
    this.name = name;
    this.base = base;
    this.cookie = null;
    this.token = null;
    this.lastRequestId = null;
  }
  async req(method, path, { body, headers = {}, auth = true } = {}) {
    const h = { Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth) {
      if (this.token) h.Authorization = `Bearer ${this.token}`;
      else if (this.cookie) h.Cookie = this.cookie;
    }
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    this.lastRequestId = res.headers.get('x-request-id');
    return { status: res.status, json, text, headers: res.headers, setCookies };
  }
  async login(username, password) {
    const res = await this.req('POST', '/api/v1/auth/login', { body: { username, password }, auth: false });
    const sessionCookie = res.setCookies.find((item) => item.startsWith('lab_session='));
    if (sessionCookie) {
      this.cookie = sessionCookie.split(';')[0];
      this.token = this.cookie.slice('lab_session='.length);
    }
    return res;
  }
}

const anon = new Client('anon');
const op = new Client('operator');
const field = new Client('field');
const researcher = new Client('researcher');
const experimenter = new Client('experimenter');
const manager = new Client('manager');
const admin = new Client('admin');

async function main() {
  /* ====================================================================== */
  section('0. 基础探活与 OpenAPI');
  /* ====================================================================== */
  const health = await anon.req('GET', '/health', { auth: false });
  check('GET /health → 200', health.status === 200, health.status);
  check('health.status=ok、database=up、version=0.1.0', health.json?.status === 'ok' && health.json?.database === 'up' && health.json?.version === '0.1.0', health.json);
  check('health 含 timestamp/uptimeSeconds', isIso(health.json?.timestamp) && typeof health.json?.uptimeSeconds === 'number', health.json);
  check('health 不带 {data} 包装（直接 HealthStatus）', health.json && !('data' in health.json), Object.keys(health.json ?? {}));
  check('响应头含 x-request-id', Boolean(health.headers.get('x-request-id')));

  const docsHtml = await anon.req('GET', '/docs', { auth: false });
  check('GET /docs → 200 且返回 Swagger UI HTML', docsHtml.status === 200 && /swagger|SwaggerUIBundle/i.test(docsHtml.text), docsHtml.status);
  const specRes = await anon.req('GET', '/docs/json', { auth: false });
  const spec = specRes.json;
  check('GET /docs/json → 200 且为 OpenAPI 3', specRes.status === 200 && String(spec?.openapi ?? '').startsWith('3.'), spec?.openapi);
  const requiredPaths = [
    '/health', '/api/v1/auth/login', '/api/v1/auth/logout', '/api/v1/auth/me',
    '/api/v1/dashboard/summary', '/api/v1/lookups', '/api/v1/devices', '/api/v1/devices/{id}',
    '/api/v1/twin/map', '/api/v1/experiment-templates', '/api/v1/experiment-applications',
    '/api/v1/experiment-applications/{id}', '/api/v1/experiment-applications/{id}/actions',
    '/api/v1/virtual-batches', '/api/v1/virtual-batches/{id}', '/api/v1/algorithm-versions',
    '/api/v1/algorithm-versions/{id}/review', '/api/v1/alerts', '/api/v1/alerts/{id}',
    '/api/v1/users', '/api/v1/audit-logs',
  ];
  const missingPaths = requiredPaths.filter((p) => !spec?.paths?.[p]);
  check(`OpenAPI 覆盖 ${requiredPaths.length} 个路由路径`, missingPaths.length === 0, missingPaths);
  check('OpenAPI 含 cookieAuth 与 bearerAuth 安全方案', Boolean(spec?.components?.securitySchemes?.cookieAuth) && Boolean(spec?.components?.securitySchemes?.bearerAuth));
  const devicesOp = spec?.paths?.['/api/v1/devices']?.get;
  check('受保护路由带 tags/summary/description/security', Boolean(devicesOp?.tags?.length) && Boolean(devicesOp?.summary) && Boolean(devicesOp?.description) && Array.isArray(devicesOp?.security), { tags: devicesOp?.tags, security: devicesOp?.security });
  check('登录接口 security=[]（公开）', Array.isArray(spec?.paths?.['/api/v1/auth/login']?.post?.security) && spec.paths['/api/v1/auth/login'].post.security.length === 0);
  check('登录请求体含 OpenAPI requestBody schema', Boolean(spec?.paths?.['/api/v1/auth/login']?.post?.requestBody?.content?.['application/json']?.schema));
  const docsStatic = await anon.req('GET', '/docs/static/index.css', { auth: false });
  check('Swagger UI 静态资源可访问', docsStatic.status === 200, docsStatic.status);

  /* ====================================================================== */
  section('1. 认证与失败路径');
  /* ====================================================================== */
  const unauth = await anon.req('GET', '/api/v1/devices', { auth: false });
  check('未登录 GET /devices → 401 UNAUTHORIZED', unauth.status === 401 && unauth.json?.error?.code === 'UNAUTHORIZED', unauth.json);
  check('401 错误含 requestId 且与响应头一致', Boolean(unauth.json?.error?.requestId) && unauth.json.error.requestId === unauth.headers.get('x-request-id'));
  const notFoundRoute = await anon.req('GET', '/api/v1/no-such-route', { auth: false });
  check('未知路由 → 404 NOT_FOUND', notFoundRoute.status === 404 && notFoundRoute.json?.error?.code === 'NOT_FOUND', notFoundRoute.json);

  const badPass = await anon.req('POST', '/api/v1/auth/login', { body: { username: 'operator', password: 'Wrong@12345' }, auth: false });
  check('错误密码 → 401 统一文案「用户名或密码错误」', badPass.status === 401 && badPass.json?.error?.message === '用户名或密码错误', badPass.json);
  const badUser = await anon.req('POST', '/api/v1/auth/login', { body: { username: 'no-such-user', password: 'Wrong@12345' }, auth: false });
  check('不存在用户 → 401 相同文案（不泄露账号是否存在）', badUser.status === 401 && badUser.json?.error?.message === '用户名或密码错误', badUser.json);
  const badLoginBody = await anon.req('POST', '/api/v1/auth/login', { body: { username: 'x' }, auth: false });
  check('登录参数校验失败 → 400 VALIDATION_ERROR（details 为 path/message 数组）', badLoginBody.status === 400 && badLoginBody.json?.error?.code === 'VALIDATION_ERROR' && Array.isArray(badLoginBody.json?.error?.details), badLoginBody.json?.error?.code);

  const opLogin = await op.login('operator', 'Operator@12345');
  check('operator 登录 → 200', opLogin.status === 200 && opLogin.json?.data?.user?.username === 'operator', opLogin.status);
  const opCookie = opLogin.setCookies.find((c) => c.startsWith('lab_session=')) ?? '';
  check('Set-Cookie: HttpOnly / SameSite=Lax / Path=/ / Max-Age=28800', /HttpOnly/i.test(opCookie) && /SameSite=Lax/i.test(opCookie) && /Path=\//.test(opCookie) && /Max-Age=28800/.test(opCookie), opCookie.replace(/lab_session=[^;]+/, 'lab_session=<jwt>'));
  check('登录返回 UserDTO：role.code=OPERATOR、permissions 含 experiment:schedule', opLogin.json?.data?.user?.role?.code === 'OPERATOR' && opLogin.json?.data?.user?.permissions?.includes('experiment:schedule'), opLogin.json?.data?.user?.role);
  check('登录响应不含 passwordHash', !JSON.stringify(opLogin.json).includes('passwordHash'));

  const meCookie = await op.req('GET', '/api/v1/auth/me');
  check('Cookie 会话 GET /auth/me → 200', meCookie.status === 200 && meCookie.json?.data?.user?.username === 'operator', meCookie.status);
  const meBearer = await op.req('GET', '/api/v1/auth/me', { headers: { Cookie: '' }, auth: false });
  check('Bearer 方式 GET /auth/me → 401（未带 token）', meBearer.status === 401);
  const bearerClient = new Client('bearer');
  bearerClient.token = op.token;
  const meBearerOk = await bearerClient.req('GET', '/api/v1/auth/me');
  check('Authorization: Bearer <token> 可访问受保护接口', meBearerOk.status === 200 && meBearerOk.json?.data?.user?.username === 'operator', meBearerOk.status);

  const logout = await bearerClient.req('POST', '/api/v1/auth/logout');
  check('POST /auth/logout → 200 且清除 Cookie', logout.status === 200 && logout.json?.data?.message && logout.setCookies.some((c) => c.startsWith('lab_session=')), logout.setCookies);

  /* ====================================================================== */
  section('2. 只读数据（仪表盘/选项/模板/设备/孪生/实验/虚拟/用户/审计）');
  /* ====================================================================== */
  // 其余角色登录（供后续 RBAC 校验）
  for (const [client, username, password] of [
    [field, 'field', 'Field@12345'],
    [researcher, 'researcher', 'Researcher@12345'],
    [experimenter, 'experimenter', 'Experimenter@12345'],
    [manager, 'manager', 'Manager@12345'],
    [admin, 'admin', 'Admin@12345'],
  ]) {
    const res = await client.login(username, password);
    check(`${username} 登录 → 200`, res.status === 200 && res.json?.data?.user?.username === username, res.status);
  }

  const dash = await op.req('GET', '/api/v1/dashboard/summary');
  check('dashboard/summary → 200', dash.status === 200, dash.status);
  const d = dash.json?.data;
  check('stats 8 项统计正确（12/7/10/7/1/4/3/3）', d?.stats?.applicationsTotal === 12 && d?.stats?.applicationsActive === 7 && d?.stats?.devicesTotal === 10 && d?.stats?.devicesOnline === 7 && d?.stats?.devicesInMaintenance === 1 && d?.stats?.openAlerts === 4 && d?.stats?.runningBatches === 3 && d?.stats?.publishedTemplates === 3, d?.stats);
  check('applicationsByStatus 含 9 个状态且合计 12', Object.keys(d?.applicationsByStatus ?? {}).length === 9 && Object.values(d?.applicationsByStatus ?? {}).reduce((a, b) => a + b, 0) === 12, d?.applicationsByStatus);
  check('applicationsByStatus 分布：PENDING 2 / SCHEDULED 1 / RUNNING 2 / INTERRUPTED 1 / CANCELLING 1 / COMPLETED 3 / CANCELLED 1 / FAILED 1', d?.applicationsByStatus?.PENDING === 2 && d?.applicationsByStatus?.SCHEDULED === 1 && d?.applicationsByStatus?.RUNNING === 2 && d?.applicationsByStatus?.INTERRUPTED === 1 && d?.applicationsByStatus?.CANCELLING === 1 && d?.applicationsByStatus?.COMPLETED === 3 && d?.applicationsByStatus?.CANCELLED === 1 && d?.applicationsByStatus?.FAILED === 1, d?.applicationsByStatus);
  check('devicesByStatus 含 4 个状态（AVAILABLE 1 / OCCUPIED 7 / MAINTENANCE 1 / DISABLED 1）', Object.keys(d?.devicesByStatus ?? {}).length === 4 && d.devicesByStatus.AVAILABLE === 1 && d.devicesByStatus.OCCUPIED === 7 && d.devicesByStatus.MAINTENANCE === 1 && d.devicesByStatus.DISABLED === 1, d?.devicesByStatus);
  check('recentApplications 5 条且按 createdAt 倒序', d?.recentApplications?.length === 5 && d.recentApplications.every((a, i, arr) => i === 0 || Date.parse(arr[i - 1].createdAt) >= Date.parse(a.createdAt)), d?.recentApplications?.map((a) => a.code));
  check('recentApplications[0] 为最新 EXP-20261222-0007', d?.recentApplications?.[0]?.code === 'EXP-20261222-0007', d?.recentApplications?.[0]?.code);
  check('openAlerts 仅 OPEN/IN_PROGRESS 且 ≤5 条', d?.openAlerts?.length > 0 && d.openAlerts.length <= 5 && d.openAlerts.every((a) => ['OPEN', 'IN_PROGRESS'].includes(a.status)), d?.openAlerts?.length);
  check('runningBatches 3 条且状态为活跃批次', d?.runningBatches?.length === 3 && d.runningBatches.every((b) => ['QUEUED', 'RUNNING', 'PARTIAL_FAILED'].includes(b.status)), d?.runningBatches?.map((b) => [b.batchNo, b.status]));
  check('runningBatches 计数与 runs 统计一致（BATCH-20261220-0001 成功 6/8 → 75%）', (() => { const b = d?.runningBatches?.find((x) => x.batchNo === 'BATCH-20261220-0001'); return b && b.totalRuns === 8 && b.succeededRuns === 6 && b.failedRuns === 2 && b.successRate === 75; })(), d?.runningBatches?.find((x) => x.batchNo === 'BATCH-20261220-0001'));

  const lookups = await op.req('GET', '/api/v1/lookups');
  const lk = lookups.json?.data;
  check('lookups → 2 实验区 / 3 模板 / 5 算法 / 4 样件 / 3 场景', lk?.labAreas?.length === 2 && lk?.templates?.length === 3 && lk?.algorithms?.length === 5 && lk?.samples?.length === 4 && lk?.scenarios?.length === 3, { a: lk?.labAreas?.length, t: lk?.templates?.length, al: lk?.algorithms?.length, s: lk?.samples?.length, sc: lk?.scenarios?.length });
  check('lookups.templates 含流程版本与 currentFlowVersionId', lk?.templates?.every((t) => Array.isArray(t.flowVersions) && t.currentFlowVersionId) && lk.templates[0].flowVersions.length === 2);
  check('lookups.algorithms 含全部状态（含 PENDING_REVIEW/DRAFT/RETIRED）', ['APPROVED', 'PENDING_REVIEW', 'RETIRED', 'DRAFT'].every((s) => lk?.algorithms?.some((a) => a.status === s)), lk?.algorithms?.map((a) => `${a.name} v${a.version}:${a.status}`));

  const tpls = await op.req('GET', '/api/v1/experiment-templates');
  const templates = tpls.json?.data ?? [];
  check('GET /experiment-templates → 3 个模板（非分页数组）', tpls.status === 200 && Array.isArray(templates) && templates.length === 3, templates.length);
  const std = templates.find((t) => t.code === 'TPL-001');
  const stdCurrent = std?.flowVersions?.find((f) => f.id === std.currentFlowVersionId);
  check('TPL-001 当前流程 v1.2 PUBLISHED，5 步且第 2 步 requiredConfirmation=true', stdCurrent?.version === '1.2' && stdCurrent?.status === 'PUBLISHED' && stdCurrent?.steps?.length === 5 && stdCurrent.steps[1]?.code === 'HANDOVER_CONFIRM' && stdCurrent.steps[1]?.requiredConfirmation === true, stdCurrent?.steps?.map((s) => [s.order, s.code, s.requiredConfirmation]));
  check('TPL-001 另有 RETIRED v1.0', std?.flowVersions?.some((f) => f.version === '1.0' && f.status === 'RETIRED'));

  const devAll = await op.req('GET', '/api/v1/devices?page=1&pageSize=100');
  const devList = devAll.json?.data ?? [];
  check('设备列表 10 台，分页 meta 正确', devAll.status === 200 && devList.length === 10 && devAll.json?.meta?.total === 10 && devAll.json?.meta?.totalPages === 1 && devAll.json?.meta?.page === 1, devAll.json?.meta);
  check('设备能力/实验区/位置/心跳字段齐全', devList.every((x) => Array.isArray(x.capabilities) && x.capabilities.length > 0 && typeof x.labAreaName === 'string' && typeof x.positionX === 'number' && isIso(x.lastHeartbeatAt)));
  const devOccupied = await op.req('GET', '/api/v1/devices?status=OCCUPIED&pageSize=100');
  check('设备筛选 status=OCCUPIED → 7 台', devOccupied.json?.data?.length === 7, devOccupied.json?.data?.length);
  const devLost = await op.req('GET', '/api/v1/devices?connectivity=LOST');
  check('设备筛选 connectivity=LOST → AMR-02', devLost.json?.data?.length === 1 && devLost.json.data[0].code === 'AMR-02', devLost.json?.data?.map((x) => x.code));
  const devSearch = await op.req('GET', '/api/v1/devices?search=AMR');
  check('设备 search=AMR → 4 台（名称/编号匹配）', devSearch.json?.data?.length === 4, devSearch.json?.data?.map((x) => x.code));
  const amr01 = devList.find((x) => x.code === 'AMR-01');
  const amr01Detail = await op.req('GET', `/api/v1/devices/${amr01.id}`);
  check('设备详情：AMR-01 能力含 MOBILE_TRANSPORT/POSITIONING', amr01Detail.status === 200 && amr01Detail.json?.data?.capabilities?.some((c) => c.code === 'MOBILE_TRANSPORT') && amr01Detail.json?.data?.capabilities?.some((c) => c.code === 'POSITIONING'), amr01Detail.json?.data?.capabilities);
  const dev404 = await op.req('GET', '/api/v1/devices/00000000-0000-4000-8000-000000000000');
  check('设备不存在 → 404 NOT_FOUND', dev404.status === 404 && dev404.json?.error?.code === 'NOT_FOUND', dev404.status);

  const twinA = await op.req('GET', '/api/v1/twin/map');
  const mapA = twinA.json?.data;
  check('twin/map 默认 A 区：1000×620 布局 v1.0', twinA.status === 200 && mapA?.labArea?.code === 'AREA-A' && mapA?.layout?.width === 1000 && mapA?.layout?.height === 620 && mapA?.layout?.version === 'v1.0', mapA?.layout);
  check('twin/map A 区：6 设备 / 3 工位 / 3 共享区', mapA?.devices?.length === 6 && mapA?.stations?.length === 3 && mapA?.sharedRegions?.length === 3, { d: mapA?.devices?.length, s: mapA?.stations?.length, r: mapA?.sharedRegions?.length });
  const tAmr01 = mapA?.devices?.find((x) => x.code === 'AMR-01');
  const tAmr02 = mapA?.devices?.find((x) => x.code === 'AMR-02');
  const tStA1 = mapA?.stations?.find((x) => x.code === 'ST-A1');
  const tStA2 = mapA?.stations?.find((x) => x.code === 'ST-A2');
  const tSrA3 = mapA?.sharedRegions?.find((x) => x.code === 'SR-A3');
  check('twin/map 布局坐标：AMR-01(170,190)、ST-A1(420,90,180,140)', tAmr01?.x === 170 && tAmr01?.y === 190 && tStA1?.x === 420 && tStA1?.y === 90 && tStA1?.width === 180 && tStA1?.height === 140, { amr01: [tAmr01?.x, tAmr01?.y], stA1: [tStA1?.x, tStA1?.y, tStA1?.width, tStA1?.height] });
  check('twin/map 能力为编码数组（AMR-01 含 MOBILE_TRANSPORT）', tAmr01?.capabilities?.includes('MOBILE_TRANSPORT'), tAmr01?.capabilities);
  check('twin/map 当前任务：AMR-01/ST-A1 → 运行中申请 EXP-20261222-0002', tAmr01?.currentApplicationCode === 'EXP-20261222-0002' && tStA1?.currentApplicationCode === 'EXP-20261222-0002' && tStA1?.status === 'OCCUPIED', { d: tAmr01?.currentApplicationCode, s: tStA1?.currentApplicationCode });
  check('twin/map 中断保留：AMR-02 失联、ST-A2 HELD、SR-A3 HELD → 关联中断申请 EXP-20261222-0001', tAmr02?.connectivity === 'LOST' && tAmr02?.currentApplicationCode === 'EXP-20261222-0001' && tStA2?.status === 'HELD' && tStA2?.currentApplicationCode === 'EXP-20261222-0001' && tSrA3?.status === 'HELD' && tSrA3?.currentApplicationCode === 'EXP-20261222-0001', { amr02: tAmr02?.currentApplicationCode, stA2: [tStA2?.status, tStA2?.currentApplicationCode], srA3: [tSrA3?.status, tSrA3?.currentApplicationCode] });
  check('twin/map serverTime 为 ISO', isIso(mapA?.serverTime));
  const areas = lk.labAreas;
  const areaA = areas.find((a) => a.code === 'AREA-A');
  const areaB = areas.find((a) => a.code === 'AREA-B');
  const twinB = await op.req('GET', `/api/v1/twin/map?labAreaId=${areaB.id}`);
  const mapB = twinB.json?.data;
  check('twin/map B 区：4 设备 / 3 工位 / 2 共享区；未入布局的 AMR-04 回退实体坐标 (160,540)', mapB?.labArea?.code === 'AREA-B' && mapB?.devices?.length === 4 && mapB?.stations?.length === 3 && mapB?.sharedRegions?.length === 2 && mapB.devices.find((x) => x.code === 'AMR-04')?.x === 160 && mapB.devices.find((x) => x.code === 'AMR-04')?.y === 540, { d: mapB?.devices?.length, s: mapB?.stations?.length, r: mapB?.sharedRegions?.length, amr04: mapB?.devices?.find((x) => x.code === 'AMR-04') });
  check('twin/map B 区：ST-B1 → 运行中申请 EXP-20261222-0003，SR-B1 占用', mapB?.stations?.find((x) => x.code === 'ST-B1')?.currentApplicationCode === 'EXP-20261222-0003' && mapB?.sharedRegions?.find((x) => x.code === 'SR-B1')?.currentApplicationCode === 'EXP-20261222-0003', mapB?.stations?.find((x) => x.code === 'ST-B1')?.currentApplicationCode);
  const twin404 = await op.req('GET', '/api/v1/twin/map?labAreaId=00000000-0000-4000-8000-000000000000');
  check('twin/map 不存在的实验区 → 404', twin404.status === 404);

  const expList = await op.req('GET', '/api/v1/experiment-applications?page=1&pageSize=100');
  const expAll = expList.json?.data ?? [];
  check('实验申请 12 条，默认按 createdAt 倒序（首条 EXP-20261222-0007）', expList.status === 200 && expAll.length === 12 && expAll[0]?.code === 'EXP-20261222-0007' && expAll.every((a, i, arr) => i === 0 || Date.parse(arr[i - 1].createdAt) >= Date.parse(a.createdAt)), expAll.map((a) => a.code));
  const expCompleted = await op.req('GET', '/api/v1/experiment-applications?status=COMPLETED');
  check('实验筛选 status=COMPLETED → 3 条', expCompleted.json?.data?.length === 3 && expCompleted.json?.meta?.total === 3, expCompleted.json?.data?.map((a) => a.code));
  const expA = await op.req('GET', `/api/v1/experiment-applications?labAreaId=${areaA.id}&pageSize=100`);
  check('实验筛选 labAreaId=A → 8 条', expA.json?.data?.length === 8 && expA.json?.meta?.total === 8, expA.json?.meta?.total);
  const expSearch = await op.req('GET', '/api/v1/experiment-applications?search=视觉');
  check('实验 search=视觉 → 3 条', expSearch.json?.data?.length === 3, expSearch.json?.data?.map((a) => a.code));
  const expRefsOk = expAll.every((a) => a.project?.name && a.labArea?.name && a.template?.name && a.flowVersion?.version && a.algorithmVersion?.version && a.sample?.code && a.applicant?.name && isIso(a.createdAt));
  check('实验 DTO 嵌套引用齐全（project/labArea/template/flowVersion/algorithmVersion/sample/applicant）', expRefsOk);

  const interruptedApp = expAll.find((a) => a.status === 'INTERRUPTED');
  const interruptedDetail = await op.req('GET', `/api/v1/experiment-applications/${interruptedApp.id}`);
  const detI = interruptedDetail.json?.data;
  check('INTERRUPTED 详情：run/steps/events/interruptions/dispatchTasks/assets/auditLogs 齐全', interruptedDetail.status === 200 && detI?.run?.runNo === 'RUN-20261222-0001' && detI?.steps?.length === 5 && detI?.events?.length === 4 && detI?.interruptions?.length === 1 && detI?.dispatchTasks?.length === 3 && detI?.assets?.length === 3 && detI?.auditLogs?.length >= 4, { run: detI?.run?.runNo, steps: detI?.steps?.length, events: detI?.events?.length, ints: detI?.interruptions?.length, tasks: detI?.dispatchTasks?.length, assets: detI?.assets?.length, audits: detI?.auditLogs?.length });
  check('INTERRUPTED：第 3 步 WAITING_CONFIRM、中断 PENDING_VERIFY、含 MISSING 资料标识', detI?.steps?.find((s) => s.order === 3)?.status === 'WAITING_CONFIRM' && detI?.interruptions?.[0]?.status === 'PENDING_VERIFY' && detI?.assets?.some((a) => a.status === 'MISSING'), { step3: detI?.steps?.find((s) => s.order === 3)?.status, int: detI?.interruptions?.[0]?.status, assets: detI?.assets?.map((a) => a.status) });
  check('INTERRUPTED allowedActions（operator）=[REQUEST_CANCEL]', JSON.stringify(detI?.allowedActions) === JSON.stringify(['REQUEST_CANCEL']), detI?.allowedActions);
  check('详情含 safetyNotice 恒定文案', detI?.safetyNotice === SAFETY_NOTICE);
  check('详情 auditLogs 按 createdAt 倒序且 ≤20 条', detI?.auditLogs?.every((a, i, arr) => i === 0 || Date.parse(arr[i - 1].createdAt) >= Date.parse(a.createdAt)));
  const pendingApp = expAll.find((a) => a.status === 'PENDING');
  const pendingForOp = await op.req('GET', `/api/v1/experiment-applications/${pendingApp.id}`);
  const pendingForExp = await experimenter.req('GET', `/api/v1/experiment-applications/${pendingApp.id}`);
  check('PENDING allowedActions：operator=[SCHEDULE,REQUEST_CANCEL,REJECT]；experimenter=[REQUEST_CANCEL]', JSON.stringify(pendingForOp.json?.data?.allowedActions) === JSON.stringify(['SCHEDULE', 'REQUEST_CANCEL', 'REJECT']) && JSON.stringify(pendingForExp.json?.data?.allowedActions) === JSON.stringify(['REQUEST_CANCEL']), { op: pendingForOp.json?.data?.allowedActions, exp: pendingForExp.json?.data?.allowedActions });
  const exp404 = await op.req('GET', '/api/v1/experiment-applications/00000000-0000-4000-8000-000000000000');
  check('实验详情不存在 → 404', exp404.status === 404);

  const vbList = await op.req('GET', '/api/v1/virtual-batches?page=1&pageSize=100');
  const batches = vbList.json?.data ?? [];
  check('虚拟批次 4 条，按 createdAt 倒序', vbList.status === 200 && batches.length === 4 && batches[0]?.batchNo === 'BATCH-20261222-0002', batches.map((b) => b.batchNo));
  const b1 = batches.find((b) => b.batchNo === 'BATCH-20261220-0001');
  const b2 = batches.find((b) => b.batchNo === 'BATCH-20261218-0001');
  const b3 = batches.find((b) => b.batchNo === 'BATCH-20261222-0001');
  const b4 = batches.find((b) => b.batchNo === 'BATCH-20261222-0002');
  check('批次统计：BATCH-20261220-0001 PARTIAL_FAILED 8/6/2 → 75%', b1?.status === 'PARTIAL_FAILED' && b1?.totalRuns === 8 && b1?.succeededRuns === 6 && b1?.failedRuns === 2 && b1?.successRate === 75 && b1?.evaluationRuleName === '抓取评测规则 v1' && b1?.createdBy?.name === '陈研发', b1);
  check('批次统计：BATCH-20261218-0001 COMPLETED 6/6/0 → 100%', b2?.status === 'COMPLETED' && b2?.totalRuns === 6 && b2?.succeededRuns === 6 && b2?.failedRuns === 0 && b2?.successRate === 100, b2);
  check('批次统计：BATCH-20261222-0001 RUNNING 5/3/0 → 60%', b3?.status === 'RUNNING' && b3?.totalRuns === 5 && b3?.succeededRuns === 3 && b3?.failedRuns === 0 && b3?.successRate === 60, b3);
  check('批次统计：BATCH-20261222-0002 QUEUED 0 runs → successRate=null', b4?.status === 'QUEUED' && b4?.totalRuns === 0 && b4?.successRate === null, b4);
  const vbFilter = await op.req('GET', '/api/v1/virtual-batches?status=PARTIAL_FAILED');
  check('虚拟批次筛选 status=PARTIAL_FAILED → 1 条', vbFilter.json?.data?.length === 1, vbFilter.json?.data?.length);
  const b1Detail = await op.req('GET', `/api/v1/virtual-batches/${b1.id}`);
  const bd1 = b1Detail.json?.data;
  check('批次详情：8 runs 含 scenarioName/sampleName/durationMs/failureReason/attempt', bd1?.runs?.length === 8 && bd1.runs.every((r) => r.runNo && r.scenarioName && r.sampleName && typeof r.attempt === 'number') && bd1.runs.filter((r) => r.status === 'FAILED').length === 2, bd1?.runs?.length);
  check('failureReasons 聚合：样件滑落×1、定位超时×1', bd1?.failureReasons?.length === 2 && bd1.failureReasons.some((f) => f.reason === '样件滑落' && f.count === 1) && bd1.failureReasons.some((f) => f.reason === '定位超时' && f.count === 1), bd1?.failureReasons);
  const b3Detail = await op.req('GET', `/api/v1/virtual-batches/${b3.id}`);
  check('RUNNING 批次 runs 状态：3 SUCCEEDED / 1 RUNNING / 1 QUEUED', ['SUCCEEDED', 'RUNNING', 'QUEUED'].every((s) => b3Detail.json?.data?.runs?.some((r) => r.status === s)), b3Detail.json?.data?.runs?.map((r) => r.status));
  const vb404 = await op.req('GET', '/api/v1/virtual-batches/00000000-0000-4000-8000-000000000000');
  check('虚拟批次不存在 → 404', vb404.status === 404);

  const usersOp = await op.req('GET', '/api/v1/users?page=1&pageSize=100');
  check('用户列表 6 人（含 isActive/createdAt/lastLoginAt/role/permissions）', usersOp.status === 200 && usersOp.json?.data?.length === 6 && usersOp.json.data.every((u) => typeof u.isActive === 'boolean' && isIso(u.createdAt) && u.role?.code && Array.isArray(u.permissions)), usersOp.json?.data?.length);
  const usersSearch = await op.req('GET', '/api/v1/users?search=陈');
  check('用户 search=陈 → 陈研发', usersSearch.json?.data?.length === 1 && usersSearch.json.data[0].username === 'researcher', usersSearch.json?.data?.map((u) => u.username));
  const usersManager = await manager.req('GET', '/api/v1/users');
  check('manager（user:read）可查看用户', usersManager.status === 200);
  const usersExperimenter = await experimenter.req('GET', '/api/v1/users');
  check('experimenter 无 user:read → 403 FORBIDDEN', usersExperimenter.status === 403 && usersExperimenter.json?.error?.code === 'FORBIDDEN', usersExperimenter.status);

  const auditsOp = await op.req('GET', '/api/v1/audit-logs?page=1&pageSize=5');
  check('审计日志分页 + 倒序 + DTO 字段齐全', auditsOp.status === 200 && auditsOp.json?.data?.length === 5 && auditsOp.json.data.every((a) => a.actorName && a.actorRole && a.action && a.entityType && a.summary && isIso(a.createdAt)) && auditsOp.json?.meta?.total >= 50, { total: auditsOp.json?.meta?.total });
  const auditsByApp = await op.req('GET', `/api/v1/audit-logs?entityType=ExperimentApplication&entityId=${interruptedApp.id}&pageSize=100`);
  check('审计按 entityType+entityId 过滤：中断申请含 create/schedule/start/interrupt', ['experiment.create', 'experiment.schedule', 'experiment.start', 'experiment.interrupt'].every((act) => auditsByApp.json?.data?.some((a) => a.action === act)), auditsByApp.json?.data?.map((a) => a.action));
  const auditsSearch = await op.req('GET', '/api/v1/audit-logs?search=驳回');
  check('审计 search=驳回 命中', (auditsSearch.json?.data?.length ?? 0) >= 1);
  const auditsExperimenter = await experimenter.req('GET', '/api/v1/audit-logs');
  check('experimenter 无 audit:read → 403', auditsExperimenter.status === 403);
  const auditsManager = await manager.req('GET', '/api/v1/audit-logs');
  check('manager（audit:read）可查看审计', auditsManager.status === 200);

  /* ====================================================================== */
  section('3. 设备新增/维护（device:write + 自动编号/默认能力/维护记录/审计）');
  /* ====================================================================== */
  const expCreateDev = await experimenter.req('POST', '/api/v1/devices', { body: { name: '越权设备', type: 'CAMERA', labAreaId: areaA.id } });
  check('experimenter 无 device:write → 403', expCreateDev.status === 403, expCreateDev.status);
  const newDevRes = await op.req('POST', '/api/v1/devices', { body: { name: '测试视觉相机', type: 'CAMERA', labAreaId: areaA.id, model: 'TestCam X1', maintenanceOwner: '李现场' } });
  const newDev = newDevRes.json?.data;
  check('新增设备 → 201，编号 DEV-A-07', newDevRes.status === 201 && newDev?.code === 'DEV-A-07', { status: newDevRes.status, code: newDev?.code });
  check('新增设备：默认 AVAILABLE/ONLINE + 默认能力 VISUAL_INSPECTION + 位置在画布内', newDev?.status === 'AVAILABLE' && newDev?.connectivity === 'ONLINE' && newDev?.capabilities?.length === 1 && newDev.capabilities[0].code === 'VISUAL_INSPECTION' && newDev.positionX >= 0 && newDev.positionX <= 1000 && newDev.positionY >= 0 && newDev.positionY <= 620, newDev);
  const newDevAudit = await op.req('GET', `/api/v1/audit-logs?entityType=Device&entityId=${newDev.id}`);
  check('新增设备写审计 device.create', newDevAudit.json?.data?.some((a) => a.action === 'device.create' && a.actorName === '王运营'), newDevAudit.json?.data?.map((a) => a.action));
  const patchMaint = await op.req('PATCH', `/api/v1/devices/${newDev.id}`, { body: { status: 'MAINTENANCE' } });
  check('PATCH 设备 → MAINTENANCE（200），twin 中状态同步', patchMaint.status === 200 && patchMaint.json?.data?.status === 'MAINTENANCE', patchMaint.json?.data?.status);
  const twinAfterMaint = await op.req('GET', '/api/v1/twin/map');
  const devInTwin = twinAfterMaint.json?.data?.devices?.find((x) => x.code === 'DEV-A-07');
  check('twin/map 反映新增设备 DEV-A-07 维护状态', devInTwin?.status === 'MAINTENANCE', devInTwin?.status);
  const patchBack = await op.req('PATCH', `/api/v1/devices/${newDev.id}`, { body: { status: 'AVAILABLE', name: '测试视觉相机（已恢复）', positionX: 880, positionY: 560 } });
  check('PATCH 设备恢复 AVAILABLE + 改名 + 改位置', patchBack.status === 200 && patchBack.json?.data?.status === 'AVAILABLE' && patchBack.json?.data?.name === '测试视觉相机（已恢复）' && patchBack.json?.data?.positionX === 880 && patchBack.json?.data?.positionY === 560, patchBack.json?.data);
  const patchAudit = await op.req('GET', `/api/v1/audit-logs?entityType=Device&entityId=${newDev.id}`);
  check('PATCH 写审计 device.update（维护 + 恢复共 ≥2 条）', patchAudit.json?.data?.filter((a) => a.action === 'device.update').length >= 2, patchAudit.json?.data?.map((a) => a.action));
  const patchEmpty = await op.req('PATCH', `/api/v1/devices/${newDev.id}`, { body: {} });
  check('PATCH 设备空 body → 400 VALIDATION_ERROR', patchEmpty.status === 400 && patchEmpty.json?.error?.code === 'VALIDATION_ERROR', patchEmpty.json?.error?.code);
  const patchBadStatus = await op.req('PATCH', `/api/v1/devices/${newDev.id}`, { body: { status: 'BROKEN' } });
  check('PATCH 设备非法状态 → 400 VALIDATION_ERROR', patchBadStatus.status === 400 && patchBadStatus.json?.error?.code === 'VALIDATION_ERROR', patchBadStatus.json?.error?.code);
  const patchForbidden = await experimenter.req('PATCH', `/api/v1/devices/${newDev.id}`, { body: { name: '越权改名' } });
  check('experimenter PATCH 设备 → 403', patchForbidden.status === 403, patchForbidden.status);
  const patch404 = await op.req('PATCH', '/api/v1/devices/00000000-0000-4000-8000-000000000000', { body: { name: '不存在设备' } });
  check('PATCH 不存在设备 → 404', patch404.status === 404);

  /* ====================================================================== */
  section('4. 实验申请创建校验 + 生命周期（中断→核实→异常结束 / 取消 / 驳回）');
  /* ====================================================================== */
  const tplById = Object.fromEntries(templates.map((t) => [t.id, t]));
  const tpl1 = templates.find((t) => t.code === 'TPL-001');
  const tpl2 = templates.find((t) => t.code === 'TPL-002');
  const tpl3 = templates.find((t) => t.code === 'TPL-003');
  const flowOf = (tpl, version) => tpl.flowVersions.find((f) => f.version === version);
  const algoBy = (name, version) => lk.algorithms.find((a) => a.name === name && a.version === version);
  const sampleBy = (code) => lk.samples.find((s) => s.code === code);
  const alg12 = algoBy('抓取策略', '1.2.0');
  const alg13 = algoBy('抓取策略', '1.3.0');
  const algVisual = algoBy('视觉复核模型', '0.9.1');
  const smp1 = sampleBy('SMP-001');
  const smp4 = sampleBy('SMP-004');

  const baseCreate = {
    name: '验证用实验申请',
    templateId: tpl1.id,
    flowVersionId: flowOf(tpl1, '1.2').id,
    algorithmVersionId: alg12.id,
    sampleId: smp1.id,
    labAreaId: areaA.id,
    priority: 'P2',
    plannedStartAt: '2026-12-22T14:30:00+08:00',
    note: '自动化冒烟验证创建',
  };

  const createBadAlgo = await experimenter.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '非法算法申请', algorithmVersionId: alg13.id } });
  check('创建校验：算法 PENDING_REVIEW → 400 VALIDATION_ERROR', createBadAlgo.status === 400 && createBadAlgo.json?.error?.code === 'VALIDATION_ERROR' && String(createBadAlgo.json?.error?.message).includes('APPROVED'), createBadAlgo.json?.error);
  const createBadFlow = await experimenter.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '非法流程申请', flowVersionId: flowOf(tpl1, '1.0').id } });
  check('创建校验：流程 RETIRED → 400', createBadFlow.status === 400 && String(createBadFlow.json?.error?.message).includes('PUBLISHED'), createBadFlow.json?.error?.message);
  const createBadFlowMismatch = await experimenter.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '流程模板不匹配', flowVersionId: flowOf(tpl2, '1.1').id } });
  check('创建校验：流程不属于模板 → 400', createBadFlowMismatch.status === 400 && String(createBadFlowMismatch.json?.error?.message).includes('不属于'), createBadFlowMismatch.json?.error?.message);
  const createBadScope = await experimenter.req('POST', '/api/v1/experiment-applications', {
    body: { name: '越界算法申请', templateId: tpl3.id, flowVersionId: flowOf(tpl3, '1.0').id, algorithmVersionId: algVisual.id, sampleId: sampleBy('SMP-003').id, labAreaId: areaB.id, priority: 'P2' },
  });
  check('创建校验：算法 approvalScope 不含 B 区 → 400', createBadScope.status === 400 && String(createBadScope.json?.error?.message).includes('适用范围'), createBadScope.json?.error?.message);
  const createBadTemplate = await experimenter.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '模板不存在', templateId: '00000000-0000-4000-8000-000000000000' } });
  check('创建校验：模板不存在 → 400（details 含 templateId）', createBadTemplate.status === 400 && createBadTemplate.json?.error?.details?.some((d) => d.path?.includes('templateId')), createBadTemplate.json?.error);
  const createForbidden = await manager.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '越权创建' } });
  check('manager 无 experiment:create → 403', createForbidden.status === 403, createForbidden.status);

  // 申请 A：实验人员创建；operator 排期/开工；field 中断/核实异常结束
  const createA = await experimenter.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '验证用-中断异常结束流程', status: 'COMPLETED', applicantId: admin.token } });
  const appA = createA.json?.data;
  check('创建实验申请 → 201，code=EXP-20261222-0008，status=PENDING', createA.status === 201 && appA?.code === 'EXP-20261222-0008' && appA?.status === 'PENDING', { status: createA.status, code: appA?.code, st: appA?.status });
  check('创建：客户端传入的 status/applicantId 被忽略（申请人仍为当前用户赵实验）', appA?.status === 'PENDING' && appA?.applicant?.name === '赵实验', { st: appA?.status, applicant: appA?.applicant });
  check('创建：返回 DetailDTO 空集合 + allowedActions + safetyNotice', appA?.run === null && Array.isArray(appA?.steps) && appA.steps.length === 0 && Array.isArray(appA?.events) && JSON.stringify(appA?.allowedActions) === JSON.stringify(['REQUEST_CANCEL']) && appA?.safetyNotice === SAFETY_NOTICE, { run: appA?.run, allowed: appA?.allowedActions });
  check('创建：审计 experiment.create 已写入且详情 auditLogs 含之', appA?.auditLogs?.some((a) => a.action === 'experiment.create') && appA.auditLogs[0].actorName === '赵实验', appA?.auditLogs?.map((a) => a.action));
  check('创建：日期编号按当日（EXP-20261222-0008）', /^EXP-\d{8}-\d{4}$/.test(appA?.code ?? ''));

  const expRejectByExp = await experimenter.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'REJECT', note: '越权驳回' } });
  check('experimenter 执行 REJECT（无 experiment:schedule）→ 403', expRejectByExp.status === 403, expRejectByExp.status);
  const invalidAction = await op.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'FLY' } });
  check('动作不存在 → 400 VALIDATION_ERROR', invalidAction.status === 400 && invalidAction.json?.error?.code === 'VALIDATION_ERROR', invalidAction.json?.error?.code);
  const action404 = await op.req('POST', '/api/v1/experiment-applications/00000000-0000-4000-8000-000000000000/actions', { body: { action: 'SCHEDULE' } });
  check('对不存在申请执行动作 → 404', action404.status === 404, action404.status);
  const startTooEarly = await op.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'START' } });
  check('PENDING 直接 START → 409 CONFLICT（message 含当前状态与允许动作）', startTooEarly.status === 409 && startTooEarly.json?.error?.code === 'CONFLICT' && String(startTooEarly.json?.error?.message).includes('待开工') && String(startTooEarly.json?.error?.message).includes('排期'), startTooEarly.json?.error?.message);

  const schedA = await op.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'SCHEDULE', note: '资源已确认' } });
  check('SCHEDULE → SCHEDULED；allowedActions=[START,REQUEST_CANCEL]', schedA.status === 200 && schedA.json?.data?.status === 'SCHEDULED' && JSON.stringify(schedA.json?.data?.allowedActions) === JSON.stringify(['START', 'REQUEST_CANCEL']), { st: schedA.json?.data?.status, allowed: schedA.json?.data?.allowedActions });
  const startA = await op.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'START' } });
  const startedA = startA.json?.data;
  check('START → RUNNING；创建运行 RUN-20261222-0005', startA.status === 200 && startedA?.status === 'RUNNING' && startedA?.run?.runNo === 'RUN-20261222-0005' && isIso(startedA?.run?.startedAt), { st: startedA?.status, run: startedA?.run?.runNo });
  check('START：按流程创建 5 个步骤，首步 RUNNING 其余 PENDING', startedA?.steps?.length === 5 && startedA.steps[0]?.status === 'RUNNING' && startedA.steps[0]?.code === 'FEED' && startedA.steps.slice(1).every((s) => s.status === 'PENDING') && startedA.steps[0]?.startedAt, startedA?.steps?.map((s) => [s.order, s.code, s.status]));
  check('START：首步派发 DispatchTask（DISPATCHED，取 A 区移动机器人）', startedA?.dispatchTasks?.length === 1 && startedA.dispatchTasks[0]?.status === 'DISPATCHED' && startedA.dispatchTasks[0]?.action === 'DISPATCH' && Boolean(startedA.dispatchTasks[0]?.deviceName) && /^DSP-20261222-\d{4}$/.test(startedA.dispatchTasks[0]?.taskNo ?? ''), startedA?.dispatchTasks);
  check('START allowedActions（operator）=[COMPLETE,REQUEST_CANCEL]', JSON.stringify(startedA?.allowedActions) === JSON.stringify(['COMPLETE', 'REQUEST_CANCEL']), startedA?.allowedActions);

  const failTooEarly = await field.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'FAIL', note: '试图直连失败' } });
  check('RUNNING 直接 FAIL（field）→ 409 CONFLICT（禁止 RUNNING→FAILED 直连）', failTooEarly.status === 409 && failTooEarly.json?.error?.code === 'CONFLICT', failTooEarly.json?.error?.message);
  const opFail = await op.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'FAIL' } });
  check('operator 执行 FAIL（无 experiment:field）→ 403', opFail.status === 403, opFail.status);
  const opCompleteForbidden = await field.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'COMPLETE' } });
  check('field 执行 COMPLETE（无 experiment:schedule）→ 403', opCompleteForbidden.status === 403, opCompleteForbidden.status);
  const afterFailedAttempt = await op.req('GET', `/api/v1/experiment-applications/${appA.id}`);
  check('非法迁移后状态保持 RUNNING', afterFailedAttempt.json?.data?.status === 'RUNNING', afterFailedAttempt.json?.data?.status);

  const interruptA = await field.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'INTERRUPT', note: '抓取过程中设备反馈超时，等待现场核实' } });
  const intA = interruptA.json?.data;
  check('INTERRUPT → INTERRUPTED；第 1 步 WAITING_CONFIRM；中断 PENDING_VERIFY', interruptA.status === 200 && intA?.status === 'INTERRUPTED' && intA?.run?.status === 'INTERRUPTED' && intA?.steps?.[0]?.status === 'WAITING_CONFIRM' && intA?.interruptions?.[0]?.status === 'PENDING_VERIFY' && /^INT-20261222-\d{4}$/.test(intA?.interruptions?.[0]?.code ?? ''), { st: intA?.status, step1: intA?.steps?.[0]?.status, int: intA?.interruptions?.[0] });
  check('INTERRUPT：中断处理器=当前用户李现场；reason 记录备注', intA?.interruptions?.[0]?.handlerName === '李现场' && String(intA?.interruptions?.[0]?.reason).includes('反馈超时'), intA?.interruptions?.[0]);
  check('INTERRUPT allowedActions（field）=[RESUME,FAIL]；audit 含 experiment.interrupt', JSON.stringify(intA?.allowedActions) === JSON.stringify(['RESUME', 'FAIL']) && intA?.auditLogs?.some((a) => a.action === 'experiment.interrupt' && a.actorName === '李现场'), intA?.allowedActions);
  const openAlerts = await op.req('GET', '/api/v1/alerts?status=OPEN&pageSize=100');
  const appAlert = openAlerts.json?.data?.find((a) => a.applicationCode === appA.code && a.title === `实验 ${appA.code} 中断待核对`);
  check('INTERRUPT 生成告警：标题「实验 <code> 中断待核对」、source=EXPERIMENT、关联申请', Boolean(appAlert) && appAlert?.source === 'EXPERIMENT' && ['WARNING', 'CRITICAL'].includes(appAlert?.level) && appAlert?.applicationCode === appA.code, appAlert);
  check('INTERRUPT 告警含当前步骤与原因', Boolean(appAlert) && appAlert.message.includes('步骤 1「送料」') && appAlert.message.includes('反馈超时'), appAlert?.message);

  // 告警处理：OPEN → IN_PROGRESS → (随后 FAIL 自动 RESOLVED) → CLOSED；验证非法回退/同态幂等
  const alertInProgress = await op.req('PATCH', `/api/v1/alerts/${appAlert.id}`, { body: { status: 'IN_PROGRESS' } });
  check('PATCH 告警 OPEN→IN_PROGRESS → 200', alertInProgress.status === 200 && alertInProgress.json?.data?.status === 'IN_PROGRESS' && alertInProgress.json?.data?.resolvedAt === null, alertInProgress.json?.data?.status);
  const alertForbidden = await researcher.req('PATCH', `/api/v1/alerts/${appAlert.id}`, { body: { status: 'RESOLVED' } });
  check('researcher 无 alerts:manage → 403', alertForbidden.status === 403, alertForbidden.status);
  const alertInvalidTarget = await op.req('PATCH', `/api/v1/alerts/${appAlert.id}`, { body: { status: 'OPEN' } });
  check('告警 PATCH 非法目标状态（OPEN 不在 updateAlertSchema）→ 400 VALIDATION_ERROR', alertInvalidTarget.status === 400 && alertInvalidTarget.json?.error?.code === 'VALIDATION_ERROR', alertInvalidTarget.json?.error?.code);

  const resumeA = await field.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'RESUME', note: '现场核实控制模式正常，可继续' } });
  const resumed = resumeA.json?.data;
  check('RESUME → RUNNING；中断 RESOLVED；告警 RESOLVED；新派发 attempt 递增', resumeA.status === 200 && resumed?.status === 'RUNNING' && resumed?.run?.status === 'RUNNING' && resumed?.interruptions?.[0]?.status === 'RESOLVED' && resumed?.interruptions?.[0]?.resolvedAt && resumed?.dispatchTasks?.length === 2 && resumed?.dispatchTasks?.[1]?.status === 'DISPATCHED', { st: resumed?.status, int: resumed?.interruptions?.[0]?.status, tasks: resumed?.dispatchTasks?.map((t) => t.status) });
  const resolvedAlert = await op.req('GET', '/api/v1/alerts?pageSize=100');
  const alertAfterResume = resolvedAlert.json?.data?.find((a) => a.id === appAlert.id);
  check('RESUME 后告警为 RESOLVED 且带 resolvedAt', alertAfterResume?.status === 'RESOLVED' && isIso(alertAfterResume?.resolvedAt), alertAfterResume?.status);

  // 再次中断后 FAIL（异常结束）
  const interruptA2 = await field.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'INTERRUPT', note: '安全联锁触发，等待现场核实' } });
  check('再次 INTERRUPT → INTERRUPTED（生成新中断与 CRITICAL 告警）', interruptA2.status === 200 && interruptA2.json?.data?.status === 'INTERRUPTED' && interruptA2.json?.data?.interruptions?.length === 2, { st: interruptA2.json?.data?.status, ints: interruptA2.json?.data?.interruptions?.length });
  const failA = await field.req('POST', `/api/v1/experiment-applications/${appA.id}/actions`, { body: { action: 'FAIL', note: '现场核实抓取失败，样件损坏，确认异常结束' } });
  const failedA = failA.json?.data;
  check('FAIL → FAILED；run FAILED/endedAt；中断 RESOLVED；当前步骤 FAILED、其余取消', failA.status === 200 && failedA?.status === 'FAILED' && failedA?.run?.status === 'FAILED' && isIso(failedA?.run?.endedAt) && failedA?.interruptions?.every((i) => ['RESOLVED', 'CLOSED'].includes(i.status)) && failedA?.steps?.[0]?.status === 'FAILED' && failedA?.steps?.slice(1).every((s) => ['CANCELLED', 'COMPLETED'].includes(s.status)), { st: failedA?.status, run: failedA?.run?.status, steps: failedA?.steps?.map((s) => s.status), ints: failedA?.interruptions?.map((i) => i.status) });
  check('FAIL 后 allowedActions=[]；审计含 experiment.fail 且 actor=李现场', Array.isArray(failedA?.allowedActions) && failedA.allowedActions.length === 0 && failedA?.auditLogs?.some((a) => a.action === 'experiment.fail' && a.actorName === '李现场'), failedA?.allowedActions);
  const alertsAfterFail = await op.req('GET', '/api/v1/alerts?pageSize=100');
  const appAlertsAfterFail = alertsAfterFail.json?.data?.filter((a) => a.applicationCode === appA.code) ?? [];
  check('FAIL 后该申请关联告警全部 RESOLVED', appAlertsAfterFail.length >= 2 && appAlertsAfterFail.every((a) => a.status === 'RESOLVED' && isIso(a.resolvedAt)), appAlertsAfterFail.map((a) => [a.code, a.status]));
  const closedAlert = await op.req('PATCH', `/api/v1/alerts/${appAlert.id}`, { body: { status: 'CLOSED' } });
  check('PATCH 告警 RESOLVED→CLOSED → 200 且 resolvedAt 更新', closedAlert.status === 200 && closedAlert.json?.data?.status === 'CLOSED' && isIso(closedAlert.json?.data?.resolvedAt), closedAlert.json?.data?.status);
  const sameStateAlert = await op.req('PATCH', `/api/v1/alerts/${appAlert.id}`, { body: { status: 'CLOSED' } });
  check('告警同态 PATCH 幂等 → 200', sameStateAlert.status === 200 && sameStateAlert.json?.data?.status === 'CLOSED', sameStateAlert.status);
  const reopenAlert = await op.req('PATCH', `/api/v1/alerts/${appAlert.id}`, { body: { status: 'IN_PROGRESS' } });
  check('告警 CLOSED→IN_PROGRESS → 409 CONFLICT', reopenAlert.status === 409, reopenAlert.status);
  const alert404 = await op.req('PATCH', '/api/v1/alerts/00000000-0000-4000-8000-000000000000', { body: { status: 'IN_PROGRESS' } });
  check('PATCH 不存在告警 → 404', alert404.status === 404);
  const auditForA = await op.req('GET', `/api/v1/audit-logs?entityType=ExperimentApplication&entityId=${appA.id}&pageSize=100`);
  check('申请 A 审计链完整：create/schedule/start/interrupt/resume/fail', ['experiment.create', 'experiment.schedule', 'experiment.start', 'experiment.interrupt', 'experiment.resume', 'experiment.fail'].every((act) => auditForA.json?.data?.some((a) => a.action === act)), auditForA.json?.data?.map((a) => a.action));

  // 申请 B：取消流（REQUEST_CANCEL → CANCELLING → CONFIRM_CANCEL → CANCELLED）
  const createB = await researcher.req('POST', '/api/v1/experiment-applications', { body: { name: '验证用-取消流程', templateId: tpl2.id, flowVersionId: flowOf(tpl2, '1.1').id, algorithmVersionId: alg12.id, sampleId: smp4.id, labAreaId: areaB.id, priority: 'P3', note: '自动化取消流程验证' } });
  const appB = createB.json?.data;
  check('创建申请 B（B 区模板 2）→ 201，code=EXP-20261222-0009，申请人=陈研发', createB.status === 201 && appB?.code === 'EXP-20261222-0009' && appB?.applicant?.name === '陈研发' && appB?.labArea?.name.includes('B 区'), { st: createB.status, code: appB?.code, applicant: appB?.applicant });
  const startRequestCancel = await op.req('POST', `/api/v1/experiment-applications/${appB.id}/actions`, { body: { action: 'REQUEST_CANCEL' } });
  check('PENDING 直接 REQUEST_CANCEL 允许（→ CANCELLING，无运行）', startRequestCancel.status === 200 && startRequestCancel.json?.data?.status === 'CANCELLING' && startRequestCancel.json?.data?.run === null, { st: startRequestCancel.status, body: startRequestCancel.json?.data?.status });
  const confirmNoRun = await field.req('POST', `/api/v1/experiment-applications/${appB.id}/actions`, { body: { action: 'CONFIRM_CANCEL', note: '无在途动作，快速取消' } });
  const cancelledB = confirmNoRun.json?.data;
  check('CONFIRM_CANCEL（无运行）→ CANCELLED，cancelType=REQUESTED', confirmNoRun.status === 200 && cancelledB?.status === 'CANCELLED' && cancelledB?.cancelType === 'REQUESTED', { st: cancelledB?.status, type: cancelledB?.cancelType });
  check('CANCELLED allowedActions=[]', Array.isArray(cancelledB?.allowedActions) && cancelledB.allowedActions.length === 0);

  // 申请 B2：运行中取消 → 等待停止 → 现场确认取消
  const createB2 = await researcher.req('POST', '/api/v1/experiment-applications', { body: { name: '验证用-运行中取消流程', templateId: tpl2.id, flowVersionId: flowOf(tpl2, '1.1').id, algorithmVersionId: alg12.id, sampleId: smp4.id, labAreaId: areaB.id, priority: 'P3' } });
  const appB2 = createB2.json?.data;
  await op.req('POST', `/api/v1/experiment-applications/${appB2.id}/actions`, { body: { action: 'SCHEDULE' } });
  await op.req('POST', `/api/v1/experiment-applications/${appB2.id}/actions`, { body: { action: 'START' } });
  const reqCancelB2 = await op.req('POST', `/api/v1/experiment-applications/${appB2.id}/actions`, { body: { action: 'REQUEST_CANCEL', note: '计划调整，取消实验' } });
  const cancellingB2 = reqCancelB2.json?.data;
  check('运行中 REQUEST_CANCEL → CANCELLING；cancelType=REQUESTED；run=CANCELLING', reqCancelB2.status === 200 && cancellingB2?.status === 'CANCELLING' && cancellingB2?.cancelType === 'REQUESTED' && cancellingB2?.run?.status === 'CANCELLING', { st: cancellingB2?.status, type: cancellingB2?.cancelType, run: cancellingB2?.run?.status });
  check('REQUEST_CANCEL：创建 OPEN 中断（CANCEL_PENDING）与「取消处理中」告警；派发含 STOP 任务', cancellingB2?.interruptions?.[0]?.status === 'OPEN' && cancellingB2?.dispatchTasks?.some((t) => t.action === 'STOP') && (await op.req('GET', '/api/v1/alerts?pageSize=100')).json?.data?.some((a) => a.applicationCode === appB2.code && a.title.includes('取消处理中') && a.status === 'OPEN'), { ints: cancellingB2?.interruptions?.map((i) => i.status), tasks: cancellingB2?.dispatchTasks?.map((t) => [t.action, t.status]) });
  const confirmB2 = await field.req('POST', `/api/v1/experiment-applications/${appB2.id}/actions`, { body: { action: 'CONFIRM_CANCEL', note: '现场已停止，确认取消' } });
  const cancelledB2 = confirmB2.json?.data;
  check('CONFIRM_CANCEL → CANCELLED；run CANCELLED/endedAt；中断 CLOSED；派发全部 STOPPED', confirmB2.status === 200 && cancelledB2?.status === 'CANCELLED' && cancelledB2?.run?.status === 'CANCELLED' && isIso(cancelledB2?.run?.endedAt) && cancelledB2?.interruptions?.every((i) => i.status === 'CLOSED') && cancelledB2?.dispatchTasks?.every((t) => ['STOPPED', 'COMPLETED'].includes(t.status)), { st: cancelledB2?.status, run: cancelledB2?.run?.status, ints: cancelledB2?.interruptions?.map((i) => i.status), tasks: cancelledB2?.dispatchTasks?.map((t) => t.status) });
  const alertsAfterCancel = (await op.req('GET', '/api/v1/alerts?pageSize=100')).json?.data?.filter((a) => a.applicationCode === appB2.code) ?? [];
  check('CONFIRM_CANCEL 后取消告警 RESOLVED', alertsAfterCancel.length >= 1 && alertsAfterCancel.every((a) => a.status === 'RESOLVED'), alertsAfterCancel.map((a) => [a.code, a.status]));
  const confirmAgain = await field.req('POST', `/api/v1/experiment-applications/${appB2.id}/actions`, { body: { action: 'CONFIRM_CANCEL' } });
  check('CANCELLED 再次 CONFIRM_CANCEL → 409 CONFLICT', confirmAgain.status === 409, confirmAgain.status);

  // 申请 C：驳回（PENDING → CANCELLED，cancelType=REJECTED）
  const createC = await op.req('POST', '/api/v1/experiment-applications', { body: { ...baseCreate, name: '验证用-驳回流程' } });
  const appC = createC.json?.data;
  const rejectC = await op.req('POST', `/api/v1/experiment-applications/${appC.id}/actions`, { body: { action: 'REJECT', note: '样件未齐备，建议改期后重新提交' } });
  const rejectedC = rejectC.json?.data;
  check('REJECT（PENDING）→ CANCELLED，cancelType=REJECTED，cancelReason 记录备注', rejectC.status === 200 && rejectedC?.status === 'CANCELLED' && rejectedC?.cancelType === 'REJECTED' && String(rejectedC?.auditLogs?.[0]?.summary).includes('REJECTED'), { st: rejectedC?.status, type: rejectedC?.cancelType, audit: rejectedC?.auditLogs?.[0]?.summary });
  check('REJECT 审计 action=experiment.reject', rejectedC?.auditLogs?.some((a) => a.action === 'experiment.reject' && a.actorName === '王运营'), rejectedC?.auditLogs?.map((a) => a.action));

  /* ====================================================================== */
  section('5. 算法版本：提交 / 审批（提交人≠批准人）/ 驳回');
  /* ====================================================================== */
  const algList = await op.req('GET', '/api/v1/algorithm-versions?page=1&pageSize=100');
  check('算法列表 5 条，倒序（首条 新算法 v2.0.0 DRAFT）', algList.status === 200 && algList.json?.data?.length === 5 && algList.json.data[0]?.version === '2.0.0' && algList.json.data[0]?.status === 'DRAFT', algList.json?.data?.map((a) => `${a.name} v${a.version}:${a.status}`));
  const algApproved = await op.req('GET', '/api/v1/algorithm-versions?status=APPROVED');
  check('算法筛选 status=APPROVED → 2 条', algApproved.json?.data?.length === 2, algApproved.json?.data?.length);
  const algSearch = await op.req('GET', '/api/v1/algorithm-versions?search=抓取');
  check('算法 search=抓取 → 3 条', algSearch.json?.data?.length === 3, algSearch.json?.data?.length);
  const algVisualObj = algList.json.data.find((a) => a.name === '视觉复核模型');
  check('算法 DTO：已批准版本含提交人/批准人/评测依据/适用范围，且提交人≠批准人', algList.json.data.filter((a) => a.status === 'APPROVED').every((a) => a.submittedBy?.name && a.approvedBy?.name && a.submittedBy.id !== a.approvedBy.id && a.evaluationBasis && a.approvalScope && isIso(a.approvedAt)), algList.json.data.filter((a) => a.status === 'APPROVED').map((a) => [a.submittedBy?.name, a.approvedBy?.name]));

  const algForbiddenCreate = await experimenter.req('POST', '/api/v1/algorithm-versions', { body: { name: '越权算法', version: '1.0.0' } });
  check('experimenter 无 algorithm:create → 403', algForbiddenCreate.status === 403, algForbiddenCreate.status);
  const algCreate = await researcher.req('POST', '/api/v1/algorithm-versions', { body: { name: '验证用抓取策略', version: '9.9.0', framework: 'PyTorch 2.5', description: '冒烟验证用算法版本', evaluationBasis: '虚拟评测 8 次运行 7 成功', approvalScope: 'A 区 · 抓取与复核实验区；用途：实机复核' } });
  const algNew = algCreate.json?.data;
  check('提交算法版本 → 201，状态 PENDING_REVIEW，提交人=陈研发', algCreate.status === 201 && algNew?.status === 'PENDING_REVIEW' && algNew?.submittedBy?.name === '陈研发' && isIso(algNew?.submittedAt) && algNew?.approvedBy === null, { st: algCreate.status, status: algNew?.status, by: algNew?.submittedBy?.name });
  check('提交写审计 algorithm.submit（actor=陈研发）', (await op.req('GET', `/api/v1/audit-logs?entityType=AlgorithmVersion&entityId=${algNew.id}`)).json?.data?.some((a) => a.action === 'algorithm.submit' && a.actorName === '陈研发'));
  const algDup = await researcher.req('POST', '/api/v1/algorithm-versions', { body: { name: '验证用抓取策略', version: '9.9.0' } });
  check('重复 (name,version) → 409 CONFLICT', algDup.status === 409 && algDup.json?.error?.code === 'CONFLICT', algDup.json?.error?.message);
  const algBadVersion = await researcher.req('POST', '/api/v1/algorithm-versions', { body: { name: '非法版本算法', version: 'v 1.0' } });
  check('算法版本号非法字符 → 400 VALIDATION_ERROR', algBadVersion.status === 400 && algBadVersion.json?.error?.code === 'VALIDATION_ERROR', algBadVersion.status);
  const algReviewByResearcher = await researcher.req('POST', `/api/v1/algorithm-versions/${algNew.id}/review`, { body: { decision: 'APPROVE' } });
  check('researcher 无 algorithm:approve → 403', algReviewByResearcher.status === 403, algReviewByResearcher.status);

  const algAdminCreate = await admin.req('POST', '/api/v1/algorithm-versions', { body: { name: '验证用管理员算法', version: '1.0.0', evaluationBasis: '冒烟验证' } });
  const algAdmin = algAdminCreate.json?.data;
  const algSelfReview = await admin.req('POST', `/api/v1/algorithm-versions/${algAdmin.id}/review`, { body: { decision: 'APPROVE' } });
  check('提交人自审（admin 审核自己提交的版本）→ 403 FORBIDDEN', algSelfReview.status === 403 && algSelfReview.json?.error?.code === 'FORBIDDEN', algSelfReview.json?.error?.message);
  const algApprove = await op.req('POST', `/api/v1/algorithm-versions/${algAdmin.id}/review`, { body: { decision: 'APPROVE', approvalScope: 'B 区 · 移动操作实验区；用途：实机复核', comment: '评测依据充分，限定 B 区使用' } });
  check('operator 批准 → APPROVED，记录 approvedBy/approvedAt/approvalScope', algApprove.status === 200 && algApprove.json?.data?.status === 'APPROVED' && algApprove.json?.data?.approvedBy?.name === '王运营' && isIso(algApprove.json?.data?.approvedAt) && algApprove.json?.data?.approvalScope?.includes('B 区'), algApprove.json?.data?.status);
  const algApproveAudit = await op.req('GET', `/api/v1/audit-logs?entityType=AlgorithmVersion&entityId=${algAdmin.id}`);
  check('批准写审计 algorithm.approve', algApproveAudit.json?.data?.some((a) => a.action === 'algorithm.approve' && a.actorName === '王运营'), algApproveAudit.json?.data?.map((a) => a.action));
  const algReviewAgain = await op.req('POST', `/api/v1/algorithm-versions/${algAdmin.id}/review`, { body: { decision: 'APPROVE' } });
  check('非 PENDING_REVIEW 再审核 → 409 CONFLICT', algReviewAgain.status === 409 && algReviewAgain.json?.error?.code === 'CONFLICT', algReviewAgain.status);

  const algToReject = (await researcher.req('POST', '/api/v1/algorithm-versions', { body: { name: '验证用驳回算法', version: '0.1.0', description: '原描述', evaluationBasis: '仅有 2 次评测' } })).json?.data;
  const algReject = await op.req('POST', `/api/v1/algorithm-versions/${algToReject.id}/review`, { body: { decision: 'REJECT', comment: '评测依据不足，需补充遮挡场景结果' } });
  check('operator 驳回 → RETIRED，审核意见写入 description 与审计', algReject.status === 200 && algReject.json?.data?.status === 'RETIRED' && String(algReject.json?.data?.description).includes('【审核驳回】评测依据不足') && algReject.json?.data?.approvedBy === null, { st: algReject.json?.data?.status, desc: algReject.json?.data?.description });
  const algRejectAudit = await op.req('GET', `/api/v1/audit-logs?entityType=AlgorithmVersion&entityId=${algToReject.id}`);
  check('驳回写审计 algorithm.reject', algRejectAudit.json?.data?.some((a) => a.action === 'algorithm.reject' && String(a.summary).includes('验证用驳回算法')), algRejectAudit.json?.data?.map((a) => a.action));
  const algReview404 = await op.req('POST', '/api/v1/algorithm-versions/00000000-0000-4000-8000-000000000000/review', { body: { decision: 'APPROVE' } });
  check('审核不存在算法 → 404', algReview404.status === 404);
  const algBadDecision = await op.req('POST', `/api/v1/algorithm-versions/${algNew.id}/review`, { body: { decision: 'MAYBE' } });
  check('审核 decision 非法 → 400 VALIDATION_ERROR', algBadDecision.status === 400);

  /* ====================================================================== */
  section('6. 权限矩阵抽查');
  /* ====================================================================== */
  const matrix = [
    ['field 查看设备（device:read）', await field.req('GET', '/api/v1/devices'), 200],
    ['field 查看告警（alerts:read）', await field.req('GET', '/api/v1/alerts'), 200],
    ['field 查看用户（无 user:read）', await field.req('GET', '/api/v1/users'), 403],
    ['field 查看审计（无 audit:read）', await field.req('GET', '/api/v1/audit-logs'), 403],
    ['field 创建实验（无 experiment:create）', await field.req('POST', '/api/v1/experiment-applications', { body: baseCreate }), 403],
    ['researcher 查看用户（无 user:read）', await researcher.req('GET', '/api/v1/users'), 403],
    ['researcher 查看审计（无 audit:read）', await researcher.req('GET', '/api/v1/audit-logs'), 403],
    ['researcher 查看告警（alerts:read）', await researcher.req('GET', '/api/v1/alerts'), 200],
    ['experimenter 查看虚拟批次（virtual:read）', await experimenter.req('GET', '/api/v1/virtual-batches'), 200],
    ['experimenter 新建算法（无 algorithm:create）', await experimenter.req('POST', '/api/v1/algorithm-versions', { body: { name: '越权算法2', version: '1.0.0' } }), 403],
    ['manager 查看审计（audit:read）', await manager.req('GET', '/api/v1/audit-logs'), 200],
    ['manager 查看告警（alerts:read）', await manager.req('GET', '/api/v1/alerts'), 200],
    ['manager 创建设备（无 device:write）', await manager.req('POST', '/api/v1/devices', { body: { name: '越权设备X', type: 'OTHER', labAreaId: areaA.id } }), 403],
    ['admin 创建算法（algorithm:create）', await admin.req('POST', '/api/v1/algorithm-versions', { body: { name: '验证用管理员算法2', version: '1.0.0' } }), 201],
  ];
  for (const [label, res, expected] of matrix) {
    check(label, res.status === expected, { got: res.status, expected, error: res.json?.error?.message });
  }

  /* ====================================================================== */
  section('7. 错误码/信封抽查');
  /* ====================================================================== */
  const badJson = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not-json' });
  const badJsonBody = await badJson.json().catch(() => null);
  check('非法 JSON → 400 统一错误信封', badJson.status === 400 && ['BAD_REQUEST', 'VALIDATION_ERROR'].includes(badJsonBody?.error?.code), { status: badJson.status, body: badJsonBody });
  const badQuery = await op.req('GET', '/api/v1/devices?page=0&pageSize=999');
  check('分页参数越界 → 400 VALIDATION_ERROR（details 含 path/message）', badQuery.status === 400 && badQuery.json?.error?.code === 'VALIDATION_ERROR' && Array.isArray(badQuery.json?.error?.details) && badQuery.json.error.details.every((d) => Array.isArray(d.path) && typeof d.message === 'string'), badQuery.json?.error?.details);
  const badStatusFilter = await op.req('GET', '/api/v1/experiment-applications?status=UNKNOWN');
  check('非法枚举筛选 → 400 VALIDATION_ERROR', badStatusFilter.status === 400, badStatusFilter.status);
  const badId = await op.req('GET', '/api/v1/devices/%20');
  check('空/非法路径参数 → 400/404', [400, 404].includes(badId.status), badId.status);

  /* ====================================================================== */
  section('8. 汇总');
  /* ====================================================================== */
  console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项。`);
  if (failures.length > 0) {
    console.log('失败项：');
    for (const name of failures) console.log(`  - ${name}`);
    process.exitCode = 1;
  } else {
    console.log('全部冒烟断言通过 ✅');
  }
}

main().catch((error) => {
  console.error('冒烟验证脚本异常：', error);
  process.exitCode = 1;
});
