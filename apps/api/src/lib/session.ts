/** 会话 Cookie 名称与 JWT 过期时间解析。 */
export const SESSION_COOKIE = 'lab_session';
/** CSRF 双提交 Cookie（非 httpOnly，前端读取后写入 X-CSRF-Token） */
export const CSRF_COOKIE = 'lab_csrf';
/** 刷新令牌 Cookie（httpOnly；只发送到 /api/v1/auth/refresh 路径） */
export const REFRESH_COOKIE = 'lab_refresh';

/** 将 JWT_EXPIRES_IN（如 8h / 30m / 3600s / 7d）解析为秒，用于 Cookie Max-Age */
export function parseDurationSeconds(input: string, fallback = 8 * 60 * 60): number {
  const match = /^(\d+)\s*([smhd])?$/i.exec(input.trim());
  if (!match) return fallback;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  const unit = (match[2] ?? 's').toLowerCase();
  const multiplier = unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400;
  return value * multiplier;
}
