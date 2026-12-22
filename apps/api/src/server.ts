/**
 * 服务入口：pnpm --filter @lab/api dev | start。
 * 优雅退出：SIGINT/SIGTERM → app.close()（关闭 HTTP、断开 Prisma 连接）。
 */
import { buildApp } from './app';
import { env } from './config/env';

async function main(): Promise<void> {
  const app = await buildApp();
  try {
    await app.listen({ host: env.API_HOST, port: env.API_PORT });
    app.log.info(
      {
        env: env.NODE_ENV,
        docs: `http://localhost:${env.API_PORT}/docs`,
        health: `http://localhost:${env.API_PORT}/health`,
        apiBase: `http://localhost:${env.API_PORT}/api/v1`,
      },
      '具身智能实验室数字孪生调度平台 API 已启动',
    );
  } catch (error) {
    app.log.error({ err: error }, 'API 启动失败');
    process.exit(1);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, '收到退出信号，正在优雅关闭…');
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, '优雅关闭失败');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  // 启动阶段（如 env 校验/数据库连接）失败
  console.error('[api] 启动失败：', error);
  process.exit(1);
});
