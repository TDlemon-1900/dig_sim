"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Ban,
  BrainCircuit,
  CheckCircle2,
  FileText,
  Info,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  ALGORITHM_STATUSES,
  ALGORITHM_STATUS_META,
  type AlgorithmStatus,
  type AlgorithmVersionDTO,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { algorithmStatusStyle } from "@/lib/status";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useSession } from "@/components/session-provider";
import {
  CreateAlgorithmDialog,
  ReviewAlgorithmDialog,
  type ReviewMode,
} from "@/components/algorithms/algorithm-dialogs";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

const PAGE_SIZE = 8;
const ALL_LIMIT = 100;

type StatusFilter = AlgorithmStatus | "ALL";

interface ReviewTarget {
  algorithm: AlgorithmVersionDTO;
  mode: ReviewMode;
}

function AlgorithmCardSkeleton() {
  return (
    <div className="rounded-card border border-line bg-surface p-5 shadow-card">
      <div className="flex items-start gap-3">
        <Skeleton className="h-10 w-10 rounded-xl" />
        <div className="flex-1 space-y-2">
          <div className="flex gap-2">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-5 w-14 rounded-md" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <Skeleton className="h-3 w-56" />
        </div>
      </div>
      <Skeleton className="mt-4 h-4 w-full" />
      <div className="mt-4 grid gap-3 border-t border-line/70 pt-4 sm:grid-cols-2">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Card                                                                        */
/* -------------------------------------------------------------------------- */

function AlgorithmCard({
  algorithm,
  canApprove,
  currentUserId,
  onReview,
}: {
  algorithm: AlgorithmVersionDTO;
  canApprove: boolean;
  currentUserId: string;
  onReview: (mode: ReviewMode) => void;
}) {
  const style = algorithmStatusStyle(algorithm.status);
  const isPending = algorithm.status === "PENDING_REVIEW";
  const isSelf = algorithm.submittedBy?.id === currentUserId;
  const canReview = canApprove && isPending && !isSelf;
  const selfBlocked = canApprove && isPending && isSelf;

  return (
    <Card className="p-5 transition-all duration-200 hover:border-line-strong hover:shadow-[0_18px_40px_-28px_rgba(16,32,27,0.45)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-tint text-brand ring-1 ring-inset ring-brand/10">
            <BrainCircuit aria-hidden className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold leading-6 tracking-tight text-ink">
                {algorithm.name}
              </h2>
              <span className="rounded-md border border-line bg-surface-soft px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-soft">
                {algorithm.version}
              </span>
              {algorithm.framework ? (
                <span className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
                  {algorithm.framework}
                </span>
              ) : null}
              <StatusBadge status={style} />
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted">
              <span>提交人 {algorithm.submittedBy?.name ?? "—"}</span>
              <span aria-hidden className="text-line-strong">·</span>
              <span title={formatDateTime(algorithm.submittedAt, "full")}>
                提交 {formatDateTime(algorithm.submittedAt, "short")}
              </span>
              {algorithm.approvedAt ? (
                <>
                  <span aria-hidden className="text-line-strong">·</span>
                  <span title={formatDateTime(algorithm.approvedAt, "full")}>
                    批准 {formatDateTime(algorithm.approvedAt, "short")}
                  </span>
                </>
              ) : null}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {canReview ? (
            <>
              <Button variant="primary" size="sm" onClick={() => onReview("APPROVE")}>
                <CheckCircle2 aria-hidden className="h-3.5 w-3.5" />
                批准
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onReview("REJECT")}
                className="border-danger/30 text-danger hover:border-danger/45 hover:bg-danger-soft hover:text-danger-strong"
              >
                <Ban aria-hidden className="h-3.5 w-3.5" />
                驳回
              </Button>
            </>
          ) : isPending && !canApprove ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-soft px-2.5 py-1.5 text-[10.5px] text-muted">
              <Lock aria-hidden className="h-3 w-3" />
              等待授权审核人处理
            </span>
          ) : null}
        </div>
      </div>

      {algorithm.description ? (
        <p
          className="mt-3 line-clamp-2 text-[12.5px] leading-relaxed text-ink-soft"
          title={algorithm.description}
        >
          {algorithm.description}
        </p>
      ) : null}

      <dl className="mt-4 grid gap-x-6 gap-y-3.5 border-t border-line/70 pt-4 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-soft">
            <FileText aria-hidden className="h-3 w-3" />
            评测依据
          </dt>
          <dd className="mt-1.5 break-words text-[12px] leading-relaxed text-ink-soft">
            {algorithm.evaluationBasis || <span className="text-muted-soft">未填写</span>}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-soft">
            <Layers aria-hidden className="h-3 w-3" />
            批准适用范围
          </dt>
          <dd className="mt-1.5 break-words text-[12px] leading-relaxed text-ink-soft">
            {algorithm.approvalScope || (
              <span className="text-muted-soft">不限实验区 / 项目（以审批记录为准）</span>
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-soft">
            提交信息
          </dt>
          <dd className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-soft">
            <span className="font-medium">{algorithm.submittedBy?.name ?? "—"}</span>
            <span className="text-[11px] text-muted">
              {formatDateTime(algorithm.submittedAt, "full")}
            </span>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-soft">
            审批信息
          </dt>
          <dd className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-soft">
            {algorithm.approvedBy ? (
              <>
                <span className="font-medium">{algorithm.approvedBy.name}</span>
                <span className="text-[11px] text-muted">
                  {formatDateTime(algorithm.approvedAt, "full")}
                </span>
              </>
            ) : (
              <span className="text-muted-soft">
                {algorithm.status === "PENDING_REVIEW" ? "待审核，尚未批准" : "尚未审批"}
              </span>
            )}
          </dd>
        </div>
      </dl>

      {selfBlocked ? (
        <div className="mt-3.5 flex items-start gap-2 rounded-xl border border-amber/20 bg-amber-soft/50 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-strong">
          <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            提交人不可自审：当前账号是该版本的提交人，审批需由其他具备
            <code className="mx-1 rounded bg-white/60 px-1 py-px font-mono text-[10px]">algorithm:approve</code>
            权限的账号完成。
          </span>
        </div>
      ) : null}
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function AlgorithmsPage() {
  const { user, hasPermission } = useSession();
  const canRead = hasPermission("algorithm:read");
  const canCreate = hasPermission("algorithm:create");
  const canApprove = hasPermission("algorithm:approve");

  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<ReviewTarget | null>(null);

  const debouncedSearch = useDebouncedValue(searchInput.trim(), 350);

  const listQuery = useQuery({
    queryKey: ["algorithms", "list", { page, status, search: debouncedSearch }],
    queryFn: () =>
      api.algorithms.list({
        page,
        pageSize: PAGE_SIZE,
        status: status === "ALL" ? undefined : status,
        search: debouncedSearch || undefined,
      }),
    placeholderData: keepPreviousData,
    enabled: canRead,
  });

  const allQuery = useQuery({
    queryKey: ["algorithms", "all"],
    queryFn: () => api.algorithms.list({ page: 1, pageSize: ALL_LIMIT }),
    staleTime: 30_000,
    enabled: canRead && canApprove,
  });

  if (!canRead) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Algorithms"
          title="算法与资料"
          description="查看算法版本、评测依据与审批状态。"
        />
        <PermissionDenied
          title="当前账号无权查看算法版本"
          description="查看算法与资料需要 algorithm:read 权限，请联系平台管理员开通。"
          required={["algorithm:read"]}
        />
      </div>
    );
  }

  const list = listQuery.data?.data ?? [];
  const meta = listQuery.data?.meta;
  const hasFilters = status !== "ALL" || searchInput.trim() !== "";

  const counts = Object.fromEntries(ALGORITHM_STATUSES.map((item) => [item, 0])) as Record<
    AlgorithmStatus,
    number
  >;
  for (const item of allQuery.data?.data ?? []) {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
  }
  const countsAvailable = allQuery.isSuccess;
  const totalAll = allQuery.data?.meta.total ?? 0;

  function handleStatusChange(next: StatusFilter) {
    setStatus(next);
    setPage(1);
  }

  function handleSearchChange(next: string) {
    setSearchInput(next);
    setPage(1);
  }

  function resetFilters() {
    setStatus("ALL");
    setSearchInput("");
    setPage(1);
  }

  function handleReview(algorithm: AlgorithmVersionDTO, mode: ReviewMode) {
    setReviewTarget({ algorithm, mode });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Algorithms & Assets"
        title="算法与资料"
        icon={<BrainCircuit aria-hidden className="h-5 w-5" />}
        description="查看算法版本、评测依据、适用范围与审批状态；研发人员提交版本后进入待审核，由授权审核人批准后方可用于实机实验与虚拟评测。"
        actions={
          <>
            <Button
              variant="secondary"
              size="md"
              onClick={() => void listQuery.refetch()}
              loading={listQuery.isFetching && !listQuery.isLoading}
              aria-label="刷新算法版本列表"
            >
              {!(listQuery.isFetching && !listQuery.isLoading) ? (
                <RefreshCw aria-hidden className="h-4 w-4" />
              ) : null}
              刷新
            </Button>
            {canCreate ? (
              <Button variant="primary" size="md" onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden className="h-4 w-4" />
                提交算法版本
              </Button>
            ) : null}
          </>
        }
      />

      {/* Governance notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-brand/15 bg-brand-tint px-4 py-3 text-[12px] leading-relaxed text-brand-strong">
        <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <p className="font-medium">提交 ≠ 批准：审批与实机准入分离</p>
          <p className="mt-0.5 text-[12px] text-brand-strong/80">
            算法版本提交后进入“待审核”；批准 / 驳回需具备
            <code className="mx-1 rounded bg-white/60 px-1 py-px font-mono text-[10px]">algorithm:approve</code>
            权限，且提交人不可自审（系统强制校验）。仅“已批准”的版本会出现在新建实验的算法版本选项中，且受批准适用范围约束。
          </p>
        </div>
      </div>

      {/* Tabs + search */}
      <Card>
        <div className="px-4 pt-4 sm:px-5">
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
              {countsAvailable ? (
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

            {ALGORITHM_STATUSES.map((item) => {
              const style = algorithmStatusStyle(item);
              const active = status === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => handleStatusChange(item)}
                  aria-pressed={active}
                  title={ALGORITHM_STATUS_META[item].description}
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
                  {ALGORITHM_STATUS_META[item].label}
                  {countsAvailable ? (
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

        <div className="flex flex-col gap-3 border-t border-line/70 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex flex-1 flex-wrap items-center gap-2.5">
            <div className="relative min-w-[200px] flex-1 sm:max-w-[340px]">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft"
              />
              <Input
                value={searchInput}
                onChange={(event) => handleSearchChange(event.target.value)}
                placeholder="搜索算法名称 / 版本 / 框架…"
                aria-label="搜索算法版本"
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
            {hasFilters ? (
              <Button variant="ghost" size="sm" onClick={resetFilters} className="text-muted hover:text-ink">
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                重置筛选
              </Button>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted">
            {listQuery.isFetching && !listQuery.isLoading ? <Spinner label="正在更新…" /> : null}
            {meta ? (
              <span>
                共 <span className="font-semibold text-ink-soft tabular-nums">{meta.total}</span> 个版本
              </span>
            ) : null}
          </div>
        </div>
      </Card>

      {/* List */}
      {listQuery.isLoading ? (
        <div className="space-y-3.5">
          {Array.from({ length: 3 }).map((_, index) => (
            <AlgorithmCardSkeleton key={index} />
          ))}
        </div>
      ) : listQuery.isError ? (
        <ErrorState
          title="算法版本列表加载失败"
          message={getErrorMessage(listQuery.error, "暂时无法获取算法版本列表，请稍后重试。")}
          onRetry={() => void listQuery.refetch()}
          retrying={listQuery.isFetching}
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={BrainCircuit}
          title={hasFilters ? "未找到匹配的算法版本" : "暂无算法版本"}
          description={
            hasFilters
              ? "试试调整状态或搜索关键字；也可以清空筛选条件查看全部版本。"
              : canCreate
                ? "提交第一个算法版本，填写评测依据与适用范围，等待授权审核人批准后即可用于实机实验与虚拟评测。"
                : "算法版本由研发人员提交后进入待审核；当前账号暂无提交权限，可稍后查看。"
          }
          action={
            hasFilters ? (
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                清空筛选条件
              </Button>
            ) : canCreate ? (
              <Button variant="primary" size="md" onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden className="h-4 w-4" />
                提交算法版本
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="space-y-3.5">
            {list.map((algorithm) => (
              <AlgorithmCard
                key={algorithm.id}
                algorithm={algorithm}
                canApprove={canApprove}
                currentUserId={user.id}
                onReview={(mode) => handleReview(algorithm, mode)}
              />
            ))}
          </div>

          {meta ? (
            <div className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
              <Pagination
                page={meta.page}
                totalPages={meta.totalPages}
                total={meta.total}
                unit="个版本"
                onPageChange={setPage}
                disabled={listQuery.isFetching}
                className="border-t-0"
              />
            </div>
          ) : null}
        </>
      )}

      <p className="flex items-start gap-1.5 text-[11px] leading-5 text-muted-soft">
        <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand/50" />
        审批记录与操作留痕写入审计日志；提交人与批准人不能为同一账号。如需调整已批准版本的适用范围，请由授权审核人按流程复核。
      </p>

      {/* Dialogs */}
      {createOpen ? <CreateAlgorithmDialog open onOpenChange={setCreateOpen} /> : null}
      {reviewTarget ? (
        <ReviewAlgorithmDialog
          algorithm={reviewTarget.algorithm}
          mode={reviewTarget.mode}
          open
          onOpenChange={(open) => {
            if (!open) setReviewTarget(null);
          }}
        />
      ) : null}
    </div>
  );
}
