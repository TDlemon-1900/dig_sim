/**
 * API 路径与通用工具（前后端共享）。
 */
import type { PaginationMeta } from './dto.js';

export const API_PREFIX = '/api/v1';
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export const API_ROUTES = {
  health: '/health',
  login: '/auth/login',
  logout: '/auth/logout',
  me: '/auth/me',
  dashboardSummary: '/dashboard/summary',
  workbench: '/workbench',
  lookups: '/lookups',
  devices: '/devices',
  twinMap: '/twin/map',
  twinSimulation: '/twin/simulation',
  twinSimulationStream: '/twin/simulation/stream',
  experimentTemplates: '/experiment-templates',
  experimentApplications: '/experiment-applications',
  experimentAssets: '/experiment-assets',
  exports: '/exports',
  schedulingQueue: '/scheduling/queue',
  schedulingBoard: '/scheduling/board',
  schedulingTick: '/scheduling/tick',
  opsDataConsistency: '/ops/data-consistency',
  virtualBatches: '/virtual-batches',
  algorithmVersions: '/algorithm-versions',
  alerts: '/alerts',
  users: '/users',
  auditLogs: '/audit-logs',
} as const;

export type ApiRouteKey = keyof typeof API_ROUTES;

export function experimentApplicationPath(id: string): string {
  return `${API_ROUTES.experimentApplications}/${encodeURIComponent(id)}`;
}

export function experimentActionPath(id: string): string {
  return `${experimentApplicationPath(id)}/actions`;
}

export function devicePath(id: string): string {
  return `${API_ROUTES.devices}/${encodeURIComponent(id)}`;
}

export function virtualBatchPath(id: string): string {
  return `${API_ROUTES.virtualBatches}/${encodeURIComponent(id)}`;
}

export function experimentAssetDownloadPath(id: string): string {
  return `${API_ROUTES.experimentAssets}/${encodeURIComponent(id)}/download`;
}

export function exportDownloadPath(id: string): string {
  return `${API_ROUTES.exports}/${encodeURIComponent(id)}/download`;
}

export function algorithmVersionPath(id: string): string {
  return `${API_ROUTES.algorithmVersions}/${encodeURIComponent(id)}`;
}

export function algorithmReviewPath(id: string): string {
  return `${algorithmVersionPath(id)}/review`;
}

export function alertPath(id: string): string {
  return `${API_ROUTES.alerts}/${encodeURIComponent(id)}`;
}

export type QueryValue = string | number | boolean | null | undefined;

/** 拼装查询串（跳过 undefined / null / 空字符串） */
export function buildQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export function buildPaginationMeta(total: number, page: number, pageSize: number): PaginationMeta {
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  return { page, pageSize, total, totalPages };
}

/** 前端调用 API 的默认前缀（同源，经 Next.js 重写代理到后端） */
export const DEFAULT_API_BASE = API_PREFIX;
