"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarClock,
  Clock3,
  ListOrdered,
  MapPin,
  Play,
  RefreshCw,
  RotateCcw,
  User as UserIcon,
} from "lucide-react";
import type { ExperimentPriority } from "@lab/shared";
import {
  api,
  getErrorMessage,
  type SchedulingQueueItem,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { experimentStatusStyle, priorityStyle } from "@/lib/status";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

type StatusFilter = "ALL" | "WAITING" | "SCHEDULED";
type Notice = { tone: "success" | "error"; text: string } | null;

const PRIORITY_OPTIONS: Array<{ value: ExperimentPriority; label: string }> = [
  { value: "P1", label: "P1 · 高" },
  { value: "P2", label: "P2 · 中" },
  { value: "P3", label: "P3 · 普通" },
];

function QueueSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="rounded-card border border-line bg-surface p-5 shadow-card">
          <div className="flex items-center gap-3">
            <Skeleton className="h-6 w-16 rounded-full" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="ml-auto h-6 w-20 rounded-full" />
          </div>
          <Skeleton className="mt-3 h-4 w-2/3" />
          <Skeleton className="mt-4 h-12 w-full" />
        </div>
      ))}
    </div>
  );
}

function QueueCard({
  item,
  canSchedule,
  canReschedule,
  busy,
  onPriority,
  onReschedule,
}: {
  item: SchedulingQueueItem;
  canSchedule: boolean;
  canReschedule: boolean;
  busy: boolean;
  onPriority: (priority: ExperimentPriority) => void;
  onReschedule: () => void;
}) {
  const waiting = item.queue?.status === "WAITING";
  const reason = item.waitReasonDetail || item.waitReasonCode;

  return (
    <Card className="p-5 transition-all duration-200 hover:border-line-strong hover:shadow-[0_18px_40px_-28px_rgba(16,32,27,0.45)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={priorityStyle(item.priority)} showDescription={false} />
            <StatusBadge status={experimentStatusStyle(item.status)} />
            {waiting ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2.5 py-0.5 text-[11px] font-medium text-warning ring-1 ring-inset ring-warning/15">
                <ListOrdered aria-hidden className="h-3 w-3" />
                队列 #{item.queue?.position ?? "—"}
              </span>
            ) : null}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Link
              href={`/experiments/${item.applicationId}`}
              className="font-mono text-xs font-medium text-brand underline-offset-2 hover:underline"
            >
              {item.code}
            </Link>
            <h2 className="text-[15px] font-semibold leading-6 tracking-tight text-ink">
              {item.name}
            </h2>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          <MapPin aria-hidden className="h-3.5 w-3.5" />
          {item.labArea.name}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <UserIcon aria-hidden className="h-3.5 w-3.5" />
          {item.applicant.displayName}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <CalendarClock aria-hidden className="h-3.5 w-3.5" />
          计划开始：{item.plannedStartAt ? formatDateTime(item.plannedStartAt) : "未指定"}
        </span>
        {item.queue ? (
          <span className="inline-flex items-center gap-1.5">
            <Clock3 aria-hidden className="h-3.5 w-3.5" />
            入队：{formatDateTime(item.queue.enqueuedAt)}
          </span>
        ) : null}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-surface-soft px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wider text-muted">等待原因</p>
          {reason ? (
            <>
              <p className="mt-1 text-[13px] text-ink-soft">{reason}</p>
              {item.waitReasonCode ? (
                <p className="mt-0.5 font-mono text-[10.5px] text-muted">{item.waitReasonCode}</p>
              ) : null}
            </>
          ) : (
            <p className="mt-1 text-[13px] text-ink-soft">已有预约，等待开工</p>
          )}
        </div>
        <div className="rounded-xl bg-surface-soft px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wider text-muted">资源预约</p>
          {item.reservation ? (
            <>
              <p className="mt-1 text-[13px] text-ink-soft">
                {item.reservation.resourceName ?? item.reservation.resourceId}{" "}
                <span className="font-mono text-[10.5px] text-muted">{item.reservation.code}</span>
              </p>
              <p className="mt-0.5 text-[11.5px] text-muted">
                {formatDateTime(item.reservation.reservedFrom)} ~ {formatDateTime(item.reservation.reservedTo)}
                {" · "}
                {item.reservation.status}
              </p>
            </>
          ) : (
            <p className="mt-1 text-[13px] text-muted">尚未建立预约</p>
          )}
        </div>
      </div>

      {canSchedule || canReschedule ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line/70 pt-4">
          {canSchedule ? (
            <label className="flex items-center gap-2 text-[12px] text-muted">
              优先级
              <Select
                aria-label={`调整 ${item.code} 优先级`}
                className="h-8 w-[112px] text-[12px]"
                value={item.priority}
                disabled={busy}
                onChange={(event) => onPriority(event.target.value as ExperimentPriority)}
              >
                {PRIORITY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          {canReschedule ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={busy || item.status !== "SCHEDULED"}
              loading={busy}
              onClick={onReschedule}
            >
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
              改期并释放预约
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

export default function SchedulingPage() {
  const { user, hasPermission } = useSession();
  const canRead = hasPermission("experiment:read");
  const canSchedule = hasPermission("experiment:schedule");
  const canTick = hasPermission("ops:manage");

  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [areaId, setAreaId] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [tickBusy, setTickBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 60_000,
    enabled: canRead,
  });

  const queueQuery = useQuery({
    queryKey: ["scheduling-queue", areaId],
    queryFn: () => api.scheduling.queue({ labAreaId: areaId || undefined }),
    enabled: canRead,
    refetchInterval: 15_000,
  });

  const items = useMemo(() => queueQuery.data ?? [], [queueQuery.data]);
  const waiting = useMemo(() => items.filter((item) => item.queue?.status === "WAITING"), [items]);
  const scheduled = useMemo(() => items.filter((item) => item.queue?.status === "SCHEDULED"), [items]);
  const visible = useMemo(() => {
    if (status === "WAITING") return waiting;
    if (status === "SCHEDULED") return scheduled;
    return [...waiting, ...scheduled];
  }, [status, waiting, scheduled]);

  async function refresh(): Promise<void> {
    await queueQuery.refetch();
  }

  async function handleTick(): Promise<void> {
    if (tickBusy) return;
    setTickBusy(true);
    setNotice(null);
    try {
      const result = await api.scheduling.tick({ areaId: areaId || undefined });
      setNotice({
        tone: "success",
        text: `调度完成：评估 ${result.scanned} 项，新排期 ${result.scheduled.length} 项，等待资源 ${result.waiting} 项。`,
      });
      await refresh();
    } catch (error) {
      setNotice({ tone: "error", text: getErrorMessage(error, "触发调度失败") });
    } finally {
      setTickBusy(false);
    }
  }

  async function handlePriority(item: SchedulingQueueItem, priority: ExperimentPriority): Promise<void> {
    if (priority === item.priority || busyId) return;
    setBusyId(item.applicationId);
    setNotice(null);
    try {
      await api.scheduling.setPriority(item.applicationId, priority, "调度中心调整优先级");
      setNotice({ tone: "success", text: `${item.code} 优先级已调整为 ${priority}，已写入审计。` });
      await refresh();
    } catch (error) {
      setNotice({ tone: "error", text: getErrorMessage(error, "调整优先级失败") });
    } finally {
      setBusyId(null);
    }
  }

  async function handleReschedule(item: SchedulingQueueItem): Promise<void> {
    if (busyId) return;
    setBusyId(item.applicationId);
    setNotice(null);
    try {
      await api.scheduling.reschedule(item.applicationId, "调度中心改期");
      setNotice({ tone: "success", text: `${item.code} 已释放原预约并回到待排期队列。` });
      await refresh();
    } catch (error) {
      setNotice({ tone: "error", text: getErrorMessage(error, "改期失败") });
    } finally {
      setBusyId(null);
    }
  }

  if (!canRead) {
    return <PermissionDenied title="无权查看调度中心" description="需要 experiment:read 权限。" />;
  }

  const loadingFirst = queueQuery.isLoading;
  const loadError = queueQuery.isError;
  const errorMessage = loadError ? getErrorMessage(queueQuery.error, "加载调度队列失败") : "";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Scheduling · 调度中心"
        title="调度中心"
        icon={<ListOrdered aria-hidden className="h-5 w-5" />}
        description="查看待排期队列、等待原因与资源预约；具备权限的运营负责人可调整优先级、改期，运维可触发一次自动排期。"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void refresh()}
              loading={queueQuery.isFetching && !queueQuery.isLoading}
            >
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
              刷新
            </Button>
            {canTick ? (
              <Button size="sm" onClick={() => void handleTick()} loading={tickBusy}>
                <Play aria-hidden className="h-3.5 w-3.5" />
                立即调度（{areaId ? "当前实验区" : "全部实验区"}）
              </Button>
            ) : null}
          </>
        }
      />

      {notice ? (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "rounded-xl border px-4 py-2.5 text-[13px]",
            notice.tone === "error"
              ? "border-danger/20 bg-danger-soft text-danger"
              : "border-brand/20 bg-brand-tint text-brand",
          )}
        >
          {notice.text}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: "等待排期", value: waiting.length, hint: "PENDING 且 WAITING" },
          { label: "已排期待开工", value: scheduled.length, hint: "SCHEDULED 且已预约" },
          { label: "可见队列总数", value: items.length, hint: "按当前数据范围" },
        ].map((stat) => (
          <div key={stat.label} className="rounded-card border border-line bg-surface px-4 py-3 shadow-card">
            <p className="text-[11.5px] font-medium text-muted">{stat.label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-ink">{stat.value}</p>
            <p className="mt-0.5 text-[11px] text-muted">{stat.hint}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface px-3 py-2.5 shadow-card">
        <div role="group" aria-label="按队列状态筛选" className="flex flex-wrap gap-1">
          {(
            [
              ["ALL", `全部 ${items.length}`],
              ["WAITING", `等待排期 ${waiting.length}`],
              ["SCHEDULED", `已排期 ${scheduled.length}`],
            ] as Array<[StatusFilter, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                status === value ? "bg-brand text-white" : "text-ink-soft hover:bg-surface-soft",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <label htmlFor="scheduling-area-filter" className="text-[12px] text-muted">
            实验区
          </label>
          <Select
            id="scheduling-area-filter"
            className="h-8 w-[190px] text-[12px]"
            value={areaId}
            onChange={(event) => setAreaId(event.target.value)}
          >
            <option value="">全部实验区</option>
            {(lookupsQuery.data?.labAreas ?? []).map((area) => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {loadingFirst ? (
        <QueueSkeleton />
      ) : loadError ? (
        <ErrorState
          title="加载调度队列失败"
          message={errorMessage}
          onRetry={() => void refresh()}
          retrying={queueQuery.isFetching}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={ListOrdered}
          title="当前没有待调度的申请"
          description="新建实验申请后会进入 WAITING 队列；运营可在此调整优先级，或由 Worker / 立即调度自动排期。"
        />
      ) : (
        <div className="space-y-3">
          {visible.map((item) => (
            <QueueCard
              key={item.applicationId}
              item={item}
              canSchedule={canSchedule}
              canReschedule={
                canSchedule || (Boolean(user) && item.applicant.id === user?.id)
              }
              busy={busyId === item.applicationId}
              onPriority={(priority) => void handlePriority(item, priority)}
              onReschedule={() => void handleReschedule(item)}
            />
          ))}
        </div>
      )}

      <p className="text-[11.5px] leading-relaxed text-muted">
        队列排序口径：优先级（P1 高于 P2、P2 高于 P3）→ 计划开始时间（未指定视为最早）→ 入队时间。自动调度只做
        PENDING → SCHEDULED 并建立 RESERVED 预约，不自动开工，也不抢占 RUNNING 或已生效预约。
      </p>
    </div>
  );
}
