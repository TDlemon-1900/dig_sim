"use client";

import { useQuery } from "@tanstack/react-query";
import { Activity, Clock, Database, RefreshCw, ServerCog, ShieldAlert, Workflow } from "lucide-react";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";

const QUEUE_LABEL: Record<string, string> = { WAITING: "等待中", SCHEDULED: "已排期", CANCELLED: "已取消" };
const APP_LABEL: Record<string, string> = {
  PENDING: "待排期",
  SCHEDULED: "已排期待开工",
  RUNNING: "执行中",
  INTERRUPTED: "中断待核对",
  CANCELLING: "取消处理中",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
  FAILED: "异常结束",
};

function Metric({ label, value, tone = "ink", hint }: { label: string; value: string | number; tone?: "ink" | "danger" | "warning" | "brand"; hint?: string }) {
  return (
    <div className="rounded-xl border border-line/80 bg-surface-soft/55 px-3.5 py-3">
      <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">{label}</p>
      <p
        className={cn(
          "mt-1 text-[24px] font-semibold leading-none tabular-nums",
          tone === "danger" ? "text-danger" : tone === "warning" ? "text-amber-strong" : tone === "brand" ? "text-brand" : "text-ink",
        )}
      >
        {value}
      </p>
      {hint ? <p className="mt-1 text-[10.5px] text-muted">{hint}</p> : null}
    </div>
  );
}

function CountChips({ data, labels }: { data: Record<string, number>; labels?: Record<string, string> }) {
  const entries = Object.entries(data).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return <p className="text-[11px] text-muted">暂无记录</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.map(([key, value]) => (
        <span key={key} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1 text-[10.5px] text-ink-soft">
          <span className="font-mono text-[9.5px] text-muted">{labels?.[key] ?? key}</span>
          <span className="font-semibold tabular-nums text-ink">{value}</span>
        </span>
      ))}
    </div>
  );
}

export function WorkerStatusTab() {
  const query = useQuery({
    queryKey: ["operations", "worker-status"],
    queryFn: () => api.ops.workerStatus(),
    refetchInterval: 15_000,
    staleTime: 5_000,
  });
  const data = query.data;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Worker 与后台积压状态"
        subtitle="只读巡检 · Outbox 事件、审计哈希链、队列/申请状态、会话与幂等"
        icon={<ServerCog aria-hidden className="h-4 w-4" />}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching && !query.isLoading}
          >
            <RefreshCw aria-hidden className="h-3.5 w-3.5" /> 刷新
          </Button>
        }
      />

      {query.isLoading ? (
        <div className="grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => <Skeleton key={index} className="h-24 rounded-xl" />)}
        </div>
      ) : query.isError && !data ? (
        <div className="p-5">
          <ErrorState
            title="Worker 状态加载失败"
            message={getErrorMessage(query.error, "暂时无法获取 Worker 与后台积压状态。")}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : data ? (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-line/70 px-5 py-2.5 text-[11px] text-muted">
            <Activity aria-hidden className="h-3.5 w-3.5 text-brand" />
            最近采集 {formatDateTime(data.generatedAt, "fullSeconds")}
            {data.outbox.deadLetter > 0 ? (
              <Badge tone="danger" dot>Outbox 死信 {data.outbox.deadLetter}</Badge>
            ) : (
              <Badge tone="success" dot>Outbox 无死信</Badge>
            )}
            {data.auditChain.unhashedRows > 0 ? (
              <Badge tone="warning" dot>审计链待回填 {data.auditChain.unhashedRows}</Badge>
            ) : (
              <Badge tone="success" dot>审计链已对齐</Badge>
            )}
            <span className="ml-auto text-[10.5px] text-muted-soft">每 15 秒自动刷新</span>
          </div>

          <div className="space-y-5 p-5">
            <section>
              <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <Workflow aria-hidden className="h-3.5 w-3.5 text-brand" /> Outbox 事件投递
              </h3>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Metric label="待投递 Pending" value={data.outbox.pending} tone={data.outbox.pending > 0 ? "warning" : "ink"} />
                <Metric label="处理中 Processing" value={data.outbox.processing} tone={data.outbox.processing > 0 ? "warning" : "ink"} />
                <Metric label="已发布 Published" value={data.outbox.published} />
                <Metric label="死信 Dead Letter" value={data.outbox.deadLetter} tone={data.outbox.deadLetter > 0 ? "danger" : "ink"} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10.5px] text-muted">
                <span>最早待投递：{data.outbox.oldestPendingAt ? formatDateTime(data.outbox.oldestPendingAt, "short") : "无"}</span>
                <span>最旧待投递时长：{data.outbox.oldestPendingAgeSeconds !== null ? `${data.outbox.oldestPendingAgeSeconds}s` : "—"}</span>
                <span>最近发布：{data.outbox.lastPublishedAt ? formatDateTime(data.outbox.lastPublishedAt, "short") : "—"}</span>
              </div>
            </section>

            <div className="grid gap-5 lg:grid-cols-2">
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                  <ShieldAlert aria-hidden className="h-3.5 w-3.5 text-brand" /> 审计哈希链
                </h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Metric label="最后序号" value={data.auditChain.lastSeq} />
                  <Metric label="未哈希行" value={data.auditChain.unhashedRows} tone={data.auditChain.unhashedRows > 0 ? "warning" : "ink"} />
                  <Metric label="链头更新时间" value={data.auditChain.headUpdatedAt ? formatDateTime(data.auditChain.headUpdatedAt, "short") : "—"} />
                </div>
                {data.auditChain.unhashedRows > 0 ? (
                  <p className="mt-2 rounded-lg border border-amber/20 bg-amber-soft/40 px-2.5 py-1.5 text-[10.5px] leading-4 text-amber-strong">
                    有 {data.auditChain.unhashedRows} 条审计记录尚未回填哈希链；需运行审计链 Worker/回填命令处理后再校验。
                  </p>
                ) : null}
              </section>

              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                  <Clock aria-hidden className="h-3.5 w-3.5 text-brand" /> 会话与幂等
                </h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Metric label="活跃会话" value={data.sessions.active} hint="包含测试/历史会话" />
                  <Metric label="幂等记录类型" value={Object.keys(data.idempotency).length} hint="按状态聚合" />
                </div>
                <div className="mt-2"><CountChips data={data.idempotency} /></div>
              </section>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                  <Database aria-hidden className="h-3.5 w-3.5 text-brand" /> 调度队列
                </h3>
                <CountChips data={data.queue} labels={QUEUE_LABEL} />
              </section>
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                  <Database aria-hidden className="h-3.5 w-3.5 text-brand" /> 实验申请状态
                </h3>
                <CountChips data={data.applications} labels={APP_LABEL} />
              </section>
            </div>
          </div>
          <div className="border-t border-line/70 px-5 py-3 text-[10.5px] leading-4 text-muted-soft">
            本面板只读展示服务端 /ops/worker-status 快照，不代表 Worker 正在运行；若 Pending/未哈希持续增长，需检查 Worker 进程与 Redis/Outbox 配置。
          </div>
        </>
      ) : null}
    </Card>
  );
}
