/**
 * P2 资料下载 + 实验档案导出真实浏览器冒烟（Chrome/Edge headless）：
 * 1) admin 登录，定位含归档报告的 COMPLETED 实验；
 * 2) 点击“下载报告”→ 下载 Markdown 并校验内容；
 * 3) 点击“导出档案”→ 下载 JSON 包并校验 manifest/application；导出记录刷新可见；
 * 4) 截图 artifacts/export-download-e2e.png；console/page error 0。
 * 前置：API/Web 已运行（E2E_BASE_URL 默认 http://127.0.0.1:3000）。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseUrl = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const username = process.env.E2E_OPS_ADMIN ?? 'admin';
const password = process.env.E2E_OPS_ADMIN_PASSWORD ?? 'Admin@12345';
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

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const artifactsDir = path.resolve('artifacts');
await fs.mkdir(artifactsDir, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 1200 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error' && !message.text().includes('favicon')) errors.push(message.text());
});

try {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 }),
    page.locator('button[type="submit"]').click(),
  ]);

  const listRes = await page.request.get(`${baseUrl}/api/v1/experiment-applications?status=COMPLETED&pageSize=100`);
  assert(listRes.ok(), `实验列表 API ${listRes.status()}`);
  const apps = (await listRes.json()).data ?? [];
  let target = null;
  for (const app of apps) {
    const detailRes = await page.request.get(`${baseUrl}/api/v1/experiment-applications/${app.id}`);
    if (!detailRes.ok()) continue;
    const detail = (await detailRes.json()).data;
    const report = (detail.assets ?? []).find((asset) => asset.assetType === 'RESULT' && asset.status === 'AVAILABLE');
    if (report) {
      target = { id: app.id, code: app.code, report };
      break;
    }
  }
  assert(target, '未找到含可用归档报告的已完成实验；请先运行完整验证实验/种子');

  await page.goto(`${baseUrl}/experiments/${target.id}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByText('实验资料', { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText('资料完整率', { exact: false }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  assert((await page.locator('body').innerText()).includes('导出记录'), '详情页缺少导出记录区');

  const [reportDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    page.getByRole('link', { name: '下载报告' }).first().click(),
  ]);
  const reportPath = await reportDownload.path();
  const reportText = await fs.readFile(reportPath, 'utf8');
  assert(reportText.includes('实验运行报告'), '下载的报告内容缺少“实验运行报告”标题');
  assert(reportText.includes(target.code), '下载的报告未对应目标实验编号');
  const reportSaved = path.join(artifactsDir, 'export-download-report-sample.md');
  await fs.copyFile(reportPath, reportSaved);

  const [exportDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    page.getByRole('button', { name: '导出档案' }).click(),
  ]);
  const exportName = exportDownload.suggestedFilename();
  assert(/^EXPORT-\d{8}-\d{4}\.json$/.test(exportName), `导出文件名异常：${exportName}`);
  const exportPath = await exportDownload.path();
  const exportJson = JSON.parse(await fs.readFile(exportPath, 'utf8'));
  assert(exportJson.schemaVersion === 'experiment-export-v1', '导出包 schemaVersion 不符');
  assert(exportJson.application.id === target.id, '导出包 application 与目标实验不一致');
  assert(exportJson.manifest?.applicationCode === target.code, '导出包 manifest 申请编号不一致');
  assert(Array.isArray(exportJson.auditLogs) && exportJson.auditLogs.length > 0, '导出包缺少审计日志');
  const exportSaved = path.join(artifactsDir, 'export-download-sample.json');
  await fs.copyFile(exportPath, exportSaved);

  await page.waitForTimeout(1200);
  const bodyText = await page.locator('body').innerText();
  assert(bodyText.includes(exportName.replace(/\.json$/, '')), '导出记录列表未刷新显示新导出编号');
  await page.screenshot({ path: path.join(artifactsDir, 'export-download-e2e.png'), fullPage: true });

  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, experiment: { id: target.id, code: target.code }, reportFile: reportSaved, exportFile: exportSaved, exportRecord: exportName, screenshot: path.join(artifactsDir, 'export-download-e2e.png'), errors }, null, 2));
} catch (error) {
  try {
    await page.screenshot({ path: path.join(artifactsDir, 'export-download-e2e-failure.png'), fullPage: true });
  } catch {
    // ignore
  }
  console.error('[e2e-export-download] FAILED:', error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
