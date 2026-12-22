"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  KeyRound,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  X,
} from "lucide-react";
import {
  PERMISSION_META,
  ROLE_META,
  type RoleCode,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { formatDateTime, formatRelative, getInitials } from "@/lib/format";
import { roleTone } from "@/lib/status";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";

const PAGE_SIZE = 10;

export function UsersTab() {
  const [searchInput, setSearchInput] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(searchInput.trim(), 350);

  const query = useQuery({
    queryKey: ["users", "list", { page, search: debouncedSearch }],
    queryFn: () =>
      api.users.list({
        page,
        pageSize: PAGE_SIZE,
        search: debouncedSearch || undefined,
      }),
    placeholderData: keepPreviousData,
  });

  const users = query.data?.data ?? [];
  const meta = query.data?.meta;
  const hasFilters = searchInput.trim() !== "";

  function handleSearchChange(next: string) {
    setSearchInput(next);
    setPage(1);
  }

  function resetFilters() {
    setSearchInput("");
    setPage(1);
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="用户与角色"
        subtitle={
          meta
            ? `共 ${meta.total} 个账号 · 权限由角色统一授予`
            : "角色与权限由平台统一维护"
        }
        icon={<Users aria-hidden className="h-4 w-4" />}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching && !query.isLoading}
            aria-label="刷新用户列表"
          >
            {!(query.isFetching && !query.isLoading) ? (
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            ) : null}
            刷新
          </Button>
        }
      />

      <div className="flex flex-col gap-2.5 px-5 pb-3.5 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-[320px]">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft"
          />
          <Input
            value={searchInput}
            onChange={(event) => handleSearchChange(event.target.value)}
            placeholder="搜索姓名 / 用户名 / 邮箱…"
            aria-label="搜索用户"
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
        <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted">
          {query.isFetching && !query.isLoading ? <Spinner label="正在更新…" /> : null}
          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={resetFilters} className="text-muted hover:text-ink">
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
              重置
            </Button>
          ) : null}
        </div>
      </div>

      {query.isLoading ? (
        <div className="space-y-3 px-5 pb-5">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="flex items-center gap-4">
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-5 w-20 rounded-full" />
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <div className="px-5 pb-5">
          <ErrorState
            title="用户列表加载失败"
            message={getErrorMessage(query.error, "暂时无法获取用户与角色信息，请稍后重试。")}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : users.length === 0 ? (
        <div className="px-5 pb-5">
          {hasFilters ? (
            <EmptyState
              icon={Search}
              title="未找到匹配的用户"
              description="试试调整搜索关键字，或清空搜索查看全部账号。"
              action={
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  清空搜索
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Users}
              title="暂无用户账号"
              description="平台账号由管理员创建并分配角色；如账号缺失，请联系平台管理员。"
            />
          )}
        </div>
      ) : (
        <>
          <Table className="min-w-[980px]">
            <THead>
              <TR>
                <TH>姓名</TH>
                <TH>用户名</TH>
                <TH>角色</TH>
                <TH>权限数</TH>
                <TH>状态</TH>
                <TH>最后登录</TH>
                <TH>创建时间</TH>
              </TR>
            </THead>
            <TBody>
              {users.map((user) => {
                const roleMeta = ROLE_META[user.role.code as RoleCode];
                const permissionLabels = user.permissions.map(
                  (permission) => PERMISSION_META[permission] ?? permission,
                );
                return (
                  <TR key={user.id} className="hover:bg-surface-soft/70">
                    <TD>
                      <span className="flex items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#1d4a43] to-[#0f766e] text-[11px] font-semibold text-white">
                          {getInitials(user.displayName)}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium text-ink">
                            {user.displayName}
                          </span>
                          <span className="block max-w-[180px] truncate text-[10.5px] text-muted">
                            {user.email ?? "未登记邮箱"}
                          </span>
                        </span>
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[11.5px] text-muted">
                      @{user.username}
                    </TD>
                    <TD>
                      <span className="flex flex-col items-start gap-1">
                        <Badge tone={roleTone(user.role.code)} dot>
                          {user.role.name}
                        </Badge>
                        {roleMeta ? (
                          <span className="font-mono text-[9.5px] text-muted-soft">
                            {user.role.code} · {roleMeta.docRole}
                          </span>
                        ) : (
                          <span className="font-mono text-[9.5px] text-muted-soft">
                            {user.role.code}
                          </span>
                        )}
                      </span>
                    </TD>
                    <TD>
                      <span
                        className="inline-flex cursor-help items-center gap-1 rounded-lg border border-line bg-surface-soft px-2 py-1 text-[11px] font-medium text-ink-soft"
                        title={permissionLabels.length > 0 ? permissionLabels.join("、") : "未授予权限"}
                      >
                        <KeyRound aria-hidden className="h-3 w-3 text-muted-soft" />
                        <span className="tabular-nums">{user.permissions.length}</span> 项
                      </span>
                    </TD>
                    <TD>
                      {user.isActive ? (
                        <Badge tone="success" dot>
                          启用
                        </Badge>
                      ) : (
                        <Badge tone="neutral" dot>
                          停用
                        </Badge>
                      )}
                    </TD>
                    <TD
                      className="whitespace-nowrap text-[12px] text-muted"
                      title={user.lastLoginAt ? formatDateTime(user.lastLoginAt, "full") : "尚无登录记录"}
                    >
                      {user.lastLoginAt ? formatRelative(user.lastLoginAt) : "从未登录"}
                    </TD>
                    <TD
                      className="whitespace-nowrap text-[12px] text-muted tabular-nums"
                      title={formatDateTime(user.createdAt, "full")}
                    >
                      {formatDateTime(user.createdAt, "short")}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>

          {meta ? (
            <Pagination
              page={meta.page}
              totalPages={meta.totalPages}
              total={meta.total}
              unit="个账号"
              onPageChange={setPage}
              disabled={query.isFetching}
            />
          ) : null}
        </>
      )}
    </Card>
  );
}
