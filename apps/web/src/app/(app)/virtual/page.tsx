"use client";

import { Suspense, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Boxes,
  CheckCircle2,
  Clock,
  Info,
  ListChecks,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  VIRTUAL_BATCH_STATUSES,
  VIRTUAL_BATCH_STATUS_META,
  type VirtualBatchDetailDTO,
  type VirtualBatchDTO,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  formatDateTime,
  formatDurationMs,
  formatPercent,
  normalizePercent,
} from "@/lib/format";
import {
  TONE_HEX,
  virtualBatchStatusStyle,
  virtualRunStatusStyle,
} from "@/lib/status";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";

const BATCH_LIMIT = 100;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function rateBarClass(rate: number | null | undefined, status?: string): string {
  if (rate === null || rate === undefined) {
    return status === "RUNNING" ? "bg-brand/60" : "bg-[#c3cec8]";
  }
  if (rate >= 90) return "bg-gradient-to-r from-[#34a97b] to-[#0f766e]";
  if (rate >= 60) return "bg-gradient-to-r from-[#e0aa4a] to-[#d38a26]";
  return "bg-gradient-to-r from-[#e0655a] to-[#c9483c]";
}

function rateTextClass(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return "text-muted";
  if (rate >= 90) return "text-success";
  if (rate >= 60) return "text-amber-strong";
  return "text-danger";
}

/* -------------------------------------------------------------------------- */
/* KPI                                                                         */
/* -------------------------------------------------------------------------- */

