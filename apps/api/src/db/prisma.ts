/**
 * Prisma 7 客户端（驱动适配器 @prisma/adapter-pg）。
 * 生成产物为 TypeScript 源码（generated/prisma），由 tsx / tsup 处理。
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { env } from '../config/env';
import { PrismaClient } from '../../generated/prisma/client';

export type Db = PrismaClient;

/** 创建独立的 PrismaClient（种子、测试或自定义数据源时使用） */
export function createPrismaClient(databaseUrl: string = env.DATABASE_URL): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
    log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
}

let singleton: PrismaClient | undefined;

/** 进程级单例（API 运行时使用） */
export function getPrisma(): PrismaClient {
  if (!singleton) {
    singleton = createPrismaClient();
  }
  return singleton;
}

/** 关闭单例（优雅退出/测试清理） */
export async function disconnectPrisma(): Promise<void> {
  if (singleton) {
    const client = singleton;
    singleton = undefined;
    await client.$disconnect();
  }
}
