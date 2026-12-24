/**
 * 本地资料/导出文件解析（可移植）：
 *  - 首选记录中的 file:// URI（仅限 STORAGE_DIR 内）；
 *  - 对于从其他主机/备份恢复带来的旧绝对 URI（如 D:/.../storage/reports/x.md），
 *    按文件名回退到当前 STORAGE_DIR/{reports|exports}/<basename>（仍严格限制在 STORAGE_DIR 内）。
 * 不改变数据库中的历史值；下载/导出读取时解析，便于 Docker/备份恢复后的数据可读。
 */
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env';

export type StorageSubdir = 'reports' | 'exports';

export function resolveStorageFile(storageUri: string | null | undefined, subdir: StorageSubdir): string | null {
  if (!storageUri) return null;
  const root = path.resolve(env.STORAGE_DIR);
  const inside = (candidate: string) => candidate === root || candidate.startsWith(root + path.sep);
  const candidates: string[] = [];

  if (storageUri.startsWith('file:')) {
    try {
      const resolved = path.resolve(fileURLToPath(storageUri));
      candidates.push(resolved);
      if (!inside(resolved)) {
        // 旧主机/旧容器带来的绝对路径：仅按文件名回退，不接受任意相对路径
        candidates.push(path.join(root, subdir, path.basename(resolved)));
      }
    } catch {
      // Windows 无法把 Linux 容器 URI（file:///app/...）转本地路径时，仅按 URL 文件名回退
      try {
        const urlPath = decodeURIComponent(new URL(storageUri).pathname);
        const base = path.posix.basename(urlPath);
        if (base) candidates.push(path.join(root, subdir, base));
      } catch {
        // fall through
      }
    }
  } else if (storageUri.startsWith('s3://') || storageUri.startsWith('http://') || storageUri.startsWith('https://')) {
    // 对象存储/演示 URI：当前阶段不下载；不尝试本地回退（避免把演示记录误当真实文件）
    return null;
  } else {
    const clean = storageUri.replace(/^\.?\//, '');
    candidates.push(path.resolve(root, clean));
    candidates.push(path.join(root, subdir, path.basename(clean)));
  }

  for (const candidate of candidates) {
    if (!inside(candidate)) continue;
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // next
    }
  }
  return null;
}
