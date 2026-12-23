/**
 * B-04 实验执行工作台浏览器冒烟：operator 登录 → 从 /workbench 选一个有预约的实验 → 详情页出现执行工作台卡片 → 截图。
 * 前置：API/Web 已运行。E2E_BASE_URL 默认 http://127.0.0.1:3000。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const username = process.env.E2E_EXPERIMENT_USER ?? 'operator';
const password = process.env.E2E_EXPERIMENT_PASSWORD ?? 'Operator@12345';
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
const screenshotPath = path.join(artifactsDir, 'experiment-workbench-e2e.png');

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 1150 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error' && !message.text().includes('favicon')) errors.push(message.text());
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

try {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 }),
    page.locator('button[type="submit"]').click(),
  ]);

  const workbenchRes = await page.request.get(`${baseUrl}/api/v1/workbench?limit=20`);
  assert(workbenchRes.ok(), `workbench API ${workbenchRes.status()}`);
  const workbench = await workbenchRes.json();
  const candidates = (workbench.data?.sections ?? []).flatMap((section) => section.items ?? []);
  let picked = null;
  for (const item of candidates) {
    const detailRes = await page.request.get(`${baseUrl}/api/v1/experiment-applications/${item.id}`);
    if (!detailRes.ok()) continue;
    const detail = await detailRes.json();
    if ((detail.data?.reservations?.length ?? 0) > 0) {
      picked = { item, detail: detail.data };
      break;
    }
  }
  assert(picked, 'workbench 中没有带预约资源的实验可冒烟');

  await page.goto(`${baseUrl}/experiments/${picked.item.id}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByText('执行工作台', { exact: true }).waitFor({ timeout: 30_000 });
  const body = await page.locator('body').innerText();
  for (const expected of ['当前阶段', '步骤进度', '资源预约', '最近事件', '当前账号允许动作']) {
    assert(body.includes(expected), `执行工作台缺少：${expected}`);
  }
  assert(body.includes(picked.item.code), '详情页未显示所选实验编号');
  await page.screenshot({ path: screenshotPath, fullPage: true });
  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, code: picked.item.code, reservations: picked.detail.reservations.length, screenshot: screenshotPath, errors }, null, 2));
} catch (error) {
  try {
    await page.screenshot({ path: path.join(artifactsDir, 'experiment-workbench-e2e-failure.png'), fullPage: true });
  } catch {
    // ignore
  }
  console.error('[e2e-experiment-workbench] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
