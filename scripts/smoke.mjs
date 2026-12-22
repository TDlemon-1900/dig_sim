#!/usr/bin/env node
/**
 * API 冒烟测试（不依赖测试框架，Node 22+ 原生 fetch）。
 *
 * 用法：
 *   node scripts/smoke.mjs                 # 只读检查（不改数据）
 *   node scripts/smoke.mjs --mutate        # 额外执行：创建实验 → 排期/开工/中断/恢复/完成、算法提交/审批、告警处理
 *   API_URL=http://localhost:4000 node scripts/smoke.mjs
 *
 * 退出码：0 全部通过；1 有失败项。
 */
const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const API = `${API_URL}/api/v1`;
const MUTATE = process.argv.includes('--mutate');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function extractSessionCookie(response) {
  const cookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
  for (const raw of cookies) {
    const match = /lab_session=([^;]+)/.exec(raw ?? '');
    if (match) return `lab_session=${match[1]}`;
  }
  return null;
}

async function request(method, path, { body, cookie, token } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(path.startsWith('http') ? path : `${API_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // 非 JSON 响应（如 /docs HTML）
  }
  return { status: response.status, json, text, headers: response.headers, response };
}

async function login(username, password) {
  const res = await request('POST', '/api/v1/auth/login', { body: { username, password } });
  if (res.status !== 200) {
    throw new Error(`登录失败 ${username}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
  }
  const cookie = extractSessionCookie(res.response);
  return { cookie, user: res.json?.data?.user, raw: res.json };
}

function expectOk(name, res, predicate, detailFn) {
  const ok = res.status >= 200 && res.status < 300 && (!predicate || predicate(res.json));
  const detail = ok ? (detailFn ? detailFn(res.json) : '') : `HTTP ${res.status} ${res.text.slice(0, 240)}`;
  check(name, Boolean(ok), detail);
  return ok;
}

