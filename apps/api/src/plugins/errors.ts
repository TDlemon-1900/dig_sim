/**
 * 统一错误处理：
 *  - AppError → 对应状态码与 shared 错误码；
 *  - Zod 校验失败 → 400 VALIDATION_ERROR（details 为 [{path, message}]，便于前端字段级提示）；
 *  - Prisma 已知错误（P2002→409、P2025→404 等）映射；
 *  - Fastify 4xx（非法 JSON、空 body、限流 429 等）映射；
 *  - 未知异常 → 500（生产隐藏细节，日志含 requestId）。
 */
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import type { ApiErrorCode } from '@lab/shared';
import { isProduction } from '../config/env';
import { AppError, isPrismaKnownError, uniqueTarget } from '../lib/errors';
import { buildAuditData } from '../lib/audit';
import type { AppInstance } from '../types/app';

const FASTIFY_CODE_MESSAGES: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: '请求体不是合法的 JSON',
  FST_ERR_CTP_EMPTY_JSON_BODY: '请求体不能为空（Content-Type 为 application/json）',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: '不支持的 Content-Type，请使用 application/json',
  FST_ERR_CTP_BODY_TOO_LARGE: '请求体过大',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: '请求体长度不合法',
};

export function sendError(
  reply: FastifyReply,
  request: FastifyRequest,
  statusCode: number,
  code: ApiErrorCode,
  message: string,
  details?: unknown,
): FastifyReply {
  reply.header('x-request-id', request.id);
  const error: { code: ApiErrorCode; message: string; details?: unknown; requestId?: string } = {
    code,
    message,
    requestId: request.id,
  };
  if (details !== undefined) {
    error.details = details;
  }
  return reply.code(statusCode).send({ error });
}

interface ValidationDetail {
  path: string[];
  message: string;
}

export function registerErrorHandlers(app: AppInstance): void {
  app.setNotFoundHandler((request, reply) => {
    sendError(reply, request, 404, 'NOT_FOUND', `接口不存在：${request.method} ${request.url}`);
  });

  app.setErrorHandler(async (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    // 1) 业务错误
    if (error instanceof AppError) {
      // T2-36 起步：已认证主体的 403 拒绝写审计（CSRF 阶段无 authUser 的拒绝跳过）
      if (error.statusCode === 403 && request.authUser) {
        try {
          await app.prisma.auditLog.create({
            data: buildAuditData(request.authUser, {
              action: 'authz.forbidden',
              entityType: 'Route',
              entityId: null,
              summary: `403 拒绝：${request.method} ${request.url} — ${error.message}`,
              details: { method: request.method, url: request.url, reason: error.message },
            }),
          });
        } catch (auditError) {
          request.log.error({ err: auditError }, '403 审计写入失败');
        }
      }
      return sendError(reply, request, error.statusCode, error.code, error.message, error.details);
    }

    // 2) Zod 请求校验失败（fastify-type-provider-zod）
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details: ValidationDetail[] = error.validation.map((item) => ({
        path: item.instancePath.split('/').filter(Boolean),
        message: item.message ?? '参数不合法',
      }));
      const first = details[0];
      const hint = first ? `：${first.path.join('.') || '请求参数'} ${first.message}` : '';
      return sendError(reply, request, 400, 'VALIDATION_ERROR', `请求参数校验失败${hint}`, details);
    }

    // 3) Prisma 已知错误（CR-16：并发/事务冲突 → 409 retryable；DB 不可达 → 503；不返回 500）
    if (isPrismaKnownError(error)) {
      switch (error.code) {
        case 'P2002': {
          const target = uniqueTarget(error);
          return sendError(
            reply,
            request,
            409,
            'CONFLICT',
            '数据已存在或唯一约束冲突，请刷新后重试',
            { retryable: true, ...(target ? { target } : {}) },
          );
        }
        case 'P2034':
          return sendError(reply, request, 409, 'CONFLICT', '并发操作冲突（事务写冲突/死锁），请刷新后重试', {
            retryable: true,
          });
        case 'P2028':
          return sendError(reply, request, 409, 'CONFLICT', '事务执行冲突或超时，请重试', {
            retryable: true,
          });
        case 'P2025':
          return sendError(reply, request, 404, 'NOT_FOUND', '记录不存在或已被删除');
        case 'P2003':
        case 'P2014':
          return sendError(reply, request, 409, 'CONFLICT', '关联数据不存在或仍被引用，无法完成该操作');
        case 'P2023':
          return sendError(reply, request, 400, 'BAD_REQUEST', '请求参数格式或标识无效');
        case 'P1001':
        case 'P1002':
        case 'P1008':
        case 'P1017':
          request.log.error({ err: error, requestId: request.id }, '数据库暂不可用');
          return sendError(reply, request, 503, 'SERVICE_UNAVAILABLE', '数据库暂不可用，请稍后重试');
        default:
          break;
      }
    }

    // 3.1) 原生 PostgreSQL 死锁/序列化失败（40P01/40001）兜底 → 409 retryable
    if (/40P01|40001|deadlock detected|could not serialize|write conflict/i.test(error.message ?? '')) {
      return sendError(reply, request, 409, 'CONFLICT', '并发操作冲突（数据库死锁/序列化失败），请刷新后重试', {
        retryable: true,
      });
    }

    // 4) Fastify 内置 4xx（含限流 429、415/413 保留语义）
    const statusCode = typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (statusCode === 429) {
      return sendError(reply, request, 429, 'RATE_LIMITED', '请求过于频繁，请稍后重试');
    }
    if (statusCode >= 400 && statusCode < 500) {
      if (error.validation && error.validation.length > 0) {
        const details: ValidationDetail[] = error.validation.map((item) => ({
          path: (item.instancePath ?? '').split('/').filter(Boolean),
          message: item.message ?? '参数不合法',
        }));
        return sendError(reply, request, 400, 'VALIDATION_ERROR', '请求参数校验失败', details);
      }
      if (statusCode === 415) {
        return sendError(
          reply,
          request,
          415,
          'BAD_REQUEST',
          '不支持的 Content-Type，请使用 application/json',
        );
      }
      if (statusCode === 413) {
        return sendError(reply, request, 413, 'BAD_REQUEST', '请求体过大');
      }
      const translated = error.code ? FASTIFY_CODE_MESSAGES[error.code] : undefined;
      const message = translated ?? error.message ?? '请求无效';
      if (statusCode === 401) return sendError(reply, request, 401, 'UNAUTHORIZED', '未登录或登录已过期，请重新登录');
      if (statusCode === 403) return sendError(reply, request, 403, 'FORBIDDEN', '当前账号无权执行该操作');
      if (statusCode === 404) return sendError(reply, request, 404, 'NOT_FOUND', '请求的资源不存在');
      if (statusCode === 409) return sendError(reply, request, 409, 'CONFLICT', message);
      return sendError(reply, request, 400, 'BAD_REQUEST', message);
    }

    // 5) 未知异常：记录日志（含 requestId），不向客户端泄露堆栈
    request.log.error({ err: error, requestId: request.id }, '未处理的服务端异常');
    const message = isProduction
      ? '服务器内部错误，请稍后重试'
      : `服务器内部错误：${error.message || '未知错误'}`;
    return sendError(reply, request, 500, 'INTERNAL_ERROR', message);
  });
}
