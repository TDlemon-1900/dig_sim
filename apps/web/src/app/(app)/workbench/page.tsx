"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CalendarClock,
  ClipboardList,
  Clock,
  ListTodo,
  MapPin,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import {
  EXPERIMENT_ACTIONS,
  EXPERIMENT_PRIORITY_META,
  type WorkbenchDTO,
  type WorkbenchItemDTO,
  type WorkbenchSectionDTO,
  type WorkbenchSectionKey,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Skeleton } from "@/components/ui/skeleton";

const SECTION_STYLE: Record<WorkbenchSectionKey, { accent: string; badge: string; dot: string }> = {
  PENDING: { accent: "border-amber/25 bg-amber-soft/30", badge: "border-amber/30 bg-amber-soft/60 text-amber-strong", dot: "bg-amber" },
  SCHEDULED: { accent: "border-sky-300/25 bg-sky-50/40", badge: "border-sky-300/30 bg-sky-50 text-sky-700", dot: "bg-sky-500" },
  RUNNING: { accent: "border-brand/25 bg-brand-tint/60", badge: "border-brand/25 bg-brand-tint text-brand-strong", dot: "bg-brand" },
  INTERRUPTED: { accent: "border-danger/25 bg-danger-soft/40", badge: "border-danger/25 bg-danger-soft/60 text-danger-strong", dot: "bg-danger" },
  CANCELLING: { accent: "border-muted/25 bg-surface-soft", badge: "border-line-strong bg-surface-soft text-ink-soft", dot: "bg-muted" },
};

