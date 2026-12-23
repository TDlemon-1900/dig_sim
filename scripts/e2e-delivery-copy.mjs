/**
 * 生产交付文案巡检（Chrome headless）：
 * 1) 登录页不得出现脚手架/演示/内部演示/本地演示等非生产措辞；
 * 2) 登录后关键页面（概览、运营管理、工作台、排期、虚拟评测、孪生）不得出现内部脚手架/文档/API/数据库术语；
 * 3) 截取登录页与概览页交付截图。
 * 前置：API/Web 已运行；E2E_BASE_URL 默认 http://127.0.0.1:3000。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const adminUsername = process.env.E2E_OPS_ADMIN ?? 'admin';
const adminPassword = process.env.E2E_OPS_ADMIN_PASSWORD ?? 'Admin@12345';
const operatorUsername = process.env.E2E_OPS_OPERATOR ?? 'operator';
const operatorPassword = process.env.E2E_OPS_OPERATOR_PASSWORD ?? 'Operator@12345';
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

const forbidden = /脚手架|演示|内部演示|本地演示|一期|data_scope|allowedActions|docs\/10|ResourceReservation|Outbox|Worker 状态|仅用于本地|不连接真实现场/;
const artifactsDir = path.resolve('artifacts');
await fs.mkdir(artifactsDir, { recursive: true });
const screenshots = {
  login: path.join(artifactsDir, 'delivery-login.png'),
  dashboard: path.join(artifactsDir, 'delivery-dashboard.png'),
  worker: path.join(artifactsDir, 'delivery-operations-worker.png'),
  consistency: path.join(artifactsDir, 'delivery-operations-consistency.png'),
  workbench: path.join(artifactsDir, 'delivery-workbench.png'),
  virtual: path.join(artifactsDir, 'delivery-virtual.png'),
};

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function checkPage(page, label, url, screenshotPath) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(800);
  const text = await page.locator('body').innerText();
  const hit = text.match(forbidden);
  assert(!hit, `${label} 出现内部/演示措辞：${hit?.[0]}`);
  if (screenshotPath) await page.screenshot({ path: screenshotPath, fullPage: true });
  return text;
}

function attachErrors(page, errors) {
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('favicon') && !message.text().includes('404')) errors.push(message.text());
  });
}

async function login(page, username, password) {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 }),
    page.locator('button[type="submit"]').click(),
  ]);
}

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const errors = [];
try {
  const adminContext = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const adminPage = await adminContext.newPage();
  attachErrors(adminPage, errors);

  const loginText = await checkPage(adminPage, '登录页', `${baseUrl}/login`, screenshots.login);
  assert(!/演示账号|快速填充|点击填充/.test(loginText), '登录页仍暴露演示账号或快捷填充');
  assert(/请使用平台分配的账号登录/.test(loginText), '登录页缺少账号获取提示');

  await login(adminPage, adminUsername, adminPassword);
  const dashboardText = await checkPage(adminPage, '概览页', `${baseUrl}/dashboard`, screenshots.dashboard);
  assert(dashboardText.includes('具身智能实验室'), '概览页缺少平台品牌');
  await checkPage(adminPage, '后台任务页', `${baseUrl}/operations?tab=worker`, screenshots.worker);
  await checkPage(adminPage, '数据一致性对账页', `${baseUrl}/operations?tab=consistency`, screenshots.consistency);
  await adminContext.close();

  const operatorContext = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const operatorPage = await operatorContext.newPage();
  attachErrors(operatorPage, errors);
  await login(operatorPage, operatorUsername, operatorPassword);
  await checkPage(operatorPage, '工作台', `${baseUrl}/workbench`, screenshots.workbench);
  await checkPage(operatorPage, '排期中心', `${baseUrl}/scheduling`);
  await checkPage(operatorPage, '虚拟评测', `${baseUrl}/virtual`, screenshots.virtual);
  await checkPage(operatorPage, '孪生地图', `${baseUrl}/twin`);
  await checkPage(operatorPage, '实验申请列表', `${baseUrl}/experiments`);
  await checkPage(operatorPage, '不存在页面', `${baseUrl}/delivery-copy-not-found`);
  await operatorContext.close();

  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, checked: ['login', 'dashboard', 'operations/worker', 'operations/consistency', 'workbench', 'scheduling', 'virtual', 'twin', 'experiments', 'not-found'], screenshots, errors }, null, 2));
} catch (error) {
  try {
    const page = await browser.newPage();
    await page.screenshot({ path: path.join(artifactsDir, 'delivery-copy-failure.png'), fullPage: true });
  } catch {
    // ignore
  }
  console.error('[e2e-delivery-copy] FAILED:', error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
