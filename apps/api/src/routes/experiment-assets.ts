/**
 * 实验资料下载：仅允许下载当前账号数据范围内的 AVAILABLE 本地文件（如归档报告）。
 * 安全：只接受 STORAGE_DIR 下的 file:// URI；校验字节数与 SHA256；禁止路径遍历。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_ROUTES, idParamSchema } from '@lab/shared';
import { canReadApplication, FORBIDDEN_APPLICATION_MESSAGE } from '../lib/access';
import { requireActor } from '../lib/auth';
import { env } from '../config/env';
import { conflict, forbidden, notFound } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';

export const experimentAssetRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.experimentAssets + '/:id/download',
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['实验申请'],
        summary: '下载实验资料（归档报告等本地文件）',
        description:
          '仅允许下载数据范围内、状态 AVAILABLE 的本地存储资料（如 report-*.md）；校验文件大小与 SHA256；不存在的资料返回 404，文件与登记不一致返回 409。',
        params: idParamSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const asset = await app.prisma.experimentAsset.findUnique({
        where: { id: request.params.id },
        include: {
          run: {
            include: {
              application: { select: { applicantId: true, projectId: true, labAreaId: true } },
            },
          },
        },
      });
      if (!asset || !asset.run) throw notFound('实验资料不存在');
      if (!canReadApplication(actor, asset.run.application)) {
        throw forbidden(FORBIDDEN_APPLICATION_MESSAGE);
      }
      if (asset.status !== 'AVAILABLE') throw conflict('资料当前不可下载（状态：' + asset.status + '）');
      if (!asset.storageUri || !asset.storageUri.startsWith('file:')) {
        throw notFound('该资料未关联可下载的本地文件');
      }
      let filePath: string;
      try {
        filePath = fileURLToPath(asset.storageUri);
      } catch {
        throw notFound('资料文件地址无效');
      }
      const storageRoot = path.resolve(env.STORAGE_DIR);
      const resolved = path.resolve(filePath);
      if (resolved !== storageRoot && !resolved.startsWith(storageRoot + path.sep)) {
        throw notFound('资料文件不存在');
      }
      if (!existsSync(resolved)) throw notFound('资料文件不存在（可能已被归档清理）');

      const buffer = readFileSync(resolved);
      const actualSize = statSync(resolved).size;
      const actualChecksum = createHash('sha256').update(buffer).digest('hex');
      if (
        (asset.sizeBytes !== null && asset.sizeBytes !== actualSize) ||
        (asset.checksum && asset.checksum !== actualChecksum)
      ) {
        throw conflict('资料文件与登记的大小/校验和不一致，请先联系平台管理员核对归档文件');
      }
      const fileName = asset.fileName ?? `asset-${asset.code}`;
      reply
        .header('Content-Type', asset.mimeType ?? 'application/octet-stream')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store');
      return reply.send(buffer);
    },
  );
};
