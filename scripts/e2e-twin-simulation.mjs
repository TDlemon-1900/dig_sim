/**
 * 数字孪生实时仿真大屏的真实浏览器冒烟（Chromium/Chrome，不需要下载浏览器）。
 *
 * 前置：
 *   1) API 与 Web 已运行，Web 指向含实时仿真接口的新 API
 *   2) E2E_BASE_URL 默认 http://127.0.0.1:3000
 *   3) 可设置 E2E_CHROME 指向已安装的 Chrome/Edge，否则尝试常见 Windows 路径
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const username = process.env.E2E_USERNAME ?? 'admin';
const password = process.env.E2E_PASSWORD ?? 'Admin@12345';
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
    // try next
  }
}
if (!executablePath) throw new Error('未找到 Chrome/Edge；请设置 E2E_CHROME');

const artifactsDir = path.resolve('artifacts');
await fs.mkdir(artifactsDir, { recursive: true });
const screenshotPath = path.join(artifactsDir, 'twin-screen-e2e.png');
const mobileScreenshotPath = path.join(artifactsDir, 'twin-screen-e2e-390.png');

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const context = await browser.newContext({
  viewport: { width: 1680, height: 1120 },
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error' && !message.text().includes('favicon')) consoleErrors.push(message.text());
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

  await page.goto(`${baseUrl}/twin/screen`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByRole('heading', { name: /数字孪生.*调度实时仿真大屏/ }).waitFor({ timeout: 30_000 });
  const clock = page.getByTestId('virtual-clock');
  await clock.waitFor({ timeout: 30_000 });
  await page.locator('svg[role="group"]').waitFor({ timeout: 30_000 });
  await page.getByText('调度说明', { exact: true }).waitFor({ timeout: 30_000 });
  assert(await page.getByRole('button', { name: /暂停仿真/ }).count() === 1, '缺少暂停仿真按钮');
  const ariaSnapshot = await page.locator('body').ariaSnapshot();
  const ariaExpectations = [
    'heading "数字孪生 · 调度实时仿真大屏"',
    'button "暂停仿真"',
    'checkbox "循环"',
    'slider "拖动虚拟时钟"',
    '数字孪生地图',
  ];
  for (const expected of ariaExpectations) {
    assert(ariaSnapshot.includes(expected), `可访问性树缺少：${expected}`);
  }

  const clockInitial = (await clock.textContent())?.trim() ?? '';
  await page.waitForTimeout(2_500);
  const clockRunning = (await clock.textContent())?.trim() ?? '';
  assert(clockInitial !== clockRunning, `虚拟时钟未推进：${clockInitial} → ${clockRunning}`);

  const pauseButton = page.getByRole('button', { name: /暂停仿真/ });
  await pauseButton.focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  const clockPaused = (await clock.textContent())?.trim() ?? '';
  await page.waitForTimeout(1_500);
  const clockStillPaused = (await clock.textContent())?.trim() ?? '';
  assert(clockPaused === clockStillPaused, `暂停后虚拟时钟仍推进：${clockPaused} → ${clockStillPaused}`);

  const slider = page.getByRole('slider', { name: '拖动虚拟时钟' });
  await slider.focus();
  await page.keyboard.press('Home');
  await page.waitForTimeout(500);
  assert((await page.getByRole('button', { name: /继续仿真/ }).count()) === 1, '拖动后应处于暂停状态');

  await page.getByRole('button', { name: /继续仿真/ }).click();
  await page.waitForTimeout(1_500);
  const clockResumed = (await clock.textContent())?.trim() ?? '';
  assert(clockResumed !== (await clockStillPaused), '继续仿真后虚拟时钟未恢复推进');

  // 跳到窗口约 20%（种子数据约 09:40 CST，通常有执行中/中断申请），截图留证
  const maxOffset = Number((await slider.getAttribute('max')) ?? '0');
  await slider.evaluate((element, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(element, String(value));
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, Math.floor(maxOffset * 0.2));
  await page.waitForTimeout(1_200);
  assert((await page.getByRole('button', { name: /继续仿真/ }).count()) === 1, '滑块定位到执行时段后应暂停');
  const clockAtActiveWindow = (await clock.textContent())?.trim() ?? '';

  await page.screenshot({ path: screenshotPath, fullPage: true });

  // 可选 SSE 推送路径：暂停态开启 SSE → 继续 → EventSource 推送到时钟继续前进 → 暂停
  await page.getByRole('button', { name: /SSE 实时推送/ }).click();
  await page.getByRole('button', { name: /SSE 待继续/ }).waitFor({ timeout: 5_000 });
  await page.getByRole('button', { name: /继续仿真/ }).click();
  await page.getByRole('button', { name: /SSE 推送中/ }).waitFor({ timeout: 5_000 });
  await page.waitForTimeout(2_500);
  const clockSse = (await clock.textContent())?.trim() ?? '';
  assert(clockSse !== clockAtActiveWindow, `SSE 推送后虚拟时钟未推进：${clockAtActiveWindow} → ${clockSse}`);
  await page.getByRole('button', { name: /暂停仿真/ }).click();
  await page.waitForTimeout(800);
  const clockSsePaused = (await clock.textContent())?.trim() ?? '';
  await page.waitForTimeout(1_000);
  assert((await clock.textContent())?.trim() === clockSsePaused, 'SSE 暂停后时钟仍在推进');

  // 390px 窄屏：复用登录态检查不溢出、核心内容可见，并留一张截图
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    storageState: await context.storageState(),
  });
  const mobilePage = await mobileContext.newPage();
  const mobileConsoleErrors = [];
  const mobilePageErrors = [];
  mobilePage.on('pageerror', (error) => mobilePageErrors.push(String(error)));
  mobilePage.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('favicon')) mobileConsoleErrors.push(message.text());
  });
  await mobilePage.goto(`${baseUrl}/twin/screen`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await mobilePage.getByRole('heading', { name: /数字孪生.*调度实时仿真大屏/ }).waitFor({ timeout: 30_000 });
  await mobilePage.getByTestId('virtual-clock').waitFor({ timeout: 30_000 });
  await mobilePage.locator('svg[role="group"]').waitFor({ timeout: 30_000 });
  const mobileOverflow = await mobilePage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  await mobilePage.screenshot({ path: mobileScreenshotPath, fullPage: true });
  await mobileContext.close();
  assert(
    mobileOverflow.scrollWidth <= mobileOverflow.innerWidth + 1,
    `390px 出现横向溢出：scrollWidth=${mobileOverflow.scrollWidth}, innerWidth=${mobileOverflow.innerWidth}`,
  );
  consoleErrors.push(...mobileConsoleErrors);
  pageErrors.push(...mobilePageErrors);

  console.log(
    JSON.stringify(
      {
        ok: true,
        baseUrl,
        clock: {
          initial: clockInitial,
          running: clockRunning,
          paused: clockStillPaused,
          resumed: clockResumed,
          activeWindow: clockAtActiveWindow,
          afterSse: clockSse,
          ssePaused: clockSsePaused,
        },
        screenshot: screenshotPath,
        mobileScreenshot: mobileScreenshotPath,
        mobileOverflow,
        ariaChecks: ariaExpectations.length,
        keyboardPause: 'Enter on focused 暂停仿真 button',
        consoleErrors,
        pageErrors,
      },
      null,
      2,
    ),
  );
  assert(consoleErrors.length === 0, `浏览器 console 存在错误：${consoleErrors.join(' | ')}`);
  assert(pageErrors.length === 0, `页面未捕获错误：${pageErrors.join(' | ')}`);
} catch (error) {
  try {
    await page.screenshot({ path: path.join(artifactsDir, 'twin-screen-e2e-failure.png'), fullPage: true });
  } catch {
    // ignore screenshot failure
  }
  console.error('[e2e-twin-simulation] FAILED:', error instanceof Error ? error.message : error);
  console.error(JSON.stringify({ baseUrl, consoleErrors, pageErrors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
