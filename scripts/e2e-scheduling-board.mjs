/**
 * B-03 调度中心 2.0 浏览器冒烟：operator 登录 → /scheduling → 资源预约日历出现且至少有预约条 → 截图。
 * 前置：API/Web 已运行。E2E_BASE_URL 默认 http://127.0.0.1:3000。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const username = process.env.E2E_SCHEDULING_USER ?? 'operator';
const password = process.env.E2E_SCHEDULING_PASSWORD ?? 'Operator@12345';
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
const screenshotPath = path.join(artifactsDir, 'scheduling-board-e2e.png');

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 1200 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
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
  await page.goto(`${baseUrl}/scheduling`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByRole('heading', { name: '调度中心', exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText('资源预约日历', { exact: false }).first().waitFor({ timeout: 30_000 });
  const body = await page.locator('body').innerText();
  assert(body.includes('资源预约日历'), '缺少资源预约日历');
  assert(body.includes('预留') && body.includes('占用') && body.includes('保留'), '缺少预约状态图例');
  assert(body.includes('排队') || body.includes('待排期'), '缺少待排期队列');
  const bars = page.locator('a[title*="占用"], a[title*="预留"], a[title*="保留"]');
  const barCount = await bars.count();
  assert(barCount > 0, '预约日历中没有渲染任何预约条');
  await bars.first().hover();
  await page.screenshot({ path: screenshotPath, fullPage: true });
  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, role: username, reservationBars: barCount, screenshot: screenshotPath, errors }, null, 2));
} catch (error) {
  try {
    await page.screenshot({ path: path.join(artifactsDir, 'scheduling-board-e2e-failure.png'), fullPage: true });
  } catch {
    // ignore screenshot failure
  }
  console.error('[e2e-scheduling-board] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