function SummaryCard({
  section,
  href,
}: {
  section: WorkbenchSectionDTO;
  href: string;
}) {
  const style = SECTION_STYLE[section.key];
  return (
    <Link
      href={href}
      className={cn(
        "group rounded-2xl border px-4 py-3.5 transition hover:-translate-y-0.5 hover:shadow-card",
        style.accent,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-soft">
          <span aria-hidden className={cn("h-2 w-2 rounded-full", style.dot)} />
          {section.title}
        </span>
        <ArrowUpRight aria-hidden className="h-3.5 w-3.5 text-muted transition group-hover:text-ink" />
      </div>
      <p className="mt-2 text-[30px] font-semibold leading-none tabular-nums text-ink">{section.count}</p>
      <p className="mt-2 line-clamp-2 text-[10.5px] leading-4 text-muted">{section.owner}</p>
    </Link>
  );
}

function PriorityBadge({ priority }: { priority: WorkbenchItemDTO["priority"] }) {
  return (
    <span
      className={cn(
        "rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold",
        priority === "P1"
          ? "border-danger/25 bg-danger-soft/60 text-danger-strong"
          : priority === "P2"
            ? "border-amber/25 bg-amber-soft/60 text-amber-strong"
            : "border-line bg-surface-soft text-muted",
      )}
      title={EXPERIMENT_PRIORITY_META[priority].label}
    >
      {priority}
    </span>
  );
}

function WorkbenchItemCard({ item }: { item: WorkbenchItemDTO }) {
  const style = SECTION_STYLE[item.status as WorkbenchSectionKey] ?? SECTION_STYLE.PENDING;
  const actionLabels = item.allowedActions.map((action) => EXPERIMENT_ACTIONS[action]?.label ?? action);
  return (
    <article className="rounded-2xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgba(16,32,27,0.04)] transition hover:border-line-strong hover:shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <PriorityBadge priority={item.priority} />
            <span className="font-mono text-[11px] text-muted">{item.code}</span>
            <span className={cn("rounded-full border px-2 py-0.5 text-[10px]", style.badge)}>{item.status}</span>
          </div>
          <h3 className="mt-2 line-clamp-2 text-[14px] font-semibold leading-5 text-ink">{item.name}</h3>
        </div>
        <Link
          href={`/experiments/${item.id}`}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-ink px-3 text-[11px] font-medium text-white transition hover:bg-ink/90"
        >
          处理
          <ArrowUpRight aria-hidden className="h-3 w-3" />
        </Link>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1"><MapPin aria-hidden className="h-3 w-3" /> {item.labArea.name} · {item.labArea.code}</span>
        <span className="inline-flex items-center gap-1"><UserRound aria-hidden className="h-3 w-3" /> {item.applicantName}</span>
        <span className="inline-flex items-center gap-1"><CalendarClock aria-hidden className="h-3 w-3" /> {item.plannedStartAt ? formatDateTime(item.plannedStartAt, "short") : "未设计划时间"}</span>
      </div>

      {item.waitReasonDetail || item.waitReasonCode ? (
        <div className="mt-3 rounded-xl border border-amber/20 bg-amber-soft/45 px-3 py-2 text-[11px] leading-4 text-amber-strong">
          <span className="font-medium">等待原因：</span>
          {item.waitReasonDetail ?? item.waitReasonCode}
        </div>
      ) : null}

      {item.stepsTotal > 0 ? (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2 text-[10.5px] text-muted">
            <span className="truncate">
              当前步骤：{item.currentStepName ?? "—"}
            </span>
            <span className="shrink-0 font-mono text-[10px] text-ink-soft">
              {item.stepsDone}/{item.stepsTotal}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-soft">
            <div
              className="h-full rounded-full bg-brand transition-[width]"
              style={{ width: `${item.stepsTotal > 0 ? Math.min(100, Math.round((item.stepsDone / item.stepsTotal) * 100)) : 0}%` }}
            />
          </div>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line/70 pt-3 text-[10.5px]">
        <span className="text-muted">下一步：</span>
        <span className="font-medium text-ink-soft">{item.nextStep}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-soft">
        <span>责任人：{item.owner}</span>
        <span aria-hidden>·</span>
        <span>权限允许：</span>
        {actionLabels.length > 0 ? (
          actionLabels.map((label) => (
            <span key={label} className="rounded-md border border-line bg-surface-soft px-1.5 py-0.5 text-[10px] text-ink-soft">
              {label}
            </span>
          ))
        ) : (
          <span>只读查看</span>
        )}
      </div>
    </article>
  );
}

function SectionBlock({ section }: { section: WorkbenchSectionDTO }) {
  const style = SECTION_STYLE[section.key];
  return (
    <section id={`section-${section.key}`} className="scroll-mt-24">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span aria-hidden className={cn("h-2.5 w-2.5 rounded-full", style.dot)} />
            <h2 className="text-[16px] font-semibold text-ink">{section.title}</h2>
            <span className={cn("rounded-full border px-2 py-0.5 text-[10px]", style.badge)}>{section.count}</span>
          </div>
          <p className="mt-1 text-[11.5px] text-muted">
            责任人：{section.owner} · 下一步：{section.nextStep}
          </p>
        </div>
        {section.count > section.items.length ? (
          <span className="text-[10.5px] text-muted-soft">仅显示前 {section.items.length} 条，共 {section.count} 条</span>
        ) : null}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {section.items.map((item) => (
          <WorkbenchItemCard key={item.id} item={item} />
        ))}
      </div>
    </section>
  );
}

export default function WorkbenchPage() {
  const { hasPermission } = useSession();
  const canRead = hasPermission("experiment:read");
  const [labAreaId, setLabAreaId] = useState("");

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 5 * 60_000,
    enabled: canRead,
  });
  const workbenchQuery = useQuery<WorkbenchDTO>({
    queryKey: ["workbench", labAreaId],
    queryFn: () => api.workbench.get({ labAreaId: labAreaId || undefined, limit: 20 }),
    enabled: canRead,
    staleTime: 5_000,
  });
  const labAreas = lookupsQuery.data?.labAreas ?? [];
  const data = workbenchQuery.data;
  const visibleSections = data?.sections.filter((section) => section.count > 0) ?? [];
  const activeSummary = data?.sections ?? [];

  if (!canRead) {
    return (
      <div className="space-y-5">
        <PageHeader title="角色工作台" eyebrow="Workbench" icon={<ClipboardList aria-hidden className="h-5 w-5" />} />
        <PermissionDenied
          title="当前账号无权查看工作台"
          description="角色工作台需要 experiment:read 权限。"
          required={["experiment:read"]}
          action={
            <Link href="/dashboard" className="inline-flex h-10 items-center gap-2 rounded-xl border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition hover:bg-surface-soft">
              返回概览
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workbench · 我的待办"
        title="角色工作台"
        icon={<ClipboardList aria-hidden className="h-5 w-5" />}
        description="按当前账号的数据范围与权限，汇总待排期、待开工、执行中、中断待核对、取消处理中的实验申请；每一项都给出当前责任人、下一步动作与允许操作。"
        actions={
          <>
            <label className="sr-only" htmlFor="workbench-area">实验区</label>
            <select
              id="workbench-area"
              value={labAreaId}
              onChange={(event) => setLabAreaId(event.target.value)}
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-[12px] text-ink-soft outline-none focus:border-brand/50"
            >
              <option value="">全部实验区</option>
              {labAreas.map((area) => (
                <option key={area.id} value={area.id}>{area.name} · {area.code}</option>
              ))}
            </select>
            <Button variant="secondary" size="md" onClick={() => void workbenchQuery.refetch()} loading={workbenchQuery.isFetching}>
              <RefreshCw aria-hidden className="h-4 w-4" /> 刷新
            </Button>
          </>
        }
      />

      {workbenchQuery.isLoading ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-28 rounded-2xl" />)}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <Skeleton className="h-56 rounded-2xl" />
            <Skeleton className="h-56 rounded-2xl" />
          </div>
        </div>
      ) : workbenchQuery.isError && !data ? (
        <ErrorState
          title="工作台加载失败"
          message={getErrorMessage(workbenchQuery.error, "暂时无法获取待办事项，请稍后重试。")}
          onRetry={() => void workbenchQuery.refetch()}
          retrying={workbenchQuery.isFetching}
        />
      ) : data ? (
        <>
          <div className="rounded-2xl border border-line bg-surface px-4 py-3.5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] uppercase tracking-[0.14em] text-muted">当前身份</p>
                <p className="mt-1 text-[15px] font-semibold text-ink">{data.role.name}</p>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted">
                <ListTodo aria-hidden className="h-4 w-4 text-brand" />
                未完成事项 <span className="font-mono text-[15px] font-semibold text-ink">{data.totalOpen}</span>
                <span aria-hidden className="text-line-strong">·</span>
                <Clock aria-hidden className="h-3.5 w-3.5" />
                更新 {formatDateTime(data.generatedAt, "timeSeconds")}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[10.5px] text-muted">
              <span className="rounded-full border border-brand/20 bg-brand-tint px-2 py-0.5 text-brand-strong">
                状态说明：待排期 = 等待运营排期
              </span>
              <span className="rounded-full border border-line bg-surface-soft px-2 py-0.5">已排期 = 资源已预留，等待开工</span>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {activeSummary.map((section) => (
              <SummaryCard key={section.key} section={section} href={`#section-${section.key}`} />
            ))}
          </div>

          {visibleSections.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title="当前没有待处理事项"
              description="当前账号的数据范围内，没有待排期/待开工/执行中/中断待核对/取消处理中的实验申请。"
            />
          ) : (
            <div className="space-y-7">
              {visibleSections.map((section) => <SectionBlock key={section.key} section={section} />)}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
