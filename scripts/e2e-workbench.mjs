/**
 * 角色工作台（B-02）真实浏览器冒烟：运营账号登录 → /workbench → 待排期分组与卡片可见 → 截图。
 * 前置：API/Web 已运行，Web 指向新版 API。E2E_BASE_URL 默认 http://127.0.0.1:3000。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const username = process.env.E2E_WORKBENCH_USER ?? 'operator';
const password = process.env.E2E_WORKBENCH_PASSWORD ?? 'Operator@12345';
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
    // next candidate
  }
}
if (!executablePath) throw new Error('未找到 Chrome/Edge；请设置 E2E_CHROME');

const artifactsDir = path.resolve('artifacts');
await fs.mkdir(artifactsDir, { recursive: true });
const screenshotPath = path.join(artifactsDir, 'workbench-e2e.png');

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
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
  await page.goto(`${baseUrl}/workbench`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByRole('heading', { name: '角色工作台', exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText('待排期', { exact: true }).first().waitFor({ timeout: 30_000 });
  const body = await page.locator('body').innerText();
  assert(body.includes('角色工作台'), '缺少工作台标题');
  assert(body.includes('待排期'), '缺少待排期分组');
  assert(body.includes('已排期'), '缺少已排期分组');
  assert(body.includes('执行中'), '缺少执行中分组');
  assert(body.includes('中断待核对'), '缺少中断待核对分组');
  assert(body.includes('取消处理中'), '缺少取消处理中分组');
  assert(body.includes('实验运营负责人'), '未按 operator 角色展示');
  await page.screenshot({ path: screenshotPath, fullPage: true });
  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, role: username, screenshot: screenshotPath, errors }, null, 2));
} catch (error) {
  try {
    await page.screenshot({ path: path.join(artifactsDir, 'workbench-e2e-failure.png'), fullPage: true });
  } catch {
    // ignore screenshot failure
  }
  console.error('[e2e-workbench] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
