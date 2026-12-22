"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronRight,
  FlaskConical,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  EXPERIMENT_STATUSES,
  EXPERIMENT_STATUS_META,
  type ExperimentStatus,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, getInitials } from "@/lib/format";
import {
  experimentStatusStyle,
  formatPriority,
  priorityStyle,
} from "@/lib/status";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useSession } from "@/components/session-provider";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";

const PAGE_SIZE = 10;

type StatusFilter = ExperimentStatus | "ALL";

function parseStatusParam(value: string | null): StatusFilter {
  if (value && (EXPERIMENT_STATUSES as readonly string[]).includes(value)) {
    return value as ExperimentStatus;
  }
  return "ALL";
}

function ExperimentsSkeleton() {
  return (
    <div className="space-y-5">
      <div className="rounded-card border border-line bg-surface p-4 shadow-card">
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-8 w-24 rounded-full" />
          ))}
        </div>
        <div className="mt-4 flex gap-3 border-t border-line/70 pt-4">
          <Skeleton className="h-10 flex-1" />
          <Skeleton className="h-10 w-40" />
        </div>
      </div>
      <div className="rounded-card border border-line bg-surface shadow-card">
        <div className="flex items-center justify-between border-b border-line/80 px-5 py-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-4 w-16" />
        </div>
        <div className="space-y-3 p-5">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-12" />
          ))}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* View                                                                        */
/* -------------------------------------------------------------------------- */

