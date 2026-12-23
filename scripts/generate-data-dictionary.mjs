#!/usr/bin/env node
/**
 * 生成 P1 交付用数据字典（初版）：解析 Prisma schema，输出模型/表名/字段/类型/必填/默认值/约束。
 * 用法：pnpm docs:data-dictionary  → docs/16-P1-数据字典.md
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaPath = path.resolve(root, 'apps/api/prisma/schema.prisma');
const schema = readFileSync(schemaPath, 'utf8');
const schemaSha = createHash('sha256').update(schema).digest('hex');
const migrationsDir = path.resolve(root, 'apps/api/prisma/migrations');
const migrations = existsSync(migrationsDir) ? readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];

const models = [];
const modelRe = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
let match;
while ((match = modelRe.exec(schema))) {
  const [, name, body] = match;
  const mapMatch = /@@map\("([^"]+)"\)/.exec(body);
  const table = mapMatch ? mapMatch[1] : name;
  const fields = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
    const fieldMatch = /^(\w+)\s+(\w+(?:\[\])?\??)(.*)$/.exec(line);
    if (!fieldMatch) continue;
    const [, fieldName, rawType, rest] = fieldMatch;
    const isArray = rawType.endsWith('[]');
    const optional = rawType.endsWith('?');
    const type = rawType.replace(/[?\[\]]/g, '');
    const attrs = rest.trim();
    const defaultMatch = /@default\(([^)]*)\)/.exec(attrs);
    const constraints = attrs
      .replace(/@default\([^)]*\)/g, '')
      .replace(/@relation\([^)]*\)/g, '@relation')
      .replace(/@db\.\w+(\([^)]*\))?/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    fields.push({
      fieldName,
      type,
      required: !optional && !isArray,
      array: isArray,
      defaultValue: defaultMatch ? defaultMatch[1].replace(/^"|"$/g, '') : '—',
      constraints: constraints || '—',
    });
  }
  models.push({ name, table, fields });
}

const escapeCell = (value) => String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const lines = [];
lines.push('# 16 · P1 数据字典（初版）');
lines.push('');
lines.push('| 项目 | 内容 |');
lines.push('|---|---|');
lines.push('| 文档编号 | DL-10 附件 / D16 |');
lines.push('| 版本 | V1.0（自动生成初版） |');
lines.push(`| 生成时间 | ${new Date().toISOString()} |`);
lines.push('| 数据来源 | `apps/api/prisma/schema.prisma`（唯一结构来源） |');
lines.push(`| Schema SHA256 | \`${schemaSha}\` |`);
lines.push(`| 模型/表数量 | ${models.length} 个模型；${new Set(models.map((m) => m.table)).size} 个映射表 |`);
lines.push(`| 数据库迁移 | ${migrations.length} 个：${migrations.map((m) => `\`${m}\``).join('、')} |`);
lines.push('');
lines.push('> 说明：本文件由 `pnpm docs:data-dictionary` 自动生成，用于一期 P1 接口规格与数据记录方案初版交付；字段类型为 Prisma 逻辑类型（对应 PostgreSQL 实际类型由迁移 SQL 决定）。完整字段约束/索引/枚举以 `apps/api/prisma/migrations` 与 schema 为准。Phase 2 新增表已包含；终版在 P2/P4 交付时随迁移更新。');
lines.push('');
lines.push('## 1. 模型与表映射');
lines.push('');
lines.push('| # | Prisma 模型 | 数据库表 | 字段数 |');
lines.push('|---|---|---|---|');
models.forEach((model, index) => {
  lines.push(`| ${index + 1} | \`${model.name}\` | \`${model.table}\` | ${model.fields.length} |`);
});
lines.push('');
lines.push('## 2. 字段级数据字典');
lines.push('');
for (const model of models) {
  lines.push(`### ${model.name}（\`${model.table}\`）`);
  lines.push('');
  lines.push('| 字段 | 类型 | 必填 | 默认值 | 约束/属性 |');
  lines.push('|---|---|---|---|---|');
  for (const field of model.fields) {
    const required = field.array ? '否（数组）' : field.required ? '是' : '否';
    lines.push(
      `| \`${field.fieldName}\` | \`${field.type}${field.array ? '[]' : ''}\` | ${required} | ${escapeCell(field.defaultValue)} | ${escapeCell(field.constraints)} |`,
    );
  }
  lines.push('');
}
lines.push('---');
lines.push('');
lines.push('*生成命令：`pnpm docs:data-dictionary`；修改 schema 后请重新生成并随交付包更新版本。*');
lines.push('');

const outPath = path.resolve(root, 'docs/16-P1-数据字典.md');
writeFileSync(outPath, lines.join('\n'), 'utf8');
console.log(JSON.stringify({ ok: true, outPath, models: models.length, tables: new Set(models.map((m) => m.table)).size, migrations: migrations.length, schemaSha256: schemaSha }, null, 2));
