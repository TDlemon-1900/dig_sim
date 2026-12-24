#!/usr/bin/env node
/**
 * 生成《04-一期项目构建过程说明》的完整 commit 附录与 CSV。
 * 用法：pnpm docs:commit-appendix
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = execFileSync('git', ['log', '--reverse', '--date=short', '--format=%h|%ad|%s'], { cwd: root, encoding: 'utf8' });
const rows = raw
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    const [hash, date, ...rest] = line.split('|');
    const subject = rest.join('|');
    const typeMatch = /^([a-z]+)(?:\([^)]*\))?!?:/.exec(subject);
    return { hash, date, subject, type: typeMatch ? typeMatch[1] : '' };
  });

const escapeCell = (value) => String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const table = ['| # | Commit | 日期 | 类型 | 说明 |', '|---:|---|---|---|---|'];
rows.forEach((row, index) => {
  table.push(`| ${index + 1} | \`${row.hash}\` | ${row.date} | ${row.type} | ${escapeCell(row.subject)} |`);
});
const appendix = [
  '## 附录 A：完整 Commit 清单（按时间顺序）',
  '',
  `> 生成方式：\`git log --reverse --date=short --format='%h|%ad|%s'\`，共 **${rows.length}** 条，截至 \`${rows[rows.length - 1]?.hash ?? '—'}\`（${rows[rows.length - 1]?.date ?? '—'}）。本交付包后续的文档/打包提交会在 Git 历史中追加，不影响上述功能基线。`,
  '',
  ...table,
  '',
  '---',
  '',
  '*详细 commit 变更可用 `git show <hash> --stat` / `git show <hash>` 查看；构建以 `main@d9c66dc` 为准。*',
  '',
].join('\n');

const docPath = path.resolve(root, 'docs/delivery/04-一期项目构建过程说明.md');
let content = readFileSync(docPath, 'utf8');
const marker = '<!-- COMMIT_TABLE -->';
const head = content.includes(marker)
  ? content.slice(0, content.indexOf(marker))
  : content.slice(0, content.indexOf('## 附录 A：'));
writeFileSync(docPath, `${head}${appendix}`, 'utf8');

const csvPath = path.resolve(root, 'docs/delivery/04-附录-一期Commit清单.csv');
const csv = ['序号,Commit,日期,类型,说明'];
rows.forEach((row, index) => {
  csv.push([index + 1, row.hash, row.date, row.type, `"${row.subject.replace(/"/g, '""')}"`].join(','));
});
writeFileSync(csvPath, `\uFEFF${csv.join('\r\n')}\r\n`, 'utf8');
console.log(JSON.stringify({ ok: true, commits: rows.length, last: rows[rows.length - 1]?.hash, docPath, csvPath }, null, 2));
