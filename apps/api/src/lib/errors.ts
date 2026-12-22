/**
 * 统一业务错误：AppError(status, code, message, details?)。
 * 错误码统一取自 @lab/shared 的 API_ERROR_CODES。
 */
import type { ApiErrorCode } from '@lab/shared';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(statusCode: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, 'BAD_REQUEST', message, details);
}

export function validationError(message: string, details?: unknown): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, details);
}

export function unauthorized(message = '未登录或登录已过期，请重新登录'): AppError {
  return new AppError(401, 'UNAUTHORIZED', message);
}

export function forbidden(message = '当前账号无权执行该操作'): AppError {
  return new AppError(403, 'FORBIDDEN', message);
}

export function notFound(message = '请求的资源不存在'): AppError {
  return new AppError(404, 'NOT_FOUND', message);
}

export function conflict(message: string, details?: unknown): AppError {
  return new AppError(409, 'CONFLICT', message, details);
}

export function serviceUnavailable(message = '服务暂时不可用，请稍后重试'): AppError {
  return new AppError(503, 'SERVICE_UNAVAILABLE', message);
}

export interface PrismaKnownErrorLike {
  code: string;
  message?: string;
  meta?: unknown;
}

/** 识别 Prisma 已知请求错误（P2002/P2025/P2003 等），避免依赖内部错误类 */
export function isPrismaKnownError(error: unknown): error is PrismaKnownErrorLike {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === 'string' && /^P\d{4}$/.test(candidate.code);
}

/** 唯一约束冲突（P2002） */
export function isUniqueConstraintError(error: unknown): boolean {
  return isPrismaKnownError(error) && error.code === 'P2002';
}

/** 提取 P2002 冲突字段（尽力而为，供 409 details 使用） */
export function uniqueTarget(error: unknown): string[] | undefined {
  if (!isPrismaKnownError(error)) return undefined;
  const meta = error.meta as { target?: unknown; modelName?: unknown } | undefined;
  const target = meta?.target;
  if (Array.isArray(target)) return target.map(String);
  if (typeof target === 'string') return [target];
  return undefined;
}
