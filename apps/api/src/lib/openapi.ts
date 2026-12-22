/**
 * OpenAPI 共用：受保护路由的 security 声明（Cookie 会话 + Bearer 二选一）。
 * 公开路由（/health、/auth/login、/auth/logout）显式声明 security: []。
 */
export const AUTH_SECURITY: Array<Record<string, string[]>> = [
  { cookieAuth: [] },
  { bearerAuth: [] },
];
