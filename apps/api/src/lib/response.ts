/**
 * 统一响应信封：成功 { data }；分页 { data, meta }；错误 { error }。
 */
import { buildPaginationMeta, type Paginated, type PaginationMeta } from '@lab/shared';

export interface PageParams {
  page: number;
  pageSize: number;
}

export interface PageSlice {
  skip: number;
  take: number;
}

export function pageSlice(query: PageParams): PageSlice {
  return { skip: (query.page - 1) * query.pageSize, take: query.pageSize };
}

export function ok<T>(data: T): { data: T } {
  return { data };
}

export function paginated<T>(
  data: T[],
  total: number,
  query: PageParams,
): Paginated<T> {
  const meta: PaginationMeta = buildPaginationMeta(total, query.page, query.pageSize);
  return { data, meta };
}
