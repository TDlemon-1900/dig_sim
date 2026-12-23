/**
 * Phase 2 / T2-18：IF-01 内部入站 HTTP 入口（仅供现场控制系统/模拟器；不是用户 API）。
 * 认证：`X-IF01-Token` 必须匹配环境变量 IF01_INBOUND_TOKEN（未配置时禁用，503）。
 * 请求体：{ events: If01InboundEvent[] }；逐条调用 ingestIf01Event → { data: { results } }。
 * 不注册在 /api/v1 用户路由前缀下，不参与 Cookie/JWT 鉴权。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { validationError, unauthorized, serviceUnavailable } from '../lib/errors';
import { ingestIf01Event } from '../services/field-ingestion';
import type { If01InboundEvent } from '../services/if01/simulator';

const bodySchema = z.object({
  events: z.array(z.unknown()).min(1).max(100),
});

function isValidEvent(value: unknown): value is If01InboundEvent {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate['messageType'] !== 'string') return false;
  return (
    (typeof candidate['messageId'] === 'string' && candidate['messageId'].length > 0) ||
    (typeof candidate['eventId'] === 'string' && candidate['eventId'].length > 0)
  );
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const if01InternalRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/if01/inbound',
    {
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: {
        tags: ['IF-01 内部'],
        summary: 'IF-01 入站事件（内部服务令牌；非用户 API）',
        body: bodySchema,
      },
    },
    async (request) => {
      const configured = process.env['IF01_INBOUND_TOKEN'];
      if (!configured) {
        throw serviceUnavailable('IF-01 入站接口未启用（IF01_INBOUND_TOKEN 未配置）');
      }
      const header = request.headers['x-if01-token'];
      const provided = typeof header === 'string' ? header : Array.isArray(header) ? (header[0] ?? '') : '';
      if (!tokenMatches(provided, configured)) {
        throw unauthorized('无效的 IF-01 服务令牌');
      }
      const events = request.body.events;
      if (!events.every(isValidEvent)) {
        throw validationError('events[] 中存在缺少 messageType/messageId(eventId) 的入站事件');
      }
      const receivedAt = new Date();
      const results = [];
      for (const event of events) {
        results.push(await ingestIf01Event(app.prisma, event, { receivedAt }));
      }
      return { data: { results } };
    },
  );
};
