"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CalendarClock,
  Clock3,
  ListOrdered,
  MapPin,
  Play,
  RefreshCw,
  RotateCcw,
  TriangleAlert,
  User as UserIcon,
} from "lucide-react";
import type {
  ExperimentPriority,
  SchedulingBoardDTO,
  SchedulingBoardReservationDTO,
  SchedulingBoardResourceDTO,
} from "@lab/shared";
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

const BOARD_TYPE_LABEL: Record<SchedulingBoardResourceDTO["type"], string> = {
  DEVICE: "设备",
  STATION: "工位",
  SHARED_REGION: "共享区",
};

const RESERVATION_BAR_STYLE: Record<string, { bar: string; text: string; label: string }> = {
  RESERVED: { bar: "bg-sky-400/80 border-sky-500/40", text: "text-sky-950", label: "预留" },
  ACTIVE: { bar: "bg-brand/80 border-brand", text: "text-white", label: "占用" },
  HELD: { bar: "bg-amber-400/80 border-amber-500/50", text: "text-amber-950", label: "保留" },
};

function ReservationBar({
  reservation,
  startMs,
  totalMs,
}: {
  reservation: SchedulingBoardReservationDTO;
  startMs: number;
  totalMs: number;
}) {
  const from = new Date(reservation.reservedFrom).getTime();
  const to = new Date(reservation.reservedTo).getTime();
  const left = Math.min(100, Math.max(0, ((from - startMs) / totalMs) * 100));
  const width = Math.min(100 - left, Math.max(1.2, ((to - from) / totalMs) * 100));
  const style = RESERVATION_BAR_STYLE[reservation.status] ?? {
    bar: "bg-slate-400/70 border-slate-500/40",
    text: "text-slate-950",
    label: reservation.status,
  };
  return (
    <Link
      href={reservation.applicationId ? `/experiments/${reservation.applicationId}` : "#"}
      title={`${reservation.applicationCode ?? reservation.code} · ${style.label} · ${formatDateTime(reservation.reservedFrom)} ~ ${formatDateTime(reservation.reservedTo)}`}
      className={cn(
        "absolute inset-y-1.5 flex min-w-1 items-center overflow-hidden rounded-md border px-1 text-[9px] font-medium leading-none shadow-sm transition hover:z-10 hover:brightness-95",
        style.bar,
        style.text,
      )}
      style={{ left: `${left}%`, width: `${width}%` }}
    >
      <span className="truncate">{reservation.applicationCode ?? reservation.code}</span>
    </Link>
  );
}

function MaintenanceBar({
  startAt,
  endAt,
  startMs,
  endMs,
  code,
}: {
  startAt: string;
  endAt: string | null;
  startMs: number;
  endMs: number;
  code: string;
}) {
  const from = Math.max(startMs, new Date(startAt).getTime());
  const to = endAt ? new Date(endAt).getTime() : endMs;
  const left = Math.min(100, Math.max(0, ((from - startMs) / Math.max(1, endMs - startMs)) * 100));
  const width = Math.min(100 - left, Math.max(0.8, ((Math.min(to, endMs) - from) / Math.max(1, endMs - startMs)) * 100));
  return (
    <div
      title={`维护 ${code}（斜纹）`}
      className="pointer-events-none absolute inset-y-1 z-[2] rounded-sm border border-amber-500/40 opacity-80"
      style={{
        left: `${left}%`,
        width: `${width}%`,
        backgroundImage: "repeating-linear-gradient(45deg, rgba(240,179,74,0.85) 0 2px, transparent 2px 5px)",
      }}
    />
  );
}

