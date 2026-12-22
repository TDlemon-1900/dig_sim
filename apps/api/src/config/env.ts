/**
 * 环境变量加载与校验（Zod）。
 * 缺少 DATABASE_URL / JWT_SECRET 时立即报错，避免带病启动。
 */
import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().trim().min(1).default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL 未配置'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET 至少 16 位'),
  JWT_EXPIRES_IN: z.string().trim().min(1).default('8h'),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  CORS_ORIGIN: z.string().trim().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type AppEnv = z.infer<typeof envSchema>;

function loadEnv(): AppEnv {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'ENV'}: ${issue.message}`)
      .join('; ');
    throw new Error(`环境变量配置无效：${detail}。请检查 apps/api/.env（可参考 .env.example）。`);
  }
  return parsed.data;
}

export const env: AppEnv = loadEnv();
export const isProduction = env.NODE_ENV === 'production';
