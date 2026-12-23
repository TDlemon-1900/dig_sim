/**
 * 环境变量加载与校验（Zod + 生产安全校验）。
 *
 * 关键行为（CR-07/CR-08/CR-11）：
 *  - 缺 DATABASE_URL / JWT_SECRET 立即报错；
 *  - NODE_ENV=production 时：JWT_SECRET 必须 ≥32 位、不得含占位/示例字样、随机性不足则拒绝启动；
 *    COOKIE_SECURE 未显式设置时默认 true；ENABLE_DOCS 未显式设置时默认 false；
 *  - TRUST_PROXY 默认 false（直连 API 不信任 X-Forwarded-For；仅在可信反向代理后设为 true/跳数/CIDR）；
 *  - STORAGE_DIR 默认 ./storage（相对 apps/api 工作目录；Docker 下即 /app/apps/api/storage）。
 */
import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';

export type NodeEnv = 'development' | 'test' | 'production';

/** 生产环境拒绝的 JWT 占位/示例字样（不区分大小写） */
const PLACEHOLDER_SECRET_PATTERN = /change[-_]?me|dev[-_]?only|placeholder|example|secret/i;

/**
 * 校验 JWT_SECRET 强度（纯函数，便于单测）。
 * 返回 null 表示通过；否则返回可读的失败原因。
 */
export function validateJwtSecret(secret: string, nodeEnv: NodeEnv): string | null {
  if (nodeEnv === 'production') {
    if (secret.length < 32) {
      return '生产环境 JWT_SECRET 长度必须 ≥ 32 位';
    }
    if (PLACEHOLDER_SECRET_PATTERN.test(secret)) {
      return '生产环境 JWT_SECRET 不得包含占位/示例字样（change-me / CHANGE_ME / dev-only / secret / example / placeholder 等）';
    }
    if (new Set(secret).size < 8) {
      return '生产环境 JWT_SECRET 随机性不足（不同字符少于 8 个），请使用高熵随机值';
    }
    return null;
  }
  if (secret.length < 16) {
    return 'JWT_SECRET 至少 16 位';
  }
  return null;
}

/**
 * 解析 TRUST_PROXY：
 *  - 未设置/'false'/'0' → false（默认，不信任代理头）
 *  - 'true' → true（信任所有代理，仅当 API 完全位于可信代理之后）
 *  - 数字（如 '1'、'2'）→ 信任的代理跳数
 *  - 其它字符串（如 'loopback'、CIDR 列表）→ 透传给 Fastify trustProxy
 */
export function parseTrustProxyValue(raw: string | undefined): boolean | number | string {
  const value = (raw ?? '').trim();
  if (value === '' || value.toLowerCase() === 'false' || value === '0') return false;
  if (value.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().trim().min(1).default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL 未配置'),
  JWT_SECRET: z.string().min(1, 'JWT_SECRET 未配置'),
  JWT_EXPIRES_IN: z.string().trim().min(1).default('8h'),
  /** 访问令牌/会话 Cookie 短 TTL（B12 默认 15m） */
  ACCESS_TOKEN_TTL: z.string().trim().min(1).default('15m'),
  /** refresh 会话/刷新 Cookie TTL（B12 默认 8h） */
  REFRESH_TOKEN_TTL: z.string().trim().min(1).default('8h'),
  /** 会话空闲超时（滑动窗口，默认假设 30m） */
  SESSION_IDLE_TTL: z.string().trim().min(1).default('30m'),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  CORS_ORIGIN: z.string().trim().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.string().trim().default('false'),
  ENABLE_DOCS: z.enum(['true', 'false']).optional(),
  STORAGE_DIR: z.string().trim().min(1).default('./storage'),
});

export interface AppEnv {
  NODE_ENV: NodeEnv;
  API_HOST: string;
  API_PORT: number;
  DATABASE_URL: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  ACCESS_TOKEN_TTL: string;
  REFRESH_TOKEN_TTL: string;
  SESSION_IDLE_TTL: string;
  /** 解析后的布尔值：生产环境未显式设置时默认 true（HTTPS 部署） */
  COOKIE_SECURE: boolean;
  CORS_ORIGIN: string;
  LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  /** 解析后的 Fastify trustProxy 值；默认 false（防 XFF 伪造绕过限流） */
  TRUST_PROXY: boolean | number | string;
  /** 是否注册 /docs 与 /docs/json；生产环境未显式设置时默认 false */
  ENABLE_DOCS: boolean;
  /** 本地存储目录（绝对路径）；报告等归档文件写入此处 */
  STORAGE_DIR: string;
}

function loadEnv(): AppEnv {
  const parsed = rawEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'ENV'}: ${issue.message}`)
      .join('; ');
    throw new Error(`环境变量配置无效：${detail}。请检查 apps/api/.env（可参考 .env.example）。`);
  }
  const data = parsed.data;

  const jwtIssue = validateJwtSecret(data.JWT_SECRET, data.NODE_ENV);
  if (jwtIssue) {
    throw new Error(`环境变量配置无效：${jwtIssue}。请重新生成 JWT_SECRET（如 node scripts/setup-env.mjs 或 openssl rand -hex 32）。`);
  }

  const corsOrigins = data.CORS_ORIGIN.split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (corsOrigins.length === 0) {
    throw new Error('环境变量配置无效：CORS_ORIGIN 不能为空，请填写允许的前端来源（逗号分隔）');
  }
  if (data.NODE_ENV === 'production' && corsOrigins.includes('*')) {
    throw new Error(
      '环境变量配置无效：生产环境 CORS_ORIGIN 不允许使用 *（凭据模式 + CSRF 纵深要求明确来源白名单）',
    );
  }

  const cookieSecure = data.COOKIE_SECURE
    ? data.COOKIE_SECURE === 'true'
    : data.NODE_ENV === 'production';
  const enableDocs = data.ENABLE_DOCS
    ? data.ENABLE_DOCS === 'true'
    : data.NODE_ENV !== 'production';

  return {
    NODE_ENV: data.NODE_ENV,
    API_HOST: data.API_HOST,
    API_PORT: data.API_PORT,
    DATABASE_URL: data.DATABASE_URL,
    JWT_SECRET: data.JWT_SECRET,
    JWT_EXPIRES_IN: data.JWT_EXPIRES_IN,
    ACCESS_TOKEN_TTL: data.ACCESS_TOKEN_TTL,
    REFRESH_TOKEN_TTL: data.REFRESH_TOKEN_TTL,
    SESSION_IDLE_TTL: data.SESSION_IDLE_TTL,
    COOKIE_SECURE: cookieSecure,
    CORS_ORIGIN: data.CORS_ORIGIN,
    LOG_LEVEL: data.LOG_LEVEL,
    TRUST_PROXY: parseTrustProxyValue(data.TRUST_PROXY),
    ENABLE_DOCS: enableDocs,
    STORAGE_DIR: path.resolve(process.cwd(), data.STORAGE_DIR),
  };
}

export const env: AppEnv = loadEnv();
export const isProduction = env.NODE_ENV === 'production';
