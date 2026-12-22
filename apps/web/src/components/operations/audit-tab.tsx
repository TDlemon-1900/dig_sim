"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  History,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  X,
} from "lucide-react";
import {
  AUDIT_ENTITY_TYPES,
  ROLE_META,
  type RoleCode,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { formatDateTime, getInitials, shortCode } from "@/lib/format";
import {
  auditActionLabel,
  auditEntityLabel,
  roleTone,
} from "@/lib/status";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";

const PAGE_SIZE = 12;

const ROLE_CODES = Object.keys(ROLE_META) as RoleCode[];

function roleToneByName(roleName: string) {
  const matched = ROLE_CODES.find((code) => ROLE_META[code].name === roleName);
  return matched ? roleTone(matched) : "neutral";
}

export function AuditTab() {
  const [searchInput, setSearchInput] = useState("");
  const [entityType, setEntityType] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(searchInput.trim(), 350);

  const query = useQuery({
    queryKey: ["audit-logs", "list", { page, search: debouncedSearch, entityType }],
    queryFn: () =>
      api.auditLogs.list({
        page,
        pageSize: PAGE_SIZE,
        search: debouncedSearch || undefined,
        entityType: entityType || undefined,
      }),
    placeholderData: keepPreviousData,
  });

  const logs = query.data?.data ?? [];
  const meta = query.data?.meta;
  const hasFilters = searchInput.trim() !== "" || entityType !== "";

  function handleSearchChange(next: string) {
    setSearchInput(next);
    setPage(1);
  }

  function handleEntityTypeChange(next: string) {
    setEntityType(next);
    setPage(1);
  }

  function resetFilters() {
    setSearchInput("");
    setEntityType("");
    setPage(1);
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="审计日志"
        subtitle={
          meta
            ? `共 ${meta.total} 条 · 只追加、不可修改 · 按时间倒序`
            : "只追加、不可修改 · 按时间倒序"
        }
        icon={<ScrollText aria-hidden className="h-4 w-4" />}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching && !query.isLoading}
            aria-label="刷新审计日志"
          >
            {!(query.isFetching && !query.isLoading) ? (
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            ) : null}
            刷新
          </Button>
        }
      />

      <div className="flex flex-col gap-2.5 px-5 pb-3.5 pt-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          <div className="relative min-w-[200px] flex-1 sm:max-w-[320px]">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft"
            />
            <Input
              value={searchInput}
              onChange={(event) => handleSearchChange(event.target.value)}
              placeholder="搜索操作人 / 动作 / 摘要 / 实体编号…"
              aria-label="搜索审计日志"
              className="pl-9 pr-9"
            />
            {searchInput ? (
              <button
                type="button"
                onClick={() => handleSearchChange("")}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-soft transition hover:bg-surface-soft hover:text-ink"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <div className="w-full sm:w-[190px]">
            <Select
              value={entityType}
              onChange={(event) => handleEntityTypeChange(event.target.value)}
              aria-label="按实体类型筛选"
            >
              <option value="">全部实体类型</option>
              {AUDIT_ENTITY_TYPES.map((type) => (
                <option key={type} value={type}>
                  {auditEntityLabel(type)}
                </option>
              ))}
            </Select>
          </div>

          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={resetFilters} className="text-muted hover:text-ink">
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
              重置筛选
            </Button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted">
          {query.isFetching && !query.isLoading ? <Spinner label="正在更新…" /> : null}
          {meta ? (
            <span>
              共 <span className="font-semibold text-ink-soft tabular-nums">{meta.total}</span> 条
            </span>
          ) : null}
        </div>
      </div>

      {query.isLoading ? (
        <div className="space-y-3 px-5 pb-5">
          {Array.from({ length: 7 }).map((_, index) => (
            <div key={index} className="flex items-center gap-4">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-24" />
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <div className="px-5 pb-5">
          <ErrorState
            title="审计日志加载失败"
            message={getErrorMessage(query.error, "暂时无法获取审计日志，请稍后重试。")}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : logs.length === 0 ? (
        <div className="px-5 pb-5">
          {hasFilters ? (
            <EmptyState
              icon={Search}
              title="未找到匹配的审计记录"
              description="试试调整搜索关键字或实体类型；也可以清空筛选查看全部日志。"
              action={
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  清空筛选条件
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={History}
              title="暂无审计记录"
              description="登录、实验状态流转、设备维护、算法审批与告警处理等操作都会写入审计日志。"
            />
          )}
        </div>
      ) : (
        <>
          <Table className="min-w-[1080px]">
            <THead>
              <TR>
                <TH>时间</TH>
                <TH>操作人</TH>
                <TH>角色</TH>
                <TH>动作</TH>
                <TH>实体</TH>
                <TH>摘要</TH>
              </TR>
            </THead>
            <TBody>
              {logs.map((log) => (
                <TR key={log.id} className="hover:bg-surface-soft/70">
                  <TD
                    className="whitespace-nowrap font-mono text-[11px] tabular-nums text-muted"
                    title={formatDateTime(log.createdAt, "full")}
                  >
                    {formatDateTime(log.createdAt, "short")}
                  </TD>
                  <TD className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-soft text-[10px] font-semibold text-ink-soft ring-1 ring-inset ring-line">
                        {getInitials(log.actorName)}
                      </span>
                      <span className="text-[12.5px] font-medium text-ink">{log.actorName}</span>
                    </span>
                  </TD>
                  <TD className="whitespace-nowrap">
                    {log.actorRole ? (
                      <Badge tone={roleToneByName(log.actorRole)} dot>
                        {log.actorRole}
                      </Badge>
                    ) : (
                      <span className="text-[11.5px] text-muted-soft">—</span>
                    )}
                  </TD>
                  <TD className="whitespace-nowrap">
                    <span className="block text-[12.5px] font-medium text-ink-soft">
                      {auditActionLabel(log.action)}
                    </span>
                    <code className="mt-0.5 block font-mono text-[9.5px] text-muted-soft">
                      {log.action}
                    </code>
                  </TD>
                  <TD className="whitespace-nowrap">
                    <span className="block text-[12px] text-ink-soft">
                      {auditEntityLabel(log.entityType)}
                    </span>
                    {log.entityId ? (
                      <span
                        className="mt-0.5 block font-mono text-[9.5px] text-muted-soft"
                        title={log.entityId}
                      >
                        {shortCode(log.entityId, 14)}
                      </span>
                    ) : null}
                  </TD>
                  <TD className="max-w-[360px]">
                    <p className="line-clamp-2 text-[12px] leading-relaxed text-ink-soft" title={log.summary}>
                      {log.summary}
                    </p>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>

          {meta ? (
            <Pagination
              page={meta.page}
              totalPages={meta.totalPages}
              total={meta.total}
              unit="条日志"
              onPageChange={setPage}
              disabled={query.isFetching}
            />
          ) : null}
        </>
      )}
    </Card>
  );
}
