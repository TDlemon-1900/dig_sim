/**
 * Phase 2 / T2-35 起步：Idempotency-Key 幂等中间件（app-level preHandler + onSend）。
 * - 仅对携带 Idempotency-Key 的已认证写请求生效（无 header 的旧客户端完全兼容）；
 * - 唯一键 (actorId, method, routeKey, idempotencyKey)，请求哈希覆盖 route/params/query/body；
 * - 首次 → PROCESSING；成功响应 → COMPLETED + responseSnapshot；
 * - 同键同哈希 COMPLETED → 直接重放原 status/响应并带 idempotency-replayed:true；
 * - 同键异哈希 / 同键并发 PROCESSING → 409 CONFLICT；
 * - 失败响应 → FAILED（允许后续重试同键）；过期记录可被新请求替换。
 * 说明：当前版本尚未做重放前权限复核与 TTL 清理任务（为后续增量）。
 */
import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { badRequest, conflict } from '../lib/errors';
import { authenticateRequest } from '../lib/auth';
import type { AppInstance } from '../types/app';

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const RECORD_TTL_MS = 24 * 60 * 60 * 1000;

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(',')}}`;
}

export function registerIdempotency(app: AppInstance): void {
  const activeRecordIds = new WeakMap<FastifyRequest, string>();

  app.addHook('preHandler', async (request, reply) => {
    if (!WRITE_METHODS.has(request.method)) return;
    const header = request.headers['idempotency-key'];
    const key = typeof header === 'string' ? header.trim() : '';
    if (!key) return;
    if (key.length > 200) throw badRequest('Idempotency-Key 过长（最多 200 字符）');

    // 提前解析 token 取 actorId；完整会话/权限校验仍由路由 authenticate 执行
    let actorId: string | undefined;
    try {
      const authorization = request.headers.authorization;
      const bearer =
        typeof authorization === 'string' && authorization.startsWith('Bearer ')
          ? authorization.slice(7)
          : undefined;
      const token = request.cookies?.['lab_session'] ?? bearer;
      if (token) {
        const payload = await app.jwt.verify<{ sub?: string }>(token);
        if (typeof payload.sub === 'string' && payload.sub.length > 0) actorId = payload.sub;
      }
    } catch {
      // 无/无效令牌：交给路由认证返回 401
    }
    if (!actorId) return;

    const routeKey = `${request.method} ${request.routeOptions.url ?? request.url.split('?')[0]}`;
    const requestHash = createHash('sha256')
      .update(
        stableStringify({
          routeKey,
          params: request.params ?? {},
          query: request.query ?? {},
          body: request.body ?? null,
        }),
      )
      .digest('hex');
    const now = new Date();
    const existing = await app.prisma.idempotencyRecord.findFirst({
      where: { actorId, method: request.method, routeKey, idempotencyKey: key },
    });

    let replaceExisting = false;
    if (existing) {
      if (existing.expiresAt.getTime() <= now.getTime()) {
        await app.prisma.idempotencyRecord.deleteMany({ where: { id: existing.id } });
      } else if (existing.requestHash !== requestHash) {
        throw conflict('Idempotency-Key 已用于不同的请求参数或载荷', { code: 'IDEMPOTENCY_MISMATCH' });
      } else if (existing.status === 'PROCESSING') {
        throw conflict('相同 Idempotency-Key 的请求正在处理中，请稍后重试', {
          code: 'IDEMPOTENCY_IN_PROGRESS',
        });
      } else if (existing.status === 'COMPLETED') {
        // 重放前重新校验会话（登出/改角色/改密撤销后不得凭旧 token 重放已存响应）
        await authenticateRequest(app, request);
        reply.header('idempotency-replayed', 'true');
        return reply.code(existing.httpStatus ?? 200).send(existing.responseSnapshot);
      } else {
        // FAILED：允许同键重试
        replaceExisting = true;
      }
    }
    if (replaceExisting) {
      await app.prisma.idempotencyRecord.deleteMany({ where: { id: existing!.id } });
    }
    try {
      const created = await app.prisma.idempotencyRecord.create({
        data: {
          actorId,
          method: request.method,
          routeKey,
          idempotencyKey: key,
          requestHash,
          status: 'PROCESSING',
          expiresAt: new Date(now.getTime() + RECORD_TTL_MS),
        },
        select: { id: true },
      });
      activeRecordIds.set(request, created.id);
    } catch (error) {
      if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
        throw conflict('相同 Idempotency-Key 的请求正在处理中，请稍后重试', {
          code: 'IDEMPOTENCY_IN_PROGRESS',
        });
      }
      throw error;
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const recordId = activeRecordIds.get(request);
    if (!recordId) return payload;
    activeRecordIds.delete(request);
    const httpStatus = reply.statusCode;
    try {
      if (httpStatus >= 200 && httpStatus < 300) {
        let snapshot: unknown = payload;
        if (typeof payload === 'string') {
          try {
            snapshot = JSON.parse(payload);
          } catch {
            // 非 JSON 响应按原字符串存储（通常不会发生）
          }
        }
        await app.prisma.idempotencyRecord.update({
          where: { id: recordId },
          data: {
            status: 'COMPLETED',
            httpStatus,
            responseSnapshot: snapshot as object,
            completedAt: new Date(),
          },
        });
      } else {
        await app.prisma.idempotencyRecord.update({
          where: { id: recordId },
          data: { status: 'FAILED', httpStatus, completedAt: new Date() },
        });
      }
    } catch (error) {
      request.log.error({ err: error, recordId }, '更新幂等记录失败');
    }
    return payload;
  });
}
