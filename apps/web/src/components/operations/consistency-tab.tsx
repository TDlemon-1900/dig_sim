"use client";

import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  Info,
  ListChecks,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import {
  type ConsistencySeverity,
  type DataConsistencyDTO,
  type DataConsistencyFindingDTO,
  type DataConsistencyRuleDTO,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";

const SEVERITY_META: Record<ConsistencySeverity, { label: string; tone: "danger" | "warning" | "info" }> = {
  ERROR: { label: "错误", tone: "danger" },
  WARN: { label: "警告", tone: "warning" },
  INFO: { label: "提示", tone: "info" },
};

function RuleStatusBadge({ rule }: { rule: DataConsistencyRuleDTO }) {
  if (rule.status === "OK") return <Badge tone="success" dot>一致</Badge>;
  if (rule.status === "ADVISORY") return <Badge tone="info" dot>仅提示</Badge>;
  return <Badge tone={rule.findings > 0 ? "danger" : "warning"} dot>存在漂移</Badge>;
}

function SummaryTile({
  label,
  value,
  hint,
  tone = "ink",
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: "ink" | "danger" | "warning" | "success" | "brand";
}) {
  return (
    <div className="rounded-xl border border-line/80 bg-surface-soft/55 px-3.5 py-3">
      <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">{label}</p>
      <p
        className={cn(
          "mt-1 text-[24px] font-semibold leading-none tabular-nums",
          tone === "danger"
            ? "text-danger"
            : tone === "warning"
              ? "text-amber-strong"
              : tone === "success"
                ? "text-success"
                : tone === "brand"
                  ? "text-brand"
                  : "text-ink",
        )}
      >
        {value}
      </p>
      {hint ? <p className="mt-1 text-[10.5px] text-muted">{hint}</p> : null}
    </div>
  );
}

function FindingCard({ finding }: { finding: DataConsistencyFindingDTO }) {
  const meta = SEVERITY_META[finding.severity];
  return (
    <article className="rounded-xl border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={meta.tone} dot>{meta.label}</Badge>
            <p className="text-[12.5px] font-semibold text-ink">{finding.title}</p>
          </div>
          <p className="mt-1.5 text-[11px] leading-4 text-muted">{finding.detail}</p>
        </div>
        {finding.entityCode ? (
          <span className="shrink-0 rounded-md border border-line bg-surface-soft px-1.5 py-0.5 font-mono text-[10px] text-ink-soft">
            {finding.entityCode}
          </span>
        ) : null}
      </div>
      <div className="mt-2 flex items-start gap-1.5 rounded-lg bg-surface-soft/70 px-2.5 py-1.5 text-[10.5px] leading-4 text-muted">
        <Info aria-hidden className="mt-0.5 h-3 w-3 shrink-0 text-muted-soft" />
        <span><span className="font-medium text-ink-soft">建议：</span>{finding.recommendation}</span>
      </div>
    </article>
  );
}

function RuleRow({ rule }: { rule: DataConsistencyRuleDTO }) {
  return (
    <div className="rounded-xl border border-line/80 bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[12.5px] font-semibold text-ink">{rule.title}</p>
          <p className="mt-1 text-[11px] leading-4 text-muted">{rule.description}</p>
        </div>
        <RuleStatusBadge rule={rule} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-muted">
        <span>检查 {rule.checked} 项</span>
        <span>发现 {rule.findings} 项</span>
        <span className="text-muted-soft">权威：{rule.authority}</span>
      </div>
    </div>
  );
}

export function ConsistencyTab() {
  const query = useQuery<DataConsistencyDTO>({
    queryKey: ["operations", "data-consistency"],
    queryFn: () => api.ops.dataConsistency(),
    refetchInterval: 30_000,
    staleTime: 5_000,
  });
  const data = query.data;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="数据一致性对账（B-06）"
        subtitle="只读巡检 · 申请/队列、等待原因、资源占用指针、共享区派生字段、预约生命周期"
        icon={<ListChecks aria-hidden className="h-4 w-4" />}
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
        <div className="space-y-4 p-5">
          <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-20 rounded-xl" />)}
          </div>
          <Skeleton className="h-52 rounded-xl" />
        </div>
      ) : query.isError && !data ? (
        <div className="p-5">
          <ErrorState
            title="一致性对账加载失败"
            message={getErrorMessage(query.error, "暂时无法执行只读对账。")}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : data ? (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-line/70 px-5 py-2.5 text-[11px] text-muted">
            <ShieldCheck aria-hidden className="h-3.5 w-3.5 text-brand" />
            生成于 {formatDateTime(data.generatedAt, "fullSeconds")}
            {data.summary.errors > 0 ? (
              <Badge tone="danger" dot>错误 {data.summary.errors}</Badge>
            ) : data.summary.warnings > 0 ? (
              <Badge tone="warning" dot>警告 {data.summary.warnings}</Badge>
            ) : data.summary.infos > 0 ? (
              <Badge tone="info" dot>仅清理提示 {data.summary.infos}</Badge>
            ) : (
              <Badge tone="success" dot>全部一致</Badge>
            )}
            <span className="ml-auto text-[10.5px] text-muted-soft">每 30 秒自动刷新 · 只读，不自动修复数据</span>
          </div>

          <div className="space-y-5 p-5">
            <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
              <SummaryTile label="对账规则" value={data.summary.rules} hint={`${data.summary.cleanRules} 条一致`} tone="brand" />
              <SummaryTile label="检查对象" value={data.summary.checked} hint="跨规则累计项次" />
              <SummaryTile label="错误 ERROR" value={data.summary.errors} tone={data.summary.errors > 0 ? "danger" : "success"} hint="需人工核对" />
              <SummaryTile label="警告 WARN" value={data.summary.warnings} tone={data.summary.warnings > 0 ? "warning" : "success"} hint="镜像/生命周期不一致" />
              <SummaryTile label="提示 INFO" value={data.summary.infos} tone={data.summary.infos > 0 ? "warning" : "success"} hint="历史清理项" />
              <SummaryTile label="一致规则" value={`${data.summary.cleanRules}/${data.summary.rules}`} tone={data.summary.cleanRules === data.summary.rules ? "success" : "ink"} hint="无任何发现" />
            </div>

            {data.summary.errors > 0 || data.summary.warnings > 0 ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-danger/20 bg-danger-soft/40 px-4 py-3 text-[12px] leading-5 text-danger-strong">
                <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  存在 {data.summary.errors} 个错误与 {data.summary.warnings} 个警告，建议先按明细核对权威来源（申请/预约），再决定是否执行 B-06 迁移；不要直接用派生缓存覆盖预约事实。
                </span>
              </div>
            ) : data.summary.infos > 0 ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber/20 bg-amber-soft/40 px-4 py-3 text-[12px] leading-5 text-amber-strong">
                <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  未发现错误/警告；存在 {data.summary.infos} 个历史清理提示（多为已开工/终态申请的旧活动队列项）。当前 /scheduling/queue 已按申请状态过滤，不影响业务读模型；可按迁移计划逐步收敛。
                </span>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-success/20 bg-success-soft/40 px-4 py-3 text-[12px] leading-5 text-success">
                <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                <span>全部 {data.summary.rules} 条规则一致：申请/队列/等待原因、资源指针、共享区派生字段与预约生命周期均与权威来源对齐。</span>
              </div>
            )}

            <section>
              <h3 className="mb-2 text-[12.5px] font-semibold text-ink">规则与权威来源</h3>
              <div className="grid gap-2.5 lg:grid-cols-2">
                {data.rules.map((rule) => <RuleRow key={rule.key} rule={rule} />)}
              </div>
            </section>

            <section>
              <h3 className="mb-2 flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                漂移明细
                <span className="rounded-full bg-surface-soft px-2 py-0.5 text-[10px] font-normal text-muted">{data.summary.errors + data.summary.warnings + data.summary.infos} 项</span>
              </h3>
              {data.findings.length === 0 ? (
                <EmptyState compact icon={ShieldCheck} title="未发现漂移" description="当前所有规则均与权威来源一致；继续按周期巡检即可。" />
              ) : (
                <div className="space-y-2.5">
                  {data.findings.map((finding) => <FindingCard key={finding.id} finding={finding} />)}
                </div>
              )}
            </section>
          </div>
          <div className="border-t border-line/70 px-5 py-3 text-[10.5px] leading-4 text-muted-soft">
            权威矩阵与分阶段迁移方案见 docs/10-单一事实来源与数据一致性.md。本页只读巡检，不执行自动修复，不改写任何业务记录；确认漂移需以申请状态、Run 与 ResourceReservation 等权威来源人工核对。
          </div>
        </>
      ) : null}
    </Card>
  );
}
