#!/usr/bin/env node
/**
 * @lab/api 开发验证脚本（面向 D8 加固后的新权限矩阵 / 严格派发 / 告警状态机 / ALT-03 / 真实归档 / CSRF）。
 *
 * 用法（仓库根目录，后端已启动）：
 *   node apps/api/scripts/verify-api.mjs
 *   API_URL=http://localhost:4100 node apps/api/scripts/verify-api.mjs   # 指定端口（如宿主另起 API）
 *   node apps/api/scripts/verify-api.mjs --keep                          # 保留「验证用-*」与报告（仅调试）
 *
 * 说明：
 *  - 仅创建名称以「验证用-」开头的实验/设备/算法；不修改种子告警/种子设备/种子申请（对种子设备仅做会被拒绝的越权/冲突尝试）。
 *  - 会产生 1 份真实报告文件（写入运行 API 的 STORAGE_DIR/reports）；**脚本结束（含失败/异常）会自动执行
 *    `cleanup-verify-artifacts.ts`**：删除全部「验证用-*」记录 + 本次生成的 report-*.md（不会删种子 4 份报告）。
 *  - CR-25 报告定位：统一按 `STORAGE_DIR/reports/<fileName>`（默认 `apps/api/storage`，可用 STORAGE_DIR 覆盖），
 *    不依赖 DB 中 storageUri（其仅作信息字段）。若 API 运行在 Docker 容器内，报告会写入容器卷——请改用宿主 API 运行
 *    （`API_PORT=4100 pnpm --filter @lab/api start` + `API_URL=http://localhost:4100`），或先
 *    `docker compose cp api:/app/apps/api/storage/reports/. apps/api/storage/reports/` 同步（并手动清容器内本次报告）。
 *  - 退出码：0 全部通过；1 有失败项（自动清理仍会执行）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const KEEP_ARTIFACTS = process.argv.includes('--keep');
const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const API = `${API_URL}/api/v1`;
// CR-25：报告目录与运行 API 的 STORAGE_DIR 对齐（宿主默认 apps/api/storage；可用 STORAGE_DIR 覆盖）
const STORAGE_DIR = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : path.join(REPO_ROOT, 'apps/api/storage');
const STAMP = Date.now().toString(36);
const P = '验证用-';
const results = [];
const state = { appIds: [], deviceIds: [], alertIds: [] };

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function extractCookie(response) {
  const cookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
  for (const raw of cookies) {
    const m = /lab_session=([^;]+)/.exec(raw ?? '');
    if (m) return `lab_session=${m[1]}`;
  }
  return null;
}

async function req(method, url, { body, cookie, token, headers: extra = {} } = {}) {
  const headers = { accept: 'application/json', ...extra };
  if (body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url.startsWith('http') ? url : `${API_URL}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON（/docs HTML） */
  }
  return { status: response.status, json, text, headers: response.headers, response };
}

const pass = (name, res, pred, detail) => {
  const ok = res.status >= 200 && res.status < 300 && (!pred || pred(res.json));
  const text = typeof detail === 'function' ? detail(res.json) : detail;
  check(name, ok, ok ? (text ?? '') : `HTTP ${res.status} ${res.text.slice(0, 220)}`);
  return ok;
};
const expectStatus = (name, res, status, pred) => {
  const ok = res.status === status && (!pred || pred(res.json));
  check(name, ok, ok ? `HTTP ${res.status}` : `期望 ${status}，实际 HTTP ${res.status} ${res.text.slice(0, 220)}`);
  return ok;
};

async function login(username, password, headers = {}) {
  const res = await req('POST', '/api/v1/auth/login', { body: { username, password }, headers });
  if (res.status !== 200) throw new Error(`登录失败 ${username}: HTTP ${res.status} ${res.text.slice(0, 160)}`);
  return { cookie: extractCookie(res.response), token: res.json?.data?.token, user: res.json?.data?.user };
}

