/**
 * B-05 管理治理入口浏览器冒烟：
 * 1) implementer 通过 API 创建一张临时权限工单；
 * 2) admin 在 /operations?tab=tickets 通过并撤销；
 * 3) 检查 /operations?tab=projects 与 ?tab=worker 可见；截图三张。
 * 前置：API/Web 已运行。E2E_BASE_URL 默认 http://127.0.0.1:3000。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const adminUsername = process.env.E2E_OPS_ADMIN ?? 'admin';
const adminPassword = process.env.E2E_OPS_ADMIN_PASSWORD ?? 'Admin@12345';
const chromeCandidates = [
  process.env.E2E_CHROME,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
let executablePath = null;
for (const candidate of chromeCandidates) {
  try {
    await fs.access(candidate);
    executablePath = candidate;
    break;
  } catch {
    // next
  }
}
if (!executablePath) throw new Error('未找到 Chrome/Edge；请设置 E2E_CHROME');

const artifactsDir = path.resolve('artifacts');
await fs.mkdir(artifactsDir, { recursive: true });
const shots = {
  tickets: path.join(artifactsDir, 'operations-tickets-e2e.png'),
  projects: path.join(artifactsDir, 'operations-projects-e2e.png'),
  worker: path.join(artifactsDir, 'operations-worker-e2e.png'),
  consistency: path.join(artifactsDir, 'operations-consistency-e2e.png'),
};

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const adminContext = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
const page = await adminContext.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error' && !message.text().includes('favicon')) errors.push(message.text());
});
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function login(targetPage, username, password) {
  await targetPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await targetPage.locator('#username').fill(username);
  await targetPage.locator('#password').fill(password);
  await Promise.all([
    targetPage.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 }),
    targetPage.locator('button[type="submit"]').click(),
  ]);
}

let requesterContext = null;
try {
  await login(page, adminUsername, adminPassword);

  const projectsRes = await page.request.get(`${baseUrl}/api/v1/projects`);
  assert(projectsRes.ok(), `projects API ${projectsRes.status()}`);
  const projects = (await projectsRes.json()).data ?? [];
  assert(projects.length > 0, '未找到项目，无法创建工单');
  const projectId = projects[0].id;

  /* 用 implementer 账号创建一张待审批工单（ticket:request） */
  requesterContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const requesterPage = await requesterContext.newPage();
  await login(requesterPage, 'implementer', 'Implementer@12345');
  const csrf = (await requesterContext.cookies()).find((cookie) => cookie.name === 'lab_csrf')?.value ?? '';
  assert(csrf, '未找到 lab_csrf Cookie，无法带 CSRF 头创建工单');
  const reason = `E2E 临时设备只读权限 ${Date.now()}`;
  const createRes = await requesterPage.request.post(`${baseUrl}/api/v1/access-tickets`, {
    headers: { 'X-CSRF-Token': csrf },
    data: {
      reason,
      grants: [{ permissionCode: 'device:read', projectId }],
      expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    },
  });
  assert(createRes.status() === 201, `create ticket ${createRes.status()} ${await createRes.text()}`);
  const ticket = (await createRes.json()).data;
  const ticketNo = ticket.ticketNo;
  await requesterContext.close();
  requesterContext = null;

  /* 1) 工单审批/撤销 */
  await page.goto(`${baseUrl}/operations?tab=tickets`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const card = page.locator('article').filter({ hasText: ticketNo }).first();
  await card.waitFor({ timeout: 30_000 });
  assert((await card.innerText()).includes('待审批'), '新工单未显示待审批');
  await card.locator('textarea').fill('E2E 审批通过：临时只读权限');
  await card.getByRole('button', { name: '通过', exact: true }).click();
  await card.getByText('已批准', { exact: true }).waitFor({ timeout: 30_000 });
  await card.locator('textarea').fill('E2E 撤销：冒烟验证完成');
  await card.getByRole('button', { name: '撤销工单', exact: true }).click();
  await card.getByText('已撤销', { exact: true }).waitFor({ timeout: 30_000 });
  await page.screenshot({ path: shots.tickets, fullPage: true });

  /* 2) 项目与成员 */
  await page.goto(`${baseUrl}/operations?tab=projects`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByText('项目与成员范围', { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText('项目成员', { exact: false }).first().waitFor({ timeout: 30_000 });
  const projectBody = await page.locator('body').innerText();
  assert(projectBody.includes(projects[0].name), '项目与成员页未显示项目名称');
  assert(projectBody.includes('实验区'), '项目与成员页未显示实验区');
  await page.screenshot({ path: shots.projects, fullPage: true });

  /* 3) Worker 状态 */
  await page.goto(`${baseUrl}/operations?tab=worker`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByText('Worker 与后台积压状态', { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText('Outbox 事件投递', { exact: true }).waitFor({ timeout: 30_000 });
  const workerBody = await page.locator('body').innerText();
  for (const expected of ['审计哈希链', '调度队列', '实验申请状态', '会话与幂等']) {
    assert(workerBody.includes(expected), `Worker 状态页缺少：${expected}`);
  }
  await page.screenshot({ path: shots.worker, fullPage: true });

  /* 4) 数据一致性对账（B-06） */
  await page.goto(`${baseUrl}/operations?tab=consistency`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByText('数据一致性对账（B-06）', { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText('规则与权威来源', { exact: true }).waitFor({ timeout: 30_000 });
  const consistencyBody = await page.locator('body').innerText();
  for (const expected of [
    '规则与权威来源',
    '漂移明细',
    '申请状态 ↔ 队列状态',
    '等待原因镜像一致',
    '资源占用指针 ↔ 活动预约',
    '共享区派生字段 ↔ 活动预约',
    '申请/运行/预约生命周期',
  ]) {
    assert(consistencyBody.includes(expected), `一致性对账页缺少：${expected}`);
  }
  await page.screenshot({ path: shots.consistency, fullPage: true });

  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, ticketNo, ticketActions: ['approve', 'revoke'], screenshots: shots, errors }, null, 2));
} catch (error) {
  try {
    await page.screenshot({ path: path.join(artifactsDir, 'operations-e2e-failure.png'), fullPage: true });
  } catch {
    // ignore
  }
  console.error('[e2e-operations] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  if (requesterContext) await requesterContext.close().catch(() => undefined);
  await browser.close();
}
