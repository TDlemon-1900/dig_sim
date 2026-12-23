#!/usr/bin/env node
/**
 * 导出当前运行 API 的 OpenAPI 3 快照与接口清单（P1 DL-10 初版交付物）。
 * 用法：先启动 API，再执行 pnpm docs:openapi（默认 http://127.0.0.1:4000/docs/json；可用 OPENAPI_URL 覆盖）。
 * 输出：docs/17-P1-OpenAPI.json、docs/17-P1-接口清单.md
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.env.OPENAPI_URL ?? 'http://127.0.0.1:4000/docs/json';
const response = await fetch(url);
if (!response.ok) throw new Error(`获取 OpenAPI 失败：${response.status} ${response.statusText}`);
const spec = await response.json();
const jsonPath = path.resolve(root, 'docs/17-P1-OpenAPI.json');
writeFileSync(jsonPath, JSON.stringify(spec, null, 2), 'utf8');

const methodOrder = ['get', 'post', 'put', 'patch', 'delete'];
const rows = [];
for (const [route, methods] of Object.entries(spec.paths ?? {})) {
  for (const method of methodOrder) {
    const operation = methods[method];
    if (!operation) continue;
    rows.push({
      method: method.toUpperCase(),
      path: route,
      summary: (operation.summary ?? '').replace(/\|/g, '\\|'),
      tags: (operation.tags ?? []).join('、'),
      permission: operation.description?.match(/权限[：:]\s*([^。]+)/)?.[1]?.trim() ?? '',
    });
  }
}
const lines = [];
lines.push('# 17 · P1 接口清单（OpenAPI 初版摘要）');
lines.push('');
lines.push('| 项目 | 内容 |');
lines.push('|---|---|');
lines.push('| 文档编号 | DL-10 / D17 |');
lines.push('| 版本 | V1.0（运行期 OpenAPI 快照） |');
lines.push(`| 生成时间 | ${new Date().toISOString()} |`);
lines.push(`| 来源 | \`${url}\` |`);
lines.push(`| OpenAPI | ${spec.openapi ?? '—'} |`);
lines.push(`| API 标题/版本 | ${spec.info?.title ?? '—'} / ${spec.info?.version ?? '—'} |`);
lines.push(`| 路径数量 / 操作数量 | ${Object.keys(spec.paths ?? {}).length} / ${rows.length} |`);
lines.push('');
lines.push('> 说明：本文件是当前运行的 API 自动导出快照（初版），与 `docs/05-接口与数据设计.md` 的设计基线配合使用；运行时 `/docs` 在 `ENABLE_DOCS=false` 的生产环境关闭，交付以本快照与 `docs/17-P1-OpenAPI.json` 为准。');
lines.push('');
lines.push('## 1. 操作清单');
lines.push('');
lines.push('| 方法 | 路径 | 摘要 | 标签 |');
lines.push('|---|---|---|---|');
for (const row of rows) lines.push(`| ${row.method} | \`${row.path}\` | ${row.summary} | ${row.tags} |`);
lines.push('');
lines.push('## 2. 机器可读文件');
lines.push('');
lines.push('- `docs/17-P1-OpenAPI.json`（完整 OpenAPI 3 文档）');
lines.push('- `docs/05-接口与数据设计.md`（IF-01～IF-07 设计、错误语义与数据模型）');
lines.push('- `docs/14-P1-设备接入验证报告.md`（IF-01 入站契约与验证）');
lines.push('');
lines.push('---');
lines.push('');
lines.push('*生成命令：`pnpm docs:openapi`（需 API 运行）。*');
lines.push('');
const mdPath = path.resolve(root, 'docs/17-P1-接口清单.md');
writeFileSync(mdPath, lines.join('\n'), 'utf8');
console.log(JSON.stringify({ ok: true, url, openapi: spec.openapi, paths: Object.keys(spec.paths ?? {}).length, operations: rows.length, jsonPath, mdPath }, null, 2));
