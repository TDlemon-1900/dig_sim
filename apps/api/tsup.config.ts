import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  // 依赖（含 @lab/shared、@prisma/client runtime）保持外部化；
  // 本地相对导入（含 generated/prisma）由 esbuild 打包。
  external: ['@lab/shared'],
});