function ExperimentsView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { hasPermission } = useSession();
  const canCreate = hasPermission("experiment:create");
  const canRead = hasPermission("experiment:read");

  const [status, setStatus] = useState<StatusFilter>(() => parseStatusParam(searchParams.get("status")));
  const [labAreaId, setLabAreaId] = useState<string>(() => searchParams.get("labAreaId") ?? "");
  const [searchInput, setSearchInput] = useState<string>(() => searchParams.get("search") ?? "");
  const [page, setPage] = useState<number>(() => {
    const raw = Number(searchParams.get("page"));
    return Number.isFinite(raw) && raw > 1 ? Math.floor(raw) : 1;
  });
  const debouncedSearch = useDebouncedValue(searchInput.trim(), 350);

  function syncUrl(next: {
    status: StatusFilter;
    labAreaId: string;
    search: string;
    page: number;
  }) {
    const params = new URLSearchParams();
    if (next.status !== "ALL") params.set("status", next.status);
    if (next.labAreaId) params.set("labAreaId", next.labAreaId);
    if (next.search.trim()) params.set("search", next.search.trim());
    if (next.page > 1) params.set("page", String(next.page));
    const query = params.toString();
    window.history.replaceState(null, "", `${pathname}${query ? `?${query}` : ""}`);
  }

  const listQuery = useQuery({
    queryKey: ["experiments", "list", { page, status, labAreaId, search: debouncedSearch }],
    queryFn: () =>
      api.experiments.list({
        page,
        pageSize: PAGE_SIZE,
        status: status === "ALL" ? undefined : status,
        labAreaId: labAreaId || undefined,
        search: debouncedSearch || undefined,
      }),
    placeholderData: keepPreviousData,
    enabled: canRead,
  });

  const summaryQuery = useQuery({
    queryKey: ["dashboard", "summary"],
    queryFn: () => api.dashboard.summary(),
    staleTime: 30_000,
    enabled: canRead,
  });

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 5 * 60_000,
    enabled: canRead,
  });

  const counts = summaryQuery.data?.applicationsByStatus;
  const totalAll = summaryQuery.data?.stats.applicationsTotal;
  const labAreas = lookupsQuery.data?.labAreas ?? [];

  const hasFilters = status !== "ALL" || labAreaId !== "" || searchInput.trim() !== "";
  const list = listQuery.data?.data ?? [];
  const meta = listQuery.data?.meta;

  function handleStatusChange(next: StatusFilter) {
    setStatus(next);
    setPage(1);
    syncUrl({ status: next, labAreaId, search: searchInput, page: 1 });
  }

  function handleLabAreaChange(next: string) {
    setLabAreaId(next);
    setPage(1);
    syncUrl({ status, labAreaId: next, search: searchInput, page: 1 });
  }

  function handleSearchChange(next: string) {
    setSearchInput(next);
    setPage(1);
    syncUrl({ status, labAreaId, search: next, page: 1 });
  }

  function handlePageChange(next: number) {
    setPage(next);
    syncUrl({ status, labAreaId, search: searchInput, page: next });
  }

  function resetFilters() {
    setStatus("ALL");
    setLabAreaId("");
    setSearchInput("");
    setPage(1);
    syncUrl({ status: "ALL", labAreaId: "", search: "", page: 1 });
  }

  function applyServerSearch() {
    const next = searchInput.trim();
    const params = new URLSearchParams();
    if (status !== "ALL") params.set("status", status);
    if (labAreaId) params.set("labAreaId", labAreaId);
    if (next) params.set("search", next);
    window.history.replaceState(null, "", `${pathname}${params.toString() ? `?${params.toString()}` : ""}`);
    void listQuery.refetch();
  }

  if (!canRead) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Experiments"
          title="实验管理"
          icon={<FlaskConical aria-hidden className="h-5 w-5" />}
          description="查看与筛选你权限范围内的实验申请。"
        />
        <PermissionDenied
          title="当前账号无权查看实验申请"
          description="查看实验申请需要 experiment:read 权限；当前角色不包含实验查看范围，请联系平台管理员或实验运营负责人调整角色。"
          required={["experiment:read"]}
          action={
            <Link
              href="/dashboard"
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition hover:bg-surface-soft"
            >
              返回概览
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Experiments"
        title="实验管理"
        icon={<FlaskConical aria-hidden className="h-5 w-5" />}
        description="查看与筛选你权限范围内的实验申请；按状态、实验区或关键字定位，进入详情后按当前权限执行排期、开工、中断核实等操作（按钮由服务端 allowedActions 计算）。"
        actions={
          <>
            <Button
              variant="secondary"
              size="md"
              onClick={() => void listQuery.refetch()}
              loading={listQuery.isFetching && !listQuery.isLoading}
              aria-label="刷新实验列表"
            >
              {!(listQuery.isFetching && !listQuery.isLoading) ? <RefreshCw aria-hidden className="h-4 w-4" /> : null}
              刷新
            </Button>
            {canCreate ? (
              <Link href="/experiments/new" className={buttonVariants({ variant: "primary", size: "md" })}>
                <Plus aria-hidden className="h-4 w-4" />
                新建实验
              </Link>
            ) : null}
          </>
        }
      />

      {/* Filters */}
      <Card>
        <div className="px-4 pt-4 sm:px-5">
          <div className="flex items-center gap-2 pb-3">
            <SlidersHorizontal aria-hidden className="h-3.5 w-3.5 text-muted" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">按状态筛选</span>
            <span className="ml-auto text-[11px] text-muted-soft">
              共 <span className="font-medium text-ink-soft tabular-nums">{totalAll ?? meta?.total ?? "—"}</span> 项申请
            </span>
          </div>
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-3.5">
            <button
              type="button"
              onClick={() => handleStatusChange("ALL")}
              aria-pressed={status === "ALL"}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                status === "ALL"
                  ? "border-ink bg-ink text-white shadow-[0_8px_18px_-10px_rgba(16,32,27,0.6)]"
                  : "border-line bg-surface text-ink-soft hover:border-line-strong hover:bg-surface-soft",
              )}
            >
              <span
                aria-hidden
                className={cn("h-1.5 w-1.5 rounded-full", status === "ALL" ? "bg-white/80" : "bg-[#93a29a]")}
              />
              全部
              {counts && totalAll !== undefined ? (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                    status === "ALL" ? "bg-white/15 text-white" : "bg-surface-soft text-muted",
                  )}
                >
                  {totalAll}
                </span>
              ) : null}
            </button>

            {EXPERIMENT_STATUSES.map((item) => {
              const style = experimentStatusStyle(item);
              const active = status === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => handleStatusChange(item)}
                  aria-pressed={active}
                  title={EXPERIMENT_STATUS_META[item].description}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                    active
                      ? "border-ink bg-ink text-white shadow-[0_8px_18px_-10px_rgba(16,32,27,0.6)]"
                      : "border-line bg-surface text-ink-soft hover:border-line-strong hover:bg-surface-soft",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn("h-1.5 w-1.5 rounded-full", active ? "bg-white/80" : style.dot)}
                  />
                  {EXPERIMENT_STATUS_META[item].label}
                  {counts ? (
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                        active ? "bg-white/15 text-white" : "bg-surface-soft text-muted",
                      )}
                    >
                      {counts[item] ?? 0}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-line/70 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
          <div className="flex flex-1 flex-wrap items-center gap-2.5">
            <div className="relative min-w-[200px] flex-1 sm:max-w-[320px]">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft"
              />
              <Input
                value={searchInput}
                onChange={(event) => handleSearchChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyServerSearch();
                  }
                }}
                placeholder="搜索实验编号 / 名称…"
                aria-label="搜索实验"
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
                value={labAreaId}
                onChange={(event) => handleLabAreaChange(event.target.value)}
                aria-label="按实验区筛选"
              >
                <option value="">全部实验区</option>
                {labAreas.map((area) => (
                  <option key={area.id} value={area.id}>
                    {area.name}
                  </option>
                ))}
              </Select>
            </div>

            {lookupsQuery.isError ? (
              <button
                type="button"
                onClick={() => void lookupsQuery.refetch()}
                className="text-[11px] font-medium text-danger underline-offset-2 hover:underline"
              >
                实验区选项加载失败，点击重试
              </button>
            ) : null}

            {hasFilters ? (
              <Button variant="ghost" size="sm" onClick={resetFilters} className="text-muted hover:text-ink">
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                重置筛选
              </Button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted">
            {listQuery.isFetching && !listQuery.isLoading ? <Spinner label="正在更新…" /> : null}
            {debouncedSearch !== searchInput.trim() ? (
              <span className="text-muted-soft">输入停止后自动搜索…</span>
            ) : null}
          </div>
        </div>
      </Card>

      {/* Table */}
      <Card className="overflow-hidden">
        <CardHeader
          title="实验申请列表"
          subtitle={
            listQuery.data
              ? `当前筛选命中 ${listQuery.data.meta.total} 项${meta && meta.totalPages > 1 ? ` · 第 ${meta.page} / ${meta.totalPages} 页` : ""}`
              : "按创建时间倒序排列"
          }
          icon={<FlaskConical aria-hidden className="h-4 w-4" />}
          action={
            <span className="text-[11px] text-muted-soft">
              每页 {PAGE_SIZE} 条
            </span>
          }
        />

        {listQuery.isLoading ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="flex items-center gap-4">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 flex-1" />
                <Skeleton className="h-5 w-16 rounded-full" />
                <Skeleton className="h-4 w-20" />
              </div>
            ))}
          </div>
        ) : listQuery.isError ? (
          <CardContent>
            <ErrorState
              title="实验列表加载失败"
              message={getErrorMessage(listQuery.error, "暂时无法获取实验申请列表，请稍后重试。")}
              onRetry={() => void listQuery.refetch()}
              retrying={listQuery.isFetching}
            />
          </CardContent>
        ) : list.length === 0 ? (
          <CardContent>
            {hasFilters ? (
              <EmptyState
                icon={Search}
                title="未找到匹配的实验申请"
                description="试试调整状态、实验区或搜索关键字；也可以清空筛选条件查看全部申请。"
                action={
                  <Button variant="secondary" size="sm" onClick={resetFilters}>
                    <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                    清空筛选条件
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={FlaskConical}
                title="还没有实验申请"
                description="提交第一项实验申请后，实验运营负责人会进行排期与开工安排。"
                action={
                  canCreate ? (
                    <Link href="/experiments/new" className={buttonVariants({ variant: "primary", size: "md" })}>
                      <Plus aria-hidden className="h-4 w-4" />
                      新建实验
                    </Link>
                  ) : (
                    <span className="text-xs text-muted">当前账号无创建实验权限，请联系实验运营负责人。</span>
                  )
                }
              />
            )}
          </CardContent>
        ) : (
          <>
            <Table className="min-w-[1120px] [&_td]:px-2.5 [&_td:first-child]:pl-5 [&_td:last-child]:pr-5 [&_th]:px-2.5 [&_th:first-child]:pl-5 [&_th:last-child]:pr-5">
              <THead>
                <TR>
                  <TH>编号</TH>
                  <TH>实验名称</TH>
                  <TH>实验区</TH>
                  <TH>模板 / 算法版本</TH>
                  <TH>优先级</TH>
                  <TH>状态</TH>
                  <TH>申请人</TH>
                  <TH>创建时间</TH>
                  <TH className="text-right">操作</TH>
                </TR>
              </THead>
              <TBody>
                {list.map((application) => {
                  const pStyle = priorityStyle(application.priority);
                  return (
                    <TR
                      key={application.id}
                      onClick={() => router.push(`/experiments/${application.id}`)}
                      className="cursor-pointer hover:bg-surface-soft/70"
                    >
                      <TD className="whitespace-nowrap font-mono text-[11.5px] text-muted">
                        {application.code}
                      </TD>
                      <TD className="min-w-[190px] max-w-[260px]">
                        <Link
                          href={`/experiments/${application.id}`}
                          onClick={(event) => event.stopPropagation()}
                          className="line-clamp-1 font-medium text-ink transition hover:text-brand"
                          title={application.name}
                        >
                          {application.name}
                        </Link>
                        <span className="mt-0.5 block truncate text-[11px] text-muted">
                          样件 {application.sample.name}
                        </span>
                      </TD>
                      <TD className="whitespace-nowrap text-[12px] text-muted">{application.labArea.name}</TD>
                      <TD className="max-w-[200px]">
                        <span className="block truncate text-[12px] font-medium text-ink-soft">
                          {application.template.name}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-muted">
                          {application.flowVersion.version} · {application.algorithmVersion.name}{" "}
                          {application.algorithmVersion.version}
                        </span>
                      </TD>
                      <TD>
                        <Badge tone={pStyle.tone} dot>
                          {formatPriority(application.priority)}
                        </Badge>
                      </TD>
                      <TD>
                        <StatusBadge
                          status={experimentStatusStyle(application.status)}
                          pulse={application.status === "RUNNING"}
                        />
                      </TD>
                      <TD className="whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-soft text-[10px] font-semibold text-ink-soft ring-1 ring-inset ring-line">
                            {getInitials(application.applicant.name)}
                          </span>
                          <span className="text-[12px] text-ink-soft">{application.applicant.name}</span>
                        </span>
                      </TD>
                      <TD
                        className="whitespace-nowrap text-[12px] text-muted tabular-nums"
                        title={formatDateTime(application.createdAt, "full")}
                      >
                        {formatDateTime(application.createdAt, "short")}
                      </TD>
                      <TD className="text-right">
                        <Link
                          href={`/experiments/${application.id}`}
                          onClick={(event) => event.stopPropagation()}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium text-brand transition hover:bg-brand-tint"
                        >
                          查看
                          <ChevronRight aria-hidden className="h-3.5 w-3.5" />
                        </Link>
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
                unit="项实验"
                onPageChange={handlePageChange}
                disabled={listQuery.isFetching}
              />
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function ExperimentsPage() {
  return (
    <Suspense fallback={<ExperimentsSkeleton />}>
      <ExperimentsView />
    </Suspense>
  );
}