const KPI_TONE: Record<string, string> = {
  brand: "bg-brand-soft text-brand",
  success: "bg-success-soft text-success",
  warning: "bg-amber-soft text-amber-strong",
  danger: "bg-danger-soft text-danger",
  neutral: "bg-[#f1f3f1] text-[#58665f]",
  violet: "bg-violet-soft text-violet",
};

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  hint: React.ReactNode;
  icon: LucideIcon;
  tone: keyof typeof KPI_TONE;
}) {
  return (
    <Card className="relative overflow-hidden p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[12px] font-medium tracking-wide text-muted">{label}</p>
        <span className={cn("flex h-9 w-9 items-center justify-center rounded-xl", KPI_TONE[tone])}>
          <Icon aria-hidden className="h-[17px] w-[17px]" />
        </span>
      </div>
      <p className="mt-3 text-[30px] font-semibold leading-none tracking-tight text-ink tabular-nums">
        {value}
      </p>
      <p className="mt-2.5 text-[11.5px] leading-5 text-muted">{hint}</p>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Batch list item                                                             */
/* -------------------------------------------------------------------------- */

function BatchListItem({
  batch,
  active,
  onSelect,
}: {
  batch: VirtualBatchDTO;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const style = virtualBatchStatusStyle(batch.status);
  return (
    <button
      type="button"
      onClick={() => onSelect(batch.id)}
      aria-pressed={active}
      className={cn(
        "w-full rounded-xl border p-3.5 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        active
          ? "border-brand/40 bg-brand-tint shadow-[0_12px_28px_-20px_rgba(15,118,110,0.7)]"
          : "border-line bg-surface hover:border-line-strong hover:bg-surface-soft",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10.5px] tracking-wide text-muted">{batch.batchNo}</span>
        <StatusBadge
          status={style}
          pulse={batch.status === "RUNNING"}
          showDescription={false}
          className="shrink-0 px-2 py-0 text-[10px]"
        />
      </div>
      <p className="mt-1.5 line-clamp-1 text-[13px] font-medium text-ink" title={batch.name}>
        {batch.name}
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[10.5px] text-muted">
        <span>{batch.algorithmVersion.name}</span>
        <span className="font-mono">{batch.algorithmVersion.version}</span>
        {batch.evaluationRuleName ? (
          <>
            <span aria-hidden className="text-line-strong">·</span>
            <span className="truncate">{batch.evaluationRuleName}</span>
          </>
        ) : null}
      </p>

      <div className="mt-2.5 flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#edf1ee]">
          <div
            className={cn("h-full rounded-full transition-[width] duration-500", rateBarClass(batch.successRate, batch.status))}
            style={{ width: `${normalizePercent(batch.successRate) ?? (batch.status === "RUNNING" ? 35 : 0)}%` }}
          />
        </div>
        <span className={cn("shrink-0 text-[11px] font-semibold tabular-nums", rateTextClass(batch.successRate))}>
          {formatPercent(batch.successRate)}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-muted">
        <span>
          成功 <span className="font-medium text-ink-soft tabular-nums">{batch.succeededRuns}</span>/
          {batch.totalRuns}
        </span>
        <span>
          失败 <span className={cn("font-medium tabular-nums", batch.failedRuns > 0 ? "text-danger" : "text-ink-soft")}>{batch.failedRuns}</span>
        </span>
        <span
          className="ml-auto tabular-nums text-muted-soft"
          title={formatDateTime(batch.createdAt, "full")}
        >
          {formatDateTime(batch.createdAt, "short")}
        </span>
      </div>
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Batch detail                                                                */
/* -------------------------------------------------------------------------- */

function DetailMeta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 text-[12px]">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right font-medium leading-5 text-ink-soft">{children}</dd>
    </div>
  );
}

function BatchMetaCards({ batch }: { batch: VirtualBatchDetailDTO }) {
  const failureReasons = [...(batch.failureReasons ?? [])].sort((a, b) => b.count - a.count);
  const totalFailureCount = failureReasons.reduce((sum, item) => sum + item.count, 0);
  const failureChartData = failureReasons.map((item) => ({
    label: truncate(item.reason, 12),
    count: item.count,
    fill: TONE_HEX.danger,
  }));

  const runRate = batch.successRate;

  return (
    <div className="space-y-5">
      {/* Summary */}
      <Card>
        <CardHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {batch.name}
              <span className="font-mono text-[11px] font-normal text-muted">{batch.batchNo}</span>
            </span>
          }
          subtitle={`${batch.algorithmVersion.name} ${batch.algorithmVersion.version}${batch.evaluationRuleName ? ` · 评测规则：${batch.evaluationRuleName}` : ""}`}
          icon={<Boxes aria-hidden className="h-4 w-4" />}
          action={
            <StatusBadge
              status={virtualBatchStatusStyle(batch.status)}
              pulse={batch.status === "RUNNING"}
            />
          }
        />
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
              <p className="text-[10.5px] font-medium tracking-wide text-muted">总运行数</p>
              <p className="mt-1.5 text-[22px] font-semibold leading-none text-ink tabular-nums">
                {batch.totalRuns}
              </p>
              <p className="mt-1.5 text-[10px] text-muted-soft">场景 × 样件运行</p>
            </div>
            <div className="rounded-xl border border-success/20 bg-success-soft/40 px-3.5 py-3">
              <p className="text-[10.5px] font-medium tracking-wide text-muted">成功</p>
              <p className="mt-1.5 text-[22px] font-semibold leading-none text-success tabular-nums">
                {batch.succeededRuns}
              </p>
              <p className="mt-1.5 text-[10px] text-muted-soft">评测通过</p>
            </div>
            <div
              className={cn(
                "rounded-xl border px-3.5 py-3",
                batch.failedRuns > 0
                  ? "border-danger/20 bg-danger-soft/40"
                  : "border-line/80 bg-surface-soft/60",
              )}
            >
              <p className="text-[10.5px] font-medium tracking-wide text-muted">失败</p>
              <p
                className={cn(
                  "mt-1.5 text-[22px] font-semibold leading-none tabular-nums",
                  batch.failedRuns > 0 ? "text-danger" : "text-ink",
                )}
              >
                {batch.failedRuns}
              </p>
              <p className="mt-1.5 text-[10px] text-muted-soft">可查看失败原因</p>
            </div>
            <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
              <p className="text-[10.5px] font-medium tracking-wide text-muted">成功率</p>
              <p
                className={cn(
                  "mt-1.5 text-[22px] font-semibold leading-none tabular-nums",
                  rateTextClass(batch.successRate),
                )}
              >
                {formatPercent(batch.successRate)}
              </p>
              <p className="mt-1.5 text-[10px] text-muted-soft">成功 / 总运行数</p>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="text-muted">批次成功率</span>
              <span className="font-medium text-ink-soft tabular-nums">
                {batch.succeededRuns} / {batch.totalRuns} · {formatPercent(runRate)}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#edf1ee]">
              <div
                className={cn("h-full rounded-full transition-[width] duration-500", rateBarClass(runRate, batch.status))}
                style={{ width: `${normalizePercent(runRate) ?? 0}%` }}
              />
            </div>
          </div>

          <dl className="grid gap-x-6 border-t border-line/70 pt-2 sm:grid-cols-2">
            <DetailMeta label="创建人">{batch.createdBy?.name ?? "—"}</DetailMeta>
            <DetailMeta label="创建时间">{formatDateTime(batch.createdAt, "full")}</DetailMeta>
            <DetailMeta label="开始时间">
              {batch.startedAt ? formatDateTime(batch.startedAt, "full") : "尚未开始"}
            </DetailMeta>
            <DetailMeta label="结束时间">
              {batch.endedAt ? formatDateTime(batch.endedAt, "full") : "未结束"}
            </DetailMeta>
          </dl>
        </CardContent>
      </Card>

      {/* Failure reasons */}
      <Card>
        <CardHeader
          title="失败原因分布"
          subtitle={
            failureReasons.length > 0
              ? `共 ${totalFailureCount} 次失败样本 · ${failureReasons.length} 类原因（按次数倒序）`
              : "该批次暂无失败样本"
          }
          icon={<TriangleAlert aria-hidden className="h-4 w-4" />}
          action={
            failureReasons.length > 0 ? (
              <span className="text-[11px] text-muted-soft">单位：次</span>
            ) : undefined
          }
        />
        <CardContent>
          {failureReasons.length === 0 ? (
            <EmptyState
              compact
              icon={CheckCircle2}
              title="无失败样本"
              description={
                batch.failedRuns === 0
                  ? "该批次全部运行成功，无需分析失败原因。"
                  : "后端未返回失败原因明细，可查看运行明细中的失败样本记录。"
              }
            />
          ) : (
            <div
              className="w-full"
              style={{ height: Math.max(180, failureReasons.length * 44 + 28) }}
              role="img"
              aria-label={`失败原因分布：${failureReasons.map((item) => `${item.reason} ${item.count} 次`).join("，")}`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={failureChartData}
                  layout="vertical"
                  margin={{ top: 4, right: 44, bottom: 4, left: 0 }}
                  barCategoryGap={12}
                >
                  <CartesianGrid horizontal={false} stroke="#eef1ee" />
                  <XAxis type="number" hide domain={[0, "dataMax + 1"]} />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={148}
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "#58665f", fontSize: 11.5, fontWeight: 500 }}
                  />
                  <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={15} isAnimationActive>
                    {failureChartData.map((entry, index) => (
                      <Cell key={`${entry.label}-${index}`} fill={entry.fill} />
                    ))}
                    <LabelList
                      dataKey="count"
                      position="right"
                      offset={8}
                      fill="#58665f"
                      fontSize={11}
                      fontWeight={600}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

    </div>
  );
}

/** 运行明细：整行铺满，保证失败原因列完整可见。 */
function BatchRunsCard({ batch }: { batch: VirtualBatchDetailDTO }) {
  const runs = batch.runs ?? [];
  const failedRuns = runs.filter((run) => run.status === "FAILED").length;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="运行明细"
        subtitle={`共 ${runs.length} 条运行记录${failedRuns > 0 ? ` · 其中 ${failedRuns} 条失败` : ""}`}
        icon={<ListChecks aria-hidden className="h-4 w-4" />}
        action={
          failedRuns > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-[10.5px] text-muted-soft">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-danger/70" />
              失败样本已标红
            </span>
          ) : undefined
        }
      />
      {runs.length === 0 ? (
        <CardContent>
          <EmptyState
            compact
            icon={ListChecks}
            title="暂无运行明细"
            description="批次开始执行后，会在此列出每个场景与样件的运行结果、耗时与失败原因。"
          />
        </CardContent>
      ) : (
        <Table className="min-w-[920px]">
          <THead>
            <TR>
              <TH>运行编号</TH>
              <TH>状态</TH>
              <TH>场景</TH>
              <TH>样件</TH>
              <TH>耗时</TH>
              <TH>尝试</TH>
              <TH>失败原因</TH>
            </TR>
          </THead>
          <TBody>
            {runs.map((run) => (
              <TR key={run.id} className={cn(run.status === "FAILED" && "bg-danger-soft/20")}>
                <TD className="whitespace-nowrap font-mono text-[11.5px] text-ink-soft">{run.runNo}</TD>
                <TD>
                  <StatusBadge status={virtualRunStatusStyle(run.status)} />
                </TD>
                <TD className="whitespace-nowrap text-[12px] text-ink-soft">
                  {run.scenarioName ?? "—"}
                </TD>
                <TD className="whitespace-nowrap text-[12px] text-ink-soft">
                  {run.sampleName ?? "—"}
                </TD>
                <TD className="whitespace-nowrap text-[12px] tabular-nums text-ink-soft">
                  {formatDurationMs(run.durationMs)}
                </TD>
                <TD className="whitespace-nowrap text-[12px] text-muted">
                  第 <span className="tabular-nums text-ink-soft">{run.attempt}</span> 次
                </TD>
                <TD className="max-w-[260px]">
                  {run.failureReason ? (
                    <span className="line-clamp-2 text-[12px] leading-5 text-danger-strong">
                      {run.failureReason}
                    </span>
                  ) : (
                    <span className="text-[12px] text-muted-soft">—</span>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Skeletons                                                                   */
/* -------------------------------------------------------------------------- */

function VirtualBodySkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="rounded-card border border-line bg-surface p-5 shadow-card">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-9 w-9 rounded-xl" />
            </div>
            <Skeleton className="mt-4 h-8 w-16" />
            <Skeleton className="mt-3 h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="rounded-card border border-line bg-surface p-4 shadow-card lg:col-span-4">
          <Skeleton className="h-4 w-24" />
          <div className="mt-4 space-y-2.5">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-28 rounded-xl" />
            ))}
          </div>
        </div>
        <div className="space-y-5 lg:col-span-8">
          <div className="rounded-card border border-line bg-surface p-5 shadow-card">
            <Skeleton className="h-5 w-56" />
            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-20 rounded-xl" />
              ))}
            </div>
            <Skeleton className="mt-4 h-2 w-full rounded-full" />
          </div>
          <div className="rounded-card border border-line bg-surface p-5 shadow-card">
            <Skeleton className="h-4 w-32" />
            <div className="mt-5 space-y-3.5">
              {Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-6" style={{ width: `${86 - index * 14}%` }} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function VirtualFallback() {
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Virtual Evaluation"
        title="虚拟评测"
        icon={<Boxes aria-hidden className="h-5 w-5" />}
        description="查看批量评测批次、成功率与失败原因分布；虚拟执行引擎与实机隔离。"
      />
      <VirtualBodySkeleton />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* View                                                                        */
/* -------------------------------------------------------------------------- */

function VirtualView() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { hasPermission } = useSession();
  const canRead = hasPermission("virtual:read");

  const [selectedId, setSelectedId] = useState<string>(() => searchParams.get("batch") ?? "");

  const batchesQuery = useQuery({
    queryKey: ["virtual-batches", "list"],
    queryFn: () => api.virtualBatches.list({ page: 1, pageSize: BATCH_LIMIT }),
    enabled: canRead,
  });

  const batches = batchesQuery.data?.data ?? [];
  const meta = batchesQuery.data?.meta;
  const activeBatch = batches.find((batch) => batch.id === selectedId) ?? batches[0] ?? null;
  const activeId = activeBatch?.id ?? "";

  const detailQuery = useQuery({
    queryKey: ["virtual-batch", activeId],
    queryFn: () => api.virtualBatches.get(activeId),
    enabled: canRead && Boolean(activeId),
  });

  function handleSelect(id: string) {
    setSelectedId(id);
    const params = new URLSearchParams(window.location.search);
    params.set("batch", id);
    window.history.replaceState(null, "", `${pathname}?${params.toString()}`);
  }

  if (!canRead) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Virtual Evaluation"
          title="虚拟评测"
          description="查看批量评测批次、成功率与失败原因分布。"
        />
        <PermissionDenied
          title="当前账号无权查看虚拟评测"
          description="查看虚拟评测批次与运行明细需要 virtual:read 权限，请联系平台管理员开通。"
          required={["virtual:read"]}
        />
      </div>
    );
  }

  // KPI 计算
  const batchesWithRate = batches.filter((batch) => batch.successRate !== null);
  const avgSuccessRate =
    batchesWithRate.length > 0
      ? batchesWithRate.reduce((sum, batch) => sum + (batch.successRate ?? 0), 0) / batchesWithRate.length
      : null;
  const runningCount = batches.filter((batch) => batch.status === "RUNNING").length;
  const queuedCount = batches.filter((batch) => batch.status === "QUEUED").length;
  const completedCount = batches.filter((batch) => batch.status === "COMPLETED").length;
  const partialFailedCount = batches.filter((batch) => batch.status === "PARTIAL_FAILED").length;
  const failedBatchCount = batches.filter((batch) => batch.status === "FAILED").length;
  const failedSamples = batches.reduce((sum, batch) => sum + batch.failedRuns, 0);
  const failedBatchWithSamples = batches.filter((batch) => batch.failedRuns > 0).length;
  const batchTotal = meta?.total ?? batches.length;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Virtual Evaluation · 批量评测"
        title="虚拟评测"
        icon={<Boxes aria-hidden className="h-5 w-5" />}
        description="查看批量评测批次、成功率与失败原因分布；点击左侧批次切换运行明细，失败样本可按原因归因分析。"
        actions={
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              void batchesQuery.refetch();
              if (activeId) void detailQuery.refetch();
            }}
            loading={
              (batchesQuery.isFetching && !batchesQuery.isLoading) ||
              (detailQuery.isFetching && !detailQuery.isLoading)
            }
            aria-label="刷新虚拟评测数据"
          >
            {!(
              (batchesQuery.isFetching && !batchesQuery.isLoading) ||
              (detailQuery.isFetching && !detailQuery.isLoading)
            ) ? (
              <RefreshCw aria-hidden className="h-4 w-4" />
            ) : null}
            刷新
          </Button>
        }
      />

      {/* Isolation notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-brand/15 bg-brand-tint px-4 py-3 text-[12px] leading-relaxed text-brand-strong">
        <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <p className="font-medium">
            虚拟执行引擎与实机隔离（P2 接入）
            <span className="ml-1.5 rounded bg-white/70 px-1.5 py-px font-mono text-[9.5px] font-semibold text-brand-strong ring-1 ring-inset ring-brand/15">
              P2
            </span>
          </p>
          <p className="mt-0.5 text-[12px] text-brand-strong/80">
            虚拟评测结果仅用于算法筛选与回归分析，不直接驱动实机执行；批量提交、执行引擎对接与自动采集为 P2
            能力，当前批次与运行结果由平台记录。
          </p>
        </div>
      </div>

      {batchesQuery.isLoading ? (
        <VirtualBodySkeleton />
      ) : batchesQuery.isError ? (
        <ErrorState
          title="虚拟评测批次加载失败"
          message={getErrorMessage(batchesQuery.error, "暂时无法获取虚拟评测批次，请稍后重试。")}
          onRetry={() => void batchesQuery.refetch()}
          retrying={batchesQuery.isFetching}
        />
      ) : (
        <>
          {/* KPI */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="评测批次"
              value={batchTotal}
              icon={Boxes}
              tone="brand"
              hint={`已完成 ${completedCount} · 部分失败 ${partialFailedCount} · 失败 ${failedBatchCount}`}
            />
            <KpiCard
              label="运行中批次"
              value={runningCount}
              icon={Activity}
              tone={runningCount > 0 ? "violet" : "neutral"}
              hint={`排队中 ${queuedCount} · 状态每 30 秒刷新`}
            />
            <KpiCard
              label="平均成功率"
              value={formatPercent(avgSuccessRate)}
              icon={CheckCircle2}
              tone={
                avgSuccessRate === null
                  ? "neutral"
                  : avgSuccessRate >= 90
                    ? "success"
                    : avgSuccessRate >= 60
                      ? "warning"
                      : "danger"
              }
              hint={
                batchesWithRate.length > 0
                  ? `基于 ${batchesWithRate.length} 个有成功率批次`
                  : "暂无包含成功率的批次"
              }
            />
            <KpiCard
              label="失败样本数"
              value={failedSamples}
              icon={TriangleAlert}
              tone={failedSamples > 0 ? "danger" : "neutral"}
              hint={
                failedSamples > 0
                  ? `涉及 ${failedBatchWithSamples} 个批次，可查看失败原因`
                  : "当前无失败样本"
              }
            />
          </div>

          {batches.length === 0 ? (
            <EmptyState
              icon={Boxes}
              title="暂无虚拟评测批次"
              description="虚拟评测批次生成后会在此展示成功率、失败原因与运行明细；当前脚手架不提供批量提交入口（虚拟执行引擎对接为 P2）。"
            />
          ) : (
            <div className="grid gap-5 lg:grid-cols-12">
              {/* Batch list */}
              <Card className="lg:col-span-4">
                <CardHeader
                  title="评测批次"
                  subtitle={`共 ${batchTotal} 个${batchTotal > batches.length ? `（展示前 ${batches.length} 个）` : ""} · 点击切换`}
                  icon={<Boxes aria-hidden className="h-4 w-4" />}
                />
                <CardContent className="p-3">
                  <div className="dark-scroll max-h-[calc(100vh-15rem)] space-y-2 overflow-y-auto pr-1 lg:max-h-[760px]">
                    {batches.map((batch) => (
                      <BatchListItem
                        key={batch.id}
                        batch={batch}
                        active={batch.id === activeId}
                        onSelect={handleSelect}
                      />
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line/70 px-1 pt-2.5 text-[10px] text-muted-soft">
                    <span className="inline-flex items-center gap-1">
                      <Clock aria-hidden className="h-3 w-3" />
                      批次状态：{VIRTUAL_BATCH_STATUSES.map((s) => VIRTUAL_BATCH_STATUS_META[s].label).join(" / ")}
                    </span>
                  </div>
                </CardContent>
              </Card>

              {/* Detail */}
              <div className="space-y-5 lg:col-span-8">
                {detailQuery.isLoading ? (
                  <div className="space-y-5">
                    <div className="rounded-card border border-line bg-surface p-5 shadow-card">
                      <Skeleton className="h-5 w-64" />
                      <Skeleton className="mt-2 h-3.5 w-80" />
                      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        {Array.from({ length: 4 }).map((_, index) => (
                          <Skeleton key={index} className="h-20 rounded-xl" />
                        ))}
                      </div>
                      <Skeleton className="mt-5 h-2 w-full rounded-full" />
                    </div>
                    <div className="rounded-card border border-line bg-surface p-5 shadow-card">
                      <Skeleton className="h-4 w-32" />
                      <div className="mt-5 space-y-3.5">
                        {Array.from({ length: 4 }).map((_, index) => (
                          <Skeleton key={index} className="h-6" style={{ width: `${84 - index * 14}%` }} />
                        ))}
                      </div>
                    </div>
                  </div>
                ) : detailQuery.isError ? (
                  <ErrorState
                    title="批次详情加载失败"
                    message={getErrorMessage(detailQuery.error, "暂时无法获取批次运行明细，请稍后重试。")}
                    onRetry={() => void detailQuery.refetch()}
                    retrying={detailQuery.isFetching}
                  />
                ) : detailQuery.data ? (
                  <BatchMetaCards batch={detailQuery.data} />
                ) : (
                  <EmptyState
                    icon={Info}
                    title="请选择评测批次"
                    description="从左侧列表选择一个批次，查看成功率、失败原因分布与运行明细。"
                  />
                )}
              </div>
            </div>
          )}

          {batches.length > 0 && detailQuery.data ? <BatchRunsCard batch={detailQuery.data} /> : null}

          <p className="flex items-start gap-1.5 text-[11px] leading-5 text-muted-soft">
            <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand/50" />
            虚拟评测用于在进入实机前验证算法在场景与样件上的表现；成功率、失败原因均来自平台登记的运行记录，失败样本可在运行明细中逐条核对。
          </p>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function VirtualPage() {
  return (
    <Suspense fallback={<VirtualFallback />}>
      <VirtualView />
    </Suspense>
  );
}