function SchedulingBoardPanel({ board }: { board: SchedulingBoardDTO }) {
  const startMs = new Date(board.window.startAt).getTime();
  const endMs = new Date(board.window.endAt).getTime();
  const totalMs = Math.max(1, endMs - startMs);
  const maintenanceByResource = new Map<string, typeof board.maintenance>();
  for (const record of board.maintenance) {
    const key = `${record.resourceType}:${record.resourceId}`;
    const list = maintenanceByResource.get(key) ?? [];
    list.push(record);
    maintenanceByResource.set(key, list);
  }
  const conflictKeys = new Set(board.conflicts.map((item) => `${item.resourceType}:${item.resourceId}`));
  const visibleResources = board.resources.filter(
    (resource) =>
      resource.reservations.length > 0 ||
      (maintenanceByResource.get(`${resource.type}:${resource.id}`)?.length ?? 0) > 0,
  );
  const totalReservations = board.resources.reduce((sum, resource) => sum + resource.reservations.length, 0);
  const idleResourceCount = board.resources.length - visibleResources.length;
  const ticks = Array.from({ length: 5 }, (_, index) => new Date(startMs + (totalMs * index) / 4).toISOString());

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line/80 px-4 py-3.5 sm:px-5">
        <div>
          <p className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <CalendarClock aria-hidden className="h-4 w-4 text-brand" />
            资源预约日历
            <span className="rounded-full border border-line bg-surface-soft px-2 py-0.5 text-[10px] font-normal text-muted">
              排期日 {board.window.dayKey}
            </span>
          </p>
          <p className="mt-1 text-[11.5px] text-muted">
            窗口 {formatDateTime(board.window.startAt, "short")} ~ {formatDateTime(board.window.endAt, "short")} ·{" "}
            {totalReservations} 个预约 · {visibleResources.length} 个有排期资源
            {idleResourceCount > 0 ? ` · ${idleResourceCount} 个空闲/无排期` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted">
          <span className="inline-flex items-center gap-1"><span aria-hidden className="h-2.5 w-2.5 rounded-sm border border-sky-500/40 bg-sky-400/80" /> 预留</span>
          <span className="inline-flex items-center gap-1"><span aria-hidden className="h-2.5 w-2.5 rounded-sm border border-brand bg-brand/80" /> 占用</span>
          <span className="inline-flex items-center gap-1"><span aria-hidden className="h-2.5 w-2.5 rounded-sm border border-amber-500/50 bg-amber-400/80" /> 保留</span>
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden
              className="h-2.5 w-2.5 rounded-sm border border-amber-500/40"
              style={{ backgroundImage: "repeating-linear-gradient(45deg, rgba(240,179,74,0.85) 0 2px, transparent 2px 5px)" }}
            />
            维护
          </span>
          <Link href="/twin/screen" className="ml-1 inline-flex items-center gap-1 font-medium text-brand hover:underline">
            仿真大屏
            <ArrowUpRight aria-hidden className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {board.conflicts.length > 0 ? (
        <div className="mx-4 mt-3 rounded-xl border border-danger/25 bg-danger-soft/50 px-3.5 py-3 text-[11.5px] text-danger-strong sm:mx-5">
          <p className="flex items-center gap-1.5 font-semibold">
            <TriangleAlert aria-hidden className="h-3.5 w-3.5" />
            发现 {board.conflicts.length} 个维护-预约时间冲突
          </p>
          <ul className="mt-1.5 space-y-1">
            {board.conflicts.slice(0, 4).map((conflict) => (
              <li key={conflict.id} className="text-[11px] leading-4">
                {conflict.message}（{formatDateTime(conflict.overlapFrom, "time")}
                {conflict.overlapTo ? ` ~ ${formatDateTime(conflict.overlapTo, "time")}` : " 起"}）
              </li>
            ))}
          </ul>
        </div>
      ) : board.maintenance.length > 0 ? (
        <div className="mx-4 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber/20 bg-amber-soft/40 px-3.5 py-2 text-[11px] text-amber-strong sm:mx-5">
          <span className="inline-flex items-center gap-1.5 font-medium"><TriangleAlert aria-hidden className="h-3.5 w-3.5" /> 当前有 {board.maintenance.length} 条维护计划/进行中</span>
          <span className="text-amber-strong/75">未发现与已有预约的时间冲突</span>
        </div>
      ) : null}

      <div className="overflow-x-auto px-4 py-4 sm:px-5">
        {visibleResources.length === 0 ? (
          <EmptyState
            compact
            icon={CalendarClock}
            title="当前排期窗口暂无预约"
            description="排期后的设备/工位/共享区预约会显示在这里；待排期队列仍可在下方查看。"
          />
        ) : (
          <div className="min-w-[760px]">
            <div className="mb-2 flex items-center gap-2">
              <span className="w-[210px] shrink-0 text-[10px] uppercase tracking-[0.12em] text-muted-soft">资源 · 状态</span>
              <div className="relative h-4 flex-1">
                {ticks.map((tick, index) => (
                  <span
                    key={tick}
                    className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-mono text-[9.5px] text-muted-soft"
                    style={{ left: `${(index / (ticks.length - 1)) * 100}%` }}
                  >
                    {formatDateTime(tick, "short")}
                  </span>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              {visibleResources.map((resource) => {
                const key = `${resource.type}:${resource.id}`;
                const maintenance = maintenanceByResource.get(key) ?? [];
                const hasConflict = conflictKeys.has(key);
                return (
                  <div key={key} className="flex items-center gap-2">
                    <div className="w-[210px] shrink-0">
                      <p className="truncate text-[11.5px] font-medium text-ink">{resource.name}</p>
                      <p className="truncate text-[9.5px] text-muted">
                        <span className="font-mono">{resource.code}</span> · {BOARD_TYPE_LABEL[resource.type]} · {resource.status}
                        {resource.capacity !== null ? ` · 容量 ${resource.capacity}` : ""}
                        {hasConflict ? " · 冲突" : ""}
                      </p>
                    </div>
                    <div
                      className={cn(
                        "relative h-8 flex-1 overflow-hidden rounded-lg border bg-surface-soft/60",
                        hasConflict ? "border-danger/35" : "border-line/70",
                      )}
                    >
                      {resource.reservations.map((reservation) => (
                        <ReservationBar key={reservation.id} reservation={reservation} startMs={startMs} totalMs={totalMs} />
                      ))}
                      {maintenance.map((record) => (
                        <MaintenanceBar
                          key={record.id}
                          startAt={record.actualStartAt ?? record.plannedStartAt}
                          endAt={record.actualEndAt}
                          startMs={startMs}
                          endMs={endMs}
                          code={record.code}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <p className="border-t border-line/70 px-4 py-2.5 text-[10.5px] leading-4 text-muted-soft sm:px-5">
        预约状态来自 RESERVED / ACTIVE / HELD；斜纹为 PLANNED / IN_PROGRESS 维护。窗口按最新排期日与当日预约计算，只读推演，不替代实际调度记录。
      </p>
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

  const boardQuery = useQuery({
    queryKey: ["scheduling-board", areaId],
    queryFn: () => api.scheduling.board({ labAreaId: areaId || undefined }),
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
    await Promise.all([queueQuery.refetch(), boardQuery.refetch()]);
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

      {boardQuery.isLoading ? (
        <Skeleton className="h-64 rounded-card" />
      ) : boardQuery.isError && !boardQuery.data ? (
        <ErrorState
          compact
          title="加载资源预约日历失败"
          message={getErrorMessage(boardQuery.error, "暂时无法加载预约日历，请稍后重试。")}
          onRetry={() => void boardQuery.refetch()}
          retrying={boardQuery.isFetching}
        />
      ) : boardQuery.data ? (
        <SchedulingBoardPanel board={boardQuery.data} />
      ) : null}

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