async function main() {
  console.log(`\n== API Smoke @ ${API_URL} ==\n`);

  // 1) 健康检查（无 /api/v1 前缀）
  const health = await request('GET', '/health');
  check(
    'GET /health',
    health.status === 200 && health.json?.status === 'ok' && health.json?.database === 'up',
    health.status === 200 ? `db=${health.json?.database} v=${health.json?.version}` : `HTTP ${health.status}`,
  );

  // 2) 未登录访问受保护接口
  const anon = await request('GET', '/api/v1/auth/me');
  check('未登录 GET /auth/me → 401', anon.status === 401, `HTTP ${anon.status}`);

  // 3) 登录与只读端点
  const admin = await login('admin', 'Admin@12345');
  check('登录 admin（角色 ADMIN）', admin.user?.role?.code === 'ADMIN', `user=${admin.user?.displayName}`);
  check('登录返回 httpOnly Cookie', Boolean(admin.cookie));

  const me = await request('GET', '/api/v1/auth/me', { cookie: admin.cookie });
  expectOk('GET /auth/me（Cookie）', me, (j) => j?.data?.user?.username === 'admin');

  // Bearer 兼容（若登录返回 token 则测试）
  const token = admin.raw?.data?.token ?? admin.raw?.data?.accessToken;
  if (token) {
    const meBearer = await request('GET', '/api/v1/auth/me', { token });
    expectOk('GET /auth/me（Bearer）', meBearer, (j) => j?.data?.user?.username === 'admin');
  }

  const summary = await request('GET', '/api/v1/dashboard/summary', { cookie: admin.cookie });
  expectOk('GET /dashboard/summary', summary, (j) => typeof j?.data?.stats?.applicationsTotal === 'number', (j) => {
    const s = j.data.stats;
    return `实验 ${s.applicationsTotal} / 设备 ${s.devicesOnline}/${s.devicesTotal} / 告警 ${s.openAlerts}`;
  });

  const lookups = await request('GET', '/api/v1/lookups', { cookie: admin.cookie });
  expectOk('GET /lookups', lookups, (j) => Array.isArray(j?.data?.labAreas) && j.data.labAreas.length > 0, (j) => {
    return `实验区 ${j.data.labAreas.length} / 模板 ${j.data.templates?.length} / 算法 ${j.data.algorithms?.length}`;
  });

  const devices = await request('GET', '/api/v1/devices?page=1&pageSize=50', { cookie: admin.cookie });
  expectOk('GET /devices', devices, (j) => Array.isArray(j?.data) && j.data.length > 0, (j) => `共 ${j.meta?.total} 台`);

  const twin = await request('GET', '/api/v1/twin/map', { cookie: admin.cookie });
  expectOk('GET /twin/map', twin, (j) => j?.data?.layout?.width > 0 && Array.isArray(j?.data?.devices) && j.data.devices.length > 0, (j) => {
    return `${j.data.labArea?.name}：设备 ${j.data.devices.length} / 工位 ${j.data.stations.length} / 共享区 ${j.data.sharedRegions.length}`;
  });

  const templates = await request('GET', '/api/v1/experiment-templates', { cookie: admin.cookie });
  expectOk('GET /experiment-templates', templates, (j) => Array.isArray(j?.data) && j.data.length > 0);

  const apps = await request('GET', '/api/v1/experiment-applications?page=1&pageSize=10', { cookie: admin.cookie });
  expectOk('GET /experiment-applications', apps, (j) => Array.isArray(j?.data) && j.data.length > 0, (j) => `共 ${j.meta?.total} 条`);
  if (apps.json?.data?.[0]?.id) {
    const detail = await request('GET', `/api/v1/experiment-applications/${apps.json.data[0].id}`, { cookie: admin.cookie });
    expectOk('GET /experiment-applications/:id', detail, (j) => Array.isArray(j?.data?.allowedActions) && Boolean(j?.data?.safetyNotice));
  }

  const batches = await request('GET', '/api/v1/virtual-batches?page=1&pageSize=10', { cookie: admin.cookie });
  expectOk('GET /virtual-batches', batches, (j) => Array.isArray(j?.data) && j.data.length > 0, (j) => `共 ${j.meta?.total} 批`);
  if (batches.json?.data?.[0]?.id) {
    const batchDetail = await request('GET', `/api/v1/virtual-batches/${batches.json.data[0].id}`, { cookie: admin.cookie });
    expectOk('GET /virtual-batches/:id', batchDetail, (j) => Array.isArray(j?.data?.runs) && Array.isArray(j?.data?.failureReasons));
  }

  const algorithms = await request('GET', '/api/v1/algorithm-versions?page=1&pageSize=20', { cookie: admin.cookie });
  expectOk('GET /algorithm-versions', algorithms, (j) => Array.isArray(j?.data) && j.data.length > 0);

  const alerts = await request('GET', '/api/v1/alerts?page=1&pageSize=20', { cookie: admin.cookie });
  expectOk('GET /alerts', alerts, (j) => Array.isArray(j?.data), (j) => `共 ${j?.meta?.total} 条`);

  const users = await request('GET', '/api/v1/users?page=1&pageSize=20', { cookie: admin.cookie });
  expectOk('GET /users（admin）', users, (j) => Array.isArray(j?.data) && j.data.length >= 6);

  const audit = await request('GET', '/api/v1/audit-logs?page=1&pageSize=20', { cookie: admin.cookie });
  expectOk('GET /audit-logs（admin）', audit, (j) => Array.isArray(j?.data), (j) => `共 ${j?.meta?.total} 条`);

  const docs = await request('GET', '/docs');
  check('GET /docs（Swagger UI）', docs.status === 200 && /swagger|openapi|html/i.test(docs.text.slice(0, 400)), `HTTP ${docs.status}`);

  // 4) RBAC：实验人员不可查看用户列表
  const experimenter = await login('experimenter', 'Experimenter@12345');
  const forbidden = await request('GET', '/api/v1/users', { cookie: experimenter.cookie });
  check('RBAC：experimenter GET /users → 403', forbidden.status === 403, `HTTP ${forbidden.status}`);

  // 5) 可选写流程
  if (MUTATE) {
    console.log('\n-- 写流程验证（会新增演示数据）--');
    const lk = lookups.json.data;
    const areaId = lk.labAreas[0].id;
    const template = lk.templates.find((t) => t.flowVersions?.some((v) => v.status === 'PUBLISHED')) ?? lk.templates[0];
    const flowVersion = template.flowVersions.find((v) => v.status === 'PUBLISHED') ?? template.flowVersions[0];
    const algorithm = lk.algorithms.find((a) => a.status === 'APPROVED') ?? lk.algorithms[0];
    const sample = lk.samples[0];
    const stamp = Date.now().toString().slice(-6);

    const create = await request('POST', '/api/v1/experiment-applications', {
      cookie: experimenter.cookie,
      body: {
        name: `冒烟测试实验-${stamp}`,
        templateId: template.id,
        flowVersionId: flowVersion.id,
        algorithmVersionId: algorithm.id,
        sampleId: sample.id,
        labAreaId: areaId,
        priority: 'P2',
        note: 'scripts/smoke.mjs --mutate 自动创建',
      },
    });
    expectOk('创建实验申请（experimenter）', create, (j) => j?.data?.status === 'PENDING' && Boolean(j?.data?.code), (j) => j?.data?.code ?? '');
    const appId = create.json?.data?.id;
    if (!appId) {
      console.log('后续流转跳过（创建失败）');
    } else {
      // 非法：experimenter 无排期权限
      const illegal = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: experimenter.cookie,
        body: { action: 'SCHEDULE' },
      });
      check('RBAC：experimenter 不可排期 → 403', illegal.status === 403, `HTTP ${illegal.status}`);

      const operator = await login('operator', 'Operator@12345');
      const field = await login('field', 'Field@12345');

      const schedule = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: operator.cookie,
        body: { action: 'SCHEDULE', note: '冒烟测试排期' },
      });
      expectOk('排期 PENDING→SCHEDULED（operator）', schedule, (j) => j?.data?.status === 'SCHEDULED');

      const start = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: operator.cookie,
        body: { action: 'START' },
      });
      expectOk('开工 SCHEDULED→RUNNING（operator）', start, (j) => j?.data?.status === 'RUNNING' && Boolean(j?.data?.run), (j) => `run=${j?.data?.run?.runNo} steps=${j?.data?.steps?.length}`);

      const interrupt = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: field.cookie,
        body: { action: 'INTERRUPT', note: '冒烟测试：模拟失联' },
      });
      expectOk('中断 RUNNING→INTERRUPTED（field）', interrupt, (j) => j?.data?.status === 'INTERRUPTED' && (j?.data?.interruptions?.length ?? 0) > 0, (j) => `interruptions=${j?.data?.interruptions?.length} alerts=${j?.data?.alerts?.length ?? 'n/a'}`);

      // 非法：INTERRUPTED 不可直接 COMPLETE
      const badComplete = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: operator.cookie,
        body: { action: 'COMPLETE' },
      });
      check('非法迁移 INTERRUPTED→COMPLETED → 409', badComplete.status === 409, `HTTP ${badComplete.status}`);

      const resume = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: field.cookie,
        body: { action: 'RESUME', note: '冒烟测试：现场核实恢复' },
      });
      expectOk('核实恢复 INTERRUPTED→RUNNING（field）', resume, (j) => j?.data?.status === 'RUNNING');

      const complete = await request('POST', `/api/v1/experiment-applications/${appId}/actions`, {
        cookie: operator.cookie,
        body: { action: 'COMPLETE' },
      });
      expectOk('完成 RUNNING→COMPLETED（operator）', complete, (j) => j?.data?.status === 'COMPLETED' && j?.data?.run?.status === 'COMPLETED');

      // 算法提交 → 审批（提交人≠批准人）
      const researcher = await login('researcher', 'Researcher@12345');
      const algCreate = await request('POST', '/api/v1/algorithm-versions', {
        cookie: researcher.cookie,
        body: {
          name: `冒烟测试算法-${stamp}`,
          version: 'v0.0.1',
          framework: 'PyTorch',
          description: 'scripts/smoke.mjs --mutate 自动创建',
          evaluationBasis: '离线评测集 v1，成功率 92%',
          approvalScope: `${lk.labAreas[0].name}`,
        },
      });
      expectOk('提交算法版本（researcher）', algCreate, (j) => j?.data?.status === 'PENDING_REVIEW');
      const algId = algCreate.json?.data?.id;
      if (algId) {
        const selfApprove = await request('POST', `/api/v1/algorithm-versions/${algId}/review`, {
          cookie: researcher.cookie,
          body: { decision: 'APPROVE' },
        });
        check('审批约束：提交人不可自批 → 403', selfApprove.status === 403, `HTTP ${selfApprove.status}`);

        const approve = await request('POST', `/api/v1/algorithm-versions/${algId}/review`, {
          cookie: operator.cookie,
          body: { decision: 'APPROVE', approvalScope: lk.labAreas[0].name },
        });
        expectOk('审批算法版本 APPROVE（operator）', approve, (j) => j?.data?.status === 'APPROVED' && Boolean(j?.data?.approvedBy));
      }

      // 告警处理
      const openAlert = await request('GET', '/api/v1/alerts?status=OPEN&pageSize=5', { cookie: operator.cookie });
      const alertId = openAlert.json?.data?.[0]?.id;
      if (alertId) {
        const resolve = await request('PATCH', `/api/v1/alerts/${alertId}`, {
          cookie: operator.cookie,
          body: { status: 'IN_PROGRESS' },
        });
        expectOk('告警处理 OPEN→IN_PROGRESS（operator）', resolve, (j) => j?.data?.status === 'IN_PROGRESS');
      } else {
        console.log('未找到 OPEN 告警，跳过告警处理检查');
      }

      const auditAfter = await request('GET', `/api/v1/audit-logs?entityId=${appId}&pageSize=20`, { cookie: admin.cookie });
      expectOk('实验流转产生审计记录', auditAfter, (j) => Array.isArray(j?.data) && j.data.length >= 4, (j) => `${j?.data?.length} 条`);
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n== 结果：${results.length - failed.length}/${results.length} 通过 ==`);
  if (failed.length > 0) {
    console.log('失败项：');
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('\n冒烟测试异常：', error?.message ?? error);
  process.exit(1);
});
