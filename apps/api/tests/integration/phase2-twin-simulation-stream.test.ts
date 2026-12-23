/**
 * 数字孪生实时仿真 SSE：真实 HTTP 流上连续推送 snapshot；断开后服务端清理定时器。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import type { TwinSimulationDTO } from '@lab/shared';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const count = await prisma.user.count();
    await prisma.$disconnect();
    return count > 0;
  } catch {
    return false;
  }
})();
const describeIfDb = dbReady ? describe : describe.skip;

describeIfDb('数字孪生实时仿真 SSE stream', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let baseUrl = '';
  let cookie = '';
  let areaId = '';

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'Admin@12345' },
    });
    expect(login.statusCode).toBe(200);
    cookie = (login.cookies ?? []).map((item) => `${item.name}=${item.value}`).join('; ');
    areaId = (await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } })).id;
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('未登录 401；携带 Cookie 建立 text/event-stream，收到首帧与下一 tick 两帧 snapshot 且虚拟时刻前进', async () => {
    const denied = await fetch(`${baseUrl}/api/v1/twin/simulation/stream?labAreaId=${areaId}`);
    expect(denied.status).toBe(401);

    const controller = new AbortController();
    const res = await fetch(
      `${baseUrl}/api/v1/twin/simulation/stream?labAreaId=${areaId}&speed=3600&loop=0`,
      { headers: { cookie }, signal: controller.signal },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body?.getReader();
    expect(reader).toBeTruthy();

    const decoder = new TextDecoder();
    const snapshots: TwinSimulationDTO[] = [];
    let buffer = '';
    const readUntilTwo = (async () => {
      while (snapshots.length < 2) {
        const chunk = await reader!.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          if (!block.startsWith('event: snapshot')) continue;
          const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
          if (dataLine) snapshots.push((JSON.parse(dataLine.slice(6)) as { data: TwinSimulationDTO }).data);
        }
      }
    })();
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('SSE 2 帧超时')), 5000),
    );
    await Promise.race([readUntilTwo, timeout]);

    expect(snapshots.length).toBe(2);
    expect(snapshots[0]!.labArea.code).toBe('AREA-A');
    expect(snapshots[0]!.simulation.virtualAt).toBe(snapshots[0]!.simulation.window.startAt);
    const delta = new Date(snapshots[1]!.simulation.virtualAt).getTime() - new Date(snapshots[0]!.simulation.virtualAt).getTime();
    expect(delta).toBe(3600 * 1000);
    expect(snapshots[1]!.applications.length).toBeGreaterThan(0);

    controller.abort();
    await reader!.cancel().catch(() => undefined);
  }, 10_000);
});