async function main() {
  console.log(`\n== verify-api @ ${API_URL} ==\n`);

  /* 1. 健康/未登录/文档 */
  const health = await req('GET', '/health');
  check('GET /health → ok+db up', health.status === 200 && health.json?.status === 'ok' && health.json?.database === 'up', `db=${health.json?.database}`);
  expectStatus('未登录 GET /auth/me → 401', await req('GET', '/api/v1/auth/me'), 401);
  const docsHtml = await req('GET', '/docs');
  check('GET /docs → Swagger UI', docsHtml.status === 200 && /swagger|openapi/i.test(docsHtml.text.slice(0, 400)));
  const docsJson = await req('GET', '/docs/json');
  check('/docs/json 声明 paths', docsJson.status === 200 && Object.keys(docsJson.json?.paths ?? {}).length >= 20, `${Object.keys(docsJson.json?.paths ?? {}).length} paths`);

  /* 2. 登录与权限矩阵（DB 权威） */
  const admin = await login('admin', 'Admin@12345');
  const operator = await login('operator', 'Operator@12345');
  const field = await login('field', 'Field@12345');
  const researcher = await login('researcher', 'Researcher@12345');
  const experimenter = await login('experimenter', 'Experimenter@12345');
  const manager = await login('manager', 'Manager@12345');
  check('登录返回 data.token 且与 Cookie 一致', Boolean(admin.token) && admin.cookie === `lab_session=${admin.token}`);
  const meOf = async (u) => (await req('GET', '/api/v1/auth/me', { token: u.token })).json?.data?.user;
  const meAdmin = await meOf(admin);
  const meField = await meOf(field);
  const meExp = await meOf(experimenter);
  const meRes = await meOf(researcher);
  const meMgr = await meOf(manager);
  const meOp = await meOf(operator);
  check('ADMIN 11 权限且无 create/schedule/approve', meAdmin?.permissions?.length === 11 && !meAdmin.permissions.includes('experiment:create') && !meAdmin.permissions.includes('experiment:schedule') && !meAdmin.permissions.includes('algorithm:approve') && meAdmin.permissions.includes('device:write'));
  check('OPERATOR 无 device:write/experiment:create/confirm_cancel', meOp && !meOp.permissions.includes('device:write') && !meOp.permissions.includes('experiment:create') && !meOp.permissions.includes('experiment:confirm_cancel') && meOp.permissions.includes('experiment:schedule') && meOp.permissions.includes('algorithm:approve'));
  check('FIELD 仅 A 区现场/设备写，无模板/虚拟/算法读', meField && meField.permissions.includes('experiment:field') && meField.permissions.includes('experiment:confirm_cancel') && meField.permissions.includes('device:write') && !meField.permissions.includes('template:read') && !meField.permissions.includes('virtual:read') && !meField.permissions.includes('algorithm:read'));
  check('EXPERIMENTER 5 权限（仅本人申请）', meExp?.permissions?.length === 5 && meExp.permissions.includes('experiment:create') && !meExp.permissions.includes('alerts:read') && !meExp.permissions.includes('virtual:read'));
  check('RESEARCHER 无 device/alerts 读、不可审批', meRes && !meRes.permissions.includes('device:read') && !meRes.permissions.includes('alerts:read') && !meRes.permissions.includes('algorithm:approve') && meRes.permissions.includes('algorithm:create'));
  check('MANAGER 只读 9 权限', meMgr?.permissions?.length === 9 && !meMgr.permissions.includes('device:write') && !meMgr.permissions.includes('alerts:manage'));

  /* 3. CSRF 纵深 */
  expectStatus('登录 Origin 不在白名单 → 403', await req('POST', '/api/v1/auth/login', { body: { username: 'operator', password: 'Operator@12345' }, headers: { origin: 'http://evil.example' } }), 403, (j) => j?.error?.code === 'FORBIDDEN');
  const createBody = (name) => ({
    name: `${P}${name}-${STAMP}`,
    templateId: null,
    flowVersionId: null,
    algorithmVersionId: null,
    sampleId: null,
    labAreaId: null,
    priority: 'P2',
  });
  const lookups = (await req('GET', '/api/v1/lookups', { token: operator.token })).json.data;
  const areaA = lookups.labAreas.find((a) => a.code === 'AREA-A');
  const areaB = lookups.labAreas.find((a) => a.code === 'AREA-B');
  const tpl1 = lookups.templates.find((t) => t.code === 'TPL-001');
  const fv12 = tpl1.flowVersions.find((f) => f.version === '1.2');
  const alg1 = lookups.algorithms.find((a) => a.name === '抓取策略' && a.version === '1.2.0');
  const smp1 = lookups.samples.find((s) => s.code === 'SMP-001');
  const appPayload = (name, area = areaA) => ({
    ...createBody(name),
    templateId: tpl1.id,
    flowVersionId: fv12.id,
    algorithmVersionId: alg1.id,
    sampleId: smp1.id,
    labAreaId: area.id,
  });
  const csrfEvil = await req('POST', '/api/v1/experiment-applications', {
    body: appPayload('CSRF越权'),
    cookie: experimenter.cookie,
    headers: { origin: 'http://evil.example' },
  });
  expectStatus('Cookie 写请求恶意 Origin → 403（不落库）', csrfEvil, 403, (j) => j?.error?.code === 'FORBIDDEN');
  const noOrigin = await req('POST', '/api/v1/experiment-applications', { body: appPayload('实验员E1'), cookie: experimenter.cookie });
  if (pass('Cookie 无 Origin 创建申请（E1）→ 201', noOrigin, (j) => j?.data?.status === 'PENDING')) state.appIds.push(noOrigin.json.data.id);
  const e1 = noOrigin.json?.data;

  /* 4. RBAC 403 边界 */
  const forbiddenCases = [
    ['admin POST /experiment-applications', 'POST', '/api/v1/experiment-applications', admin, appPayload('管理员越权'), 403],
    ['admin SCHEDULE', 'POST', `/api/v1/experiment-applications/${e1?.id}/actions`, admin, { action: 'SCHEDULE' }, 403],
    ['operator POST /devices', 'POST', '/api/v1/devices', operator, { name: `${P}越权设备-${STAMP}`, type: 'CAMERA', labAreaId: areaA.id }, 403],
    ['field GET /experiment-templates', 'GET', '/api/v1/experiment-templates', field, undefined, 403],
    ['field GET /users', 'GET', '/api/v1/users', field, undefined, 403],
    ['researcher GET /devices', 'GET', '/api/v1/devices', researcher, undefined, 403],
    ['researcher GET /alerts', 'GET', '/api/v1/alerts', researcher, undefined, 403],
    ['experimenter GET /alerts', 'GET', '/api/v1/alerts', experimenter, undefined, 403],
    ['experimenter GET /virtual-batches', 'GET', '/api/v1/virtual-batches', experimenter, undefined, 403],
    ['manager POST /devices', 'POST', '/api/v1/devices', manager, { name: `${P}越权设备2-${STAMP}`, type: 'CAMERA', labAreaId: areaA.id }, 403],
  ];
  for (const [label, method, url, u, body, expect] of forbiddenCases) {
    const res = await req(method, url, { token: u.token, body });
    expectStatus(`${label} → ${expect}`, res, expect, (j) => j?.error?.code === 'FORBIDDEN');
  }

  /* 5. 设备：新增/维护/占用保护/数据范围 */
  const createDevice = async (name, overrides = {}) => {
    const res = await req('POST', '/api/v1/devices', {
      token: admin.token,
      body: { name: `${P}设备-${name}-${STAMP}`, type: 'MOBILE_ROBOT', labAreaId: areaA.id, model: 'Verify-Bot', ...overrides },
    });
    if (res.status === 201) state.deviceIds.push(res.json.data.id);
    return res;
  };
  const devRes = await createDevice('移动机器人');
  const dev = devRes.json?.data;
  check('管理员登记 A 区移动机器人 → 201/DEV-A-NN/可用', devRes.status === 201 && /^DEV-A-\d{2}$/.test(dev?.code ?? '') && dev?.status === 'AVAILABLE' && dev?.capabilities?.[0]?.code === 'MOBILE_TRANSPORT', dev?.code);
  expectStatus('PATCH 手动置 OCCUPIED → 400', await req('PATCH', `/api/v1/devices/${dev.id}`, { token: admin.token, body: { status: 'OCCUPIED' } }), 400, (j) => j?.error?.code === 'VALIDATION_ERROR');
  const fieldCreateA = await req('POST', '/api/v1/devices', { token: field.token, body: { name: `${P}设备-现场A-${STAMP}`, type: 'CAMERA', labAreaId: areaA.id } });
  if (pass('FIELD 登记 A 区设备 → 201', fieldCreateA, (j) => j?.data?.labAreaId === areaA.id)) state.deviceIds.push(fieldCreateA.json.data.id);
  expectStatus('FIELD 登记 B 区设备 → 403', await req('POST', '/api/v1/devices', { token: field.token, body: { name: `${P}设备-越权B-${STAMP}`, type: 'CAMERA', labAreaId: areaB.id } }), 403);
  const amr03Id = (await req('GET', '/api/v1/devices?search=AMR-03', { token: admin.token })).json.data[0].id;
  expectStatus('FIELD 改 B 区种子设备（AMR-03）→ 403', await req('PATCH', `/api/v1/devices/${amr03Id}`, { token: field.token, body: { name: `${P}越权改名-${STAMP}` } }), 403);
  expectStatus('管理员改占用中种子设备（AMR-01→AVAILABLE）→ 409', await req('PATCH', `/api/v1/devices/${(await req('GET', '/api/v1/devices?search=AMR-01', { token: admin.token })).json.data[0].id}`, { token: admin.token, body: { status: 'AVAILABLE' } }), 409, (j) => /活跃占用/.test(j?.error?.message ?? ''));
  const toMaint = await req('PATCH', `/api/v1/devices/${dev.id}`, { token: admin.token, body: { status: 'MAINTENANCE' } });
  pass('管理员设备 → MAINTENANCE', toMaint, (j) => j?.data?.status === 'MAINTENANCE');
  const toAvail = await req('PATCH', `/api/v1/devices/${dev.id}`, { token: admin.token, body: { status: 'AVAILABLE' } });
  pass('管理员设备恢复 AVAILABLE', toAvail, (j) => j?.data?.status === 'AVAILABLE');

  /* 6. 完整链路：创建→排期→开工（派发到新设备）→中断→告警严格状态机→恢复（新派发）→关闭→完成（真实报告） */
  const created = await req('POST', '/api/v1/experiment-applications', { token: experimenter.token, body: appPayload('主流程') });
  let app = null;
  if (pass('EXPERIMENTER 创建申请 → 201 PENDING', created, (j) => j?.data?.status === 'PENDING' && j?.data?.applicant?.name === '赵实验')) {
    app = created.json.data;
    state.appIds.push(app.id);
  }
  expectStatus('PENDING 直接 START → 409', await req('POST', `/api/v1/experiment-applications/${app.id}/actions`, { token: operator.token, body: { action: 'START' } }), 409, (j) => j?.error?.details?.currentStatus === 'PENDING');
  const sched = await req('POST', `/api/v1/experiment-applications/${app.id}/actions`, { token: operator.token, body: { action: 'SCHEDULE', note: '验证排期' } });
  pass('OPERATOR 排期 → SCHEDULED', sched, (j) => j?.data?.status === 'SCHEDULED');
  const started = await req('POST', `/api/v1/experiment-applications/${app.id}/actions`, { token: operator.token, body: { action: 'START' } });
  const startedData = started.json?.data;
  pass('OPERATOR 开工 → RUNNING（首步派发到新设备）', started, (j) => j?.data?.status === 'RUNNING' && j?.data?.dispatchTasks?.[0]?.status === 'DISPATCHED' && j?.data?.dispatchTasks?.[0]?.deviceName === dev.name, `run=${startedData?.run?.runNo} device=${startedData?.dispatchTasks?.[0]?.deviceName}`);
  const firstTaskNo = startedData?.dispatchTasks?.[0]?.taskNo;
  check('占用后设备 OCCUPIED', (await req('GET', `/api/v1/devices/${dev.id}`, { token: admin.token })).json?.data?.status === 'OCCUPIED');
  const interrupt = await req('POST', `/api/v1/experiment-applications/${app.id}/actions`, { token: field.token, body: { action: 'INTERRUPT', note: '验证用：现场急停触发安全联锁' } });
  pass('FIELD 中断 → INTERRUPTED + 中断 PENDING_VERIFY', interrupt, (j) => j?.data?.status === 'INTERRUPTED' && j?.data?.interruptions?.[0]?.status === 'PENDING_VERIFY');
  check('中断后设备 OCCUPIED 仍保留（不可被改状态）', (await req('GET', `/api/v1/devices/${dev.id}`, { token: admin.token })).json?.data?.status === 'OCCUPIED' && (await req('PATCH', `/api/v1/devices/${dev.id}`, { token: admin.token, body: { status: 'AVAILABLE' } })).status === 409);
  const alertsAfterInt = (await req('GET', '/api/v1/alerts?status=OPEN&pageSize=50', { token: admin.token })).json?.data ?? [];
  const alert = alertsAfterInt.find((a) => a.applicationCode === app.code);
  if (alert) state.alertIds.push(alert.id);
  check('中断生成 OPEN 告警（含 occurrenceCount/lastOccurredAt）', Boolean(alert) && alert.occurrenceCount === 1 && Boolean(alert.lastOccurredAt), alert?.code);
  expectStatus('告警跳级 OPEN→RESOLVED → 409（带 note）', await req('PATCH', `/api/v1/alerts/${alert.id}`, { token: operator.token, body: { status: 'RESOLVED', note: '尝试跳级' } }), 409, (j) => j?.error?.details?.from === 'OPEN');
  expectStatus('告警跳级 OPEN→CLOSED → 409', await req('PATCH', `/api/v1/alerts/${alert.id}`, { token: operator.token, body: { status: 'CLOSED', note: '尝试跳级' } }), 409);
  pass('告警 OPEN→IN_PROGRESS（带处理说明）', await req('PATCH', `/api/v1/alerts/${alert.id}`, { token: operator.token, body: { status: 'IN_PROGRESS', note: '现场已接单' } }), (j) => j?.data?.status === 'IN_PROGRESS' && j?.data?.resolvedAt === null);

  // ALT-03（D5）：人工标记 RESOLVED（中断仍 PENDING_VERIFY）→ RESOLVED→CLOSED 应 409；失败不落库/不写审计
  const manualResolved = await req('PATCH', `/api/v1/alerts/${alert.id}`, {
    token: operator.token,
    body: { status: 'RESOLVED', note: '验证用：现场核实完成，人工标记解决' },
  });
  pass('告警 IN_PROGRESS→RESOLVED（人工标记，含解决说明）', manualResolved, (j) => j?.data?.status === 'RESOLVED' && j?.data?.resolvedByName === '王运营' && j?.data?.resolutionNote === '验证用：现场核实完成，人工标记解决');
  const closeBlocked = await req('PATCH', `/api/v1/alerts/${alert.id}`, {
    token: operator.token,
    body: { status: 'CLOSED', note: '验证用：中断未核实时尝试关闭' },
  });
  expectStatus('ALT-03：关联中断 PENDING_VERIFY 时 RESOLVED→CLOSED → 409', closeBlocked, 409, (j) => j?.error?.code === 'CONFLICT' && /关联中断/.test(j?.error?.message ?? '') && /尚未核实处理/.test(j?.error?.message ?? '') && j?.error?.details?.interruptionStatus === 'PENDING_VERIFY' && /^INT-/.test(j?.error?.details?.interruptionCode ?? '') && Array.isArray(j?.error?.details?.requiredInterruptionStatuses) && j?.error?.details?.requiredInterruptionStatuses.includes('RESOLVED'));
  const alertAfterBlocked = (await req('GET', '/api/v1/alerts?status=RESOLVED&pageSize=50', { token: admin.token })).json?.data?.find((a) => a.id === alert.id);
  check('ALT-03 拒绝关闭后告警仍为 RESOLVED（无关闭信息）', alertAfterBlocked?.status === 'RESOLVED' && alertAfterBlocked?.closedAt === null && alertAfterBlocked?.closedByName === null);

  const resumed = await req('POST', `/api/v1/experiment-applications/${app.id}/actions`, { token: field.token, body: { action: 'RESUME', note: '验证用：现场核实恢复' } });
  const resumeData = resumed.json?.data;
  const oldTask = resumeData?.dispatchTasks?.find((t) => t.taskNo === firstTaskNo);
  const newTask = resumeData?.dispatchTasks?.find((t) => t.action === 'DISPATCH' && t.taskNo !== firstTaskNo);
  pass('FIELD 恢复 → RUNNING；旧派发 STOPPED、新派发 DISPATCHED（复用设备）', resumed, (j) => j?.data?.status === 'RUNNING' && oldTask?.status === 'STOPPED' && newTask?.status === 'DISPATCHED' && newTask?.deviceName === dev.name, `old=${oldTask?.status} new=${newTask?.status}`);
  const resumeAudit = (await req('GET', `/api/v1/audit-logs?entityType=ExperimentApplication&entityId=${app.id}&pageSize=50`, { token: admin.token })).json?.data ?? [];
  const resumeEntry = resumeAudit.find((a) => a.action === 'experiment.resume');
  check('RESUME 审计含 previousDispatchKey 与旧派发停止', Boolean(resumeEntry) && /previousDispatchKey=/.test(resumeEntry.summary) && /停止旧派发 1 条/.test(resumeEntry.summary), resumeEntry?.summary?.slice(0, 80));
  const alertAfterResume = (await req('GET', '/api/v1/alerts?status=RESOLVED&pageSize=50', { token: admin.token })).json?.data?.find((a) => a.id === alert.id);
  check('RESUME 后中断已解决；人工解决信息保留（已 RESOLVED 不被系统自动覆盖）', alertAfterResume?.status === 'RESOLVED' && alertAfterResume?.resolvedByName === '王运营' && alertAfterResume?.resolutionNote === '验证用：现场核实完成，人工标记解决', alertAfterResume?.resolutionNote?.slice(0, 40));
  const closed = await req('PATCH', `/api/v1/alerts/${alert.id}`, { token: operator.token, body: { status: 'CLOSED', note: '验证用：复核关闭' } });
  pass('ALT-03 满足后 RESOLVED→CLOSED（关闭说明写入，不覆盖解决信息）', closed, (j) => j?.data?.status === 'CLOSED' && j?.data?.closeNote === '验证用：复核关闭' && j?.data?.resolvedByName === '王运营' && j?.data?.resolutionNote === '验证用：现场核实完成，人工标记解决' && Boolean(j?.data?.closedAt));
  const complete = await req('POST', `/api/v1/experiment-applications/${app.id}/actions`, { token: operator.token, body: { action: 'COMPLETE' } });
  const completeData = complete.json?.data;
  pass('OPERATOR 完成 → COMPLETED（步骤全部完成）', complete, (j) => j?.data?.status === 'COMPLETED' && j?.data?.run?.status === 'COMPLETED' && j?.data?.steps?.every((s) => s.status === 'COMPLETED'));
  const completeAudit = (await req('GET', `/api/v1/audit-logs?entityType=ExperimentApplication&entityId=${app.id}&pageSize=50`, { token: admin.token })).json?.data?.find((a) => a.action === 'experiment.complete');
  check('COMPLETE 审计记录强制完成 5 步与真实报告', Boolean(completeAudit) && /强制完成 5 步/.test(completeAudit.summary) && /真实归档报告/.test(completeAudit.summary) && /资料完整率 100%/.test(completeAudit.summary), completeAudit?.summary?.slice(0, 90));
  const reportAsset = completeData?.assets?.find((a) => a.assetType === 'RESULT');
  const reportPath = reportAsset ? path.join(STORAGE_DIR, 'reports', reportAsset.fileName) : '';
  const reportExists = Boolean(reportPath) && existsSync(reportPath);
  let reportOk = false;
  let reportDetail = '';
  if (reportExists) {
    const content = readFileSync(reportPath, 'utf8');
    const size = Buffer.byteLength(content, 'utf8');
    const sha = createHash('sha256').update(content, 'utf8').digest('hex');
    reportOk = reportAsset.sizeBytes === size && content.includes(app.code) && content.includes('强制完成说明') && content.includes('结论：通过（PASS）') && /^[a-f0-9]{64}$/.test(sha);
    reportDetail = `${reportAsset.fileName} ${size}B sha256=${sha.slice(0, 12)}…`;
  }
  check(
    'COMPLETE 生成真实本地报告文件（存在/字节数一致/强制完成说明）',
    reportOk,
    reportDetail ||
      `缺失 ${reportPath}（若 API 运行在 Docker 容器内，报告在容器卷；请改用宿主 API 运行 verify，或先 docker compose cp api:/app/apps/api/storage/reports/. apps/api/storage/reports/ 同步）`,
  );
  check('完成后设备释放回 AVAILABLE', (await req('GET', `/api/v1/devices/${dev.id}`, { token: admin.token })).json?.data?.status === 'AVAILABLE');

  /* 6b. 资源释放后可再次派发 + FAIL 自动解决告警（系统自动；CR-04 队列收口由集成测试直查 DB 覆盖） */
  const e4Res = await req('POST', '/api/v1/experiment-applications', { token: experimenter.token, body: appPayload('异常结束E4') });
  if (pass('EXPERIMENTER 创建 E4 → 201', e4Res, (j) => j?.data?.status === 'PENDING')) state.appIds.push(e4Res.json.data.id);
  const e4 = e4Res.json?.data;
  pass('OPERATOR 排期 E4', await req('POST', `/api/v1/experiment-applications/${e4.id}/actions`, { token: operator.token, body: { action: 'SCHEDULE' } }), (j) => j?.data?.status === 'SCHEDULED');
  pass(
    'OPERATOR 开工 E4（释放后的设备可再次派发）',
    await req('POST', `/api/v1/experiment-applications/${e4.id}/actions`, { token: operator.token, body: { action: 'START' } }),
    (j) => j?.data?.status === 'RUNNING' && j?.data?.dispatchTasks?.[0]?.status === 'DISPATCHED' && j?.data?.dispatchTasks?.[0]?.deviceName === dev.name,
  );
  pass(
    'FIELD 中断 E4',
    await req('POST', `/api/v1/experiment-applications/${e4.id}/actions`, { token: field.token, body: { action: 'INTERRUPT', note: '验证用：E4 模拟失联' } }),
    (j) => j?.data?.status === 'INTERRUPTED' && j?.data?.interruptions?.[0]?.status === 'PENDING_VERIFY',
  );
  const e4Alert = (await req('GET', '/api/v1/alerts?status=OPEN&pageSize=50', { token: admin.token })).json?.data?.find((a) => a.applicationCode === e4.code);
  check('E4 中断生成 OPEN 告警', Boolean(e4Alert) && e4Alert.status === 'OPEN', e4Alert?.code);
  pass(
    'FIELD 异常结束 E4 → FAILED',
    await req('POST', `/api/v1/experiment-applications/${e4.id}/actions`, { token: field.token, body: { action: 'FAIL', note: '验证用：E4 现场核实不可继续' } }),
    (j) => j?.data?.status === 'FAILED' && j?.data?.interruptions?.every((i) => i.status === 'RESOLVED'),
  );
  const e4AlertAfter = (await req('GET', '/api/v1/alerts?status=RESOLVED&pageSize=50', { token: admin.token })).json?.data?.find((a) => a.id === e4Alert?.id);
  check(
    'FAIL 自动解决告警（系统自动 + 系统原因，不覆盖已关闭）',
    e4AlertAfter?.status === 'RESOLVED' && e4AlertAfter?.resolvedByName === '系统自动' && /系统自动解决/.test(e4AlertAfter?.resolutionNote ?? '') && /异常结束/.test(e4AlertAfter?.resolutionNote ?? ''),
    e4AlertAfter?.resolutionNote?.slice(0, 50),
  );
  check('FAIL 后设备再次释放回 AVAILABLE', (await req('GET', `/api/v1/devices/${dev.id}`, { token: admin.token })).json?.data?.status === 'AVAILABLE');

  /* 7. 对象级授权（IDOR）与 FIELD 实验区范围 */
  const e2Res = await req('POST', '/api/v1/experiment-applications', { token: researcher.token, body: appPayload('研发E2') });
  if (pass('RESEARCHER 创建申请（E2）→ 201', e2Res, (j) => j?.data?.status === 'PENDING')) state.appIds.push(e2Res.json.data.id);
  const e2 = e2Res.json?.data;
  const expListOther = await req('GET', `/api/v1/experiment-applications?page=1&pageSize=100&search=${encodeURIComponent(e2.code)}`, { token: experimenter.token });
  check('EXPERIMENTER 列表搜索他人申请 → 0 条（仅本人）', expListOther.status === 200 && expListOther.json?.data?.length === 0 && expListOther.json?.meta?.total === 0);
  const readOther = await req('GET', `/api/v1/experiment-applications/${e2.id}`, { token: experimenter.token });
  expectStatus('EXPERIMENTER 读他人申请详情 → 403 统一文案', readOther, 403, (j) => j?.error?.message === '无权访问该实验申请（仅可查看本人申请）');
  expectStatus('EXPERIMENTER 取消他人申请 → 403', await req('POST', `/api/v1/experiment-applications/${e2.id}/actions`, { token: experimenter.token, body: { action: 'REQUEST_CANCEL', note: '越权' } }), 403);
  expectStatus('RESEARCHER 取消他人申请 → 403 统一文案', await req('POST', `/api/v1/experiment-applications/${e1.id}/actions`, { token: researcher.token, body: { action: 'REQUEST_CANCEL', note: '越权' } }), 403, (j) => j?.error?.message === '仅申请人本人或实验运营负责人可申请取消该实验');
  pass('RESEARCHER 可读他人申请（单项目读范围）', await req('GET', `/api/v1/experiment-applications/${e1.id}`, { token: researcher.token }), (j) => j?.data?.id === e1.id);
  const seedBApp = (await req('GET', '/api/v1/experiment-applications?search=EXP-20261222-0003', { token: operator.token })).json?.data?.[0];
  expectStatus('FIELD 对 B 区 RUNNING 申请 INTERRUPT → 403（区范围）', await req('POST', `/api/v1/experiment-applications/${seedBApp.id}/actions`, { token: field.token, body: { action: 'INTERRUPT', note: '越区' } }), 403, (j) => /所辖实验区/.test(j?.error?.message ?? ''));
  pass('OPERATOR 代申请人取消 E1 → CANCELLING', await req('POST', `/api/v1/experiment-applications/${e1.id}/actions`, { token: operator.token, body: { action: 'REQUEST_CANCEL', note: '验证用：运营代取消' } }), (j) => j?.data?.status === 'CANCELLING');
  expectStatus('OPERATOR 确认取消 → 403（新矩阵无 confirm_cancel）', await req('POST', `/api/v1/experiment-applications/${e1.id}/actions`, { token: operator.token, body: { action: 'CONFIRM_CANCEL' } }), 403);
  pass('FIELD 确认取消 A 区 E1 → CANCELLED', await req('POST', `/api/v1/experiment-applications/${e1.id}/actions`, { token: field.token, body: { action: 'CONFIRM_CANCEL', note: '验证用：现场确认取消' } }), (j) => j?.data?.status === 'CANCELLED' && j?.data?.run === null);

  /* 8. 快速取消（PENDING 无运行） */
  const e3Res = await req('POST', '/api/v1/experiment-applications', { token: experimenter.token, body: appPayload('快速取消E3') });
  if (e3Res.status === 201) state.appIds.push(e3Res.json.data.id);
  const e3 = e3Res.json?.data;
  pass('EXPERIMENTER 本人申请取消 E3 → CANCELLING', await req('POST', `/api/v1/experiment-applications/${e3.id}/actions`, { token: experimenter.token, body: { action: 'REQUEST_CANCEL', note: '验证用：快速取消' } }), (j) => j?.data?.status === 'CANCELLING' && j?.data?.run === null);
  pass('FIELD 确认取消 E3 → CANCELLED', await req('POST', `/api/v1/experiment-applications/${e3.id}/actions`, { token: field.token, body: { action: 'CONFIRM_CANCEL' } }), (j) => j?.data?.status === 'CANCELLED');

  /* 9. 算法提交/审批（R2 提交、R3 审批；提交人≠批准人；ADMIN 不参与） */
  const algName = `${P}算法-${STAMP}`;
  const algCreate = await req('POST', '/api/v1/algorithm-versions', { token: researcher.token, body: { name: algName, version: '1.0.0', framework: 'PyTorch', description: '验证用', evaluationBasis: '离线评测 100 例', approvalScope: '全部实验区' } });
  const alg = algCreate.json?.data;
  pass('RESEARCHER 提交算法 → 201 PENDING_REVIEW', algCreate, (j) => j?.data?.status === 'PENDING_REVIEW' && j?.data?.submittedBy?.name === '陈研发', alg?.id ? 'created' : '');
  expectStatus('RESEARCHER 自审 → 403', await req('POST', `/api/v1/algorithm-versions/${alg.id}/review`, { token: researcher.token, body: { decision: 'APPROVE' } }), 403);
  expectStatus('ADMIN 审批 → 403', await req('POST', `/api/v1/algorithm-versions/${alg.id}/review`, { token: admin.token, body: { decision: 'APPROVE' } }), 403);
  pass('OPERATOR 批准 → APPROVED', await req('POST', `/api/v1/algorithm-versions/${alg.id}/review`, { token: operator.token, body: { decision: 'APPROVE', comment: '验证用：同意', approvalScope: '全部实验区' } }), (j) => j?.data?.status === 'APPROVED' && j?.data?.approvedBy?.name === '王运营');
  expectStatus('APPROVED 后再审 → 409', await req('POST', `/api/v1/algorithm-versions/${alg.id}/review`, { token: operator.token, body: { decision: 'REJECT' } }), 409);

  /* 10. 仪表盘收敛 / 稳定排序 / 415 */
  const dashExp = (await req('GET', '/api/v1/dashboard/summary', { token: experimenter.token })).json?.data;
  check('仪表盘：EXPERIMENTER 无告警/虚拟数据（空且 0），申请仅本人', Array.isArray(dashExp?.openAlerts) && dashExp.openAlerts.length === 0 && dashExp.stats.openAlerts === 0 && dashExp.runningBatches.length === 0 && dashExp.stats.runningBatches === 0 && dashExp.recentApplications.every((a) => a.applicant?.name === '赵实验'));
  const dashRes = (await req('GET', '/api/v1/dashboard/summary', { token: researcher.token })).json?.data;
  check('仪表盘：RESEARCHER 设备统计为 0、无告警数据', dashRes?.stats?.devicesTotal === 0 && Object.values(dashRes.devicesByStatus).every((v) => v === 0) && dashRes.stats.openAlerts === 0 && dashRes.openAlerts.length === 0);
  const dashField = (await req('GET', '/api/v1/dashboard/summary', { token: field.token })).json?.data;
  check('仪表盘：FIELD 无虚拟/模板数据（0），有告警与设备读', dashField?.stats?.runningBatches === 0 && dashField.runningBatches.length === 0 && dashField.stats.publishedTemplates === 0 && dashField.stats.devicesTotal > 0 && dashField.stats.openAlerts > 0);
  const audits = (await req('GET', '/api/v1/audit-logs?page=1&pageSize=30', { token: operator.token })).json?.data ?? [];
  let stable = true;
  for (let i = 1; i < audits.length; i += 1) {
    if (audits[i - 1].createdAt < audits[i].createdAt) stable = false;
    if (audits[i - 1].createdAt === audits[i].createdAt && audits[i - 1].id < audits[i].id) stable = false;
  }
  check('审计列表稳定排序（createdAt desc, id desc）', audits.length > 0 && stable);
  expectStatus('不支持的 Content-Type（application/xml）→ 415', await req('POST', '/api/v1/experiment-applications', { token: experimenter.token, body: '<x/>', headers: { 'content-type': 'application/xml' } }), 415, (j) => j?.error?.code === 'BAD_REQUEST');

  /* 汇总 */
  const failed = results.filter((r) => !r.ok);
  console.log(`\n== 结果：${results.length - failed.length}/${results.length} 通过 ==`);
  if (failed.length > 0) {
    console.log('失败项：');
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`);
    process.exitCode = 1;
  }
}

/**
 * 自动清理：删除全部「验证用-*」数据与本次生成的报告文件（保留种子 4 份报告）；`--keep` 可跳过。
 * 通过 `cleanup-verify-artifacts.ts` 执行（同一 STORAGE_DIR/数据库环境；宿主运行即清宿主报告）。
 */
function autoCleanup() {
  if (KEEP_ARTIFACTS) {
    console.log('\n--keep：跳过自动清理；请手动执行 pnpm --filter @lab/api exec tsx scripts/cleanup-verify-artifacts.ts');
    return;
  }
  console.log('\n-- 自动清理「验证用-*」数据与本次生成的报告文件 --');
  const result = spawnSync('pnpm', ['--filter', '@lab/api', 'exec', 'tsx', 'scripts/cleanup-verify-artifacts.ts'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: process.env,
  });
  if (result.status !== 0) {
    console.error('[verify] 自动清理失败：请手动执行 pnpm --filter @lab/api exec tsx scripts/cleanup-verify-artifacts.ts');
  } else {
    console.log('[verify] 已自动清理「验证用-*」与本次报告文件（种子报告保留）。');
  }
}

main()
  .catch((error) => {
    console.error('\n验证异常：', error?.message ?? error);
    process.exitCode = 1;
  })
  .finally(() => {
    autoCleanup();
  });
