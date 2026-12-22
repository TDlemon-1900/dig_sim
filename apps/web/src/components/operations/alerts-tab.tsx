"use client";

import { useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Archive,
  BellRing,
  CheckCircle2,
  CircleAlert,
  Cpu,
  FlaskConical,
  Info,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import {
  ALERT_STATUSES,
  ALERT_STATUS_META,
  type AlertDTO,
  type AlertStatus,
  type UpdateAlertInput,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, formatRelative } from "@/lib/format";
import { alertLevelStyle, alertStatusStyle } from "@/lib/status";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

const PAGE_SIZE = 8;

type AlertNextStatus = UpdateAlertInput["status"];
type StatusFilter = AlertStatus | "ALL";
type ActionIconName = "play" | "check" | "archive";

interface AlertActionDef {
  nextStatus: AlertNextStatus;
  label: string;
  icon: ActionIconName;
  variant: "primary" | "outline";
  tone: "primary" | "warning";
  confirmTitle: string;
  confirmDescription: string;
  successText: string;
}

function actionsForStatus(status: AlertStatus): AlertActionDef[] {
  switch (status) {
    case "OPEN":
      return [
        {
          nextStatus: "IN_PROGRESS",
          label: "开始处理",
          icon: "play",
          variant: "primary",
          tone: "primary",
          confirmTitle: "确认开始处理该告警？",
          confirmDescription:
            "告警将进入“处理中”，请确认已开始现场核实或处置；状态变更将写入审计日志。",
          successText: "告警已开始处理",
        },
        {
          nextStatus: "RESOLVED",
          label: "标记已解决",
          icon: "check",
          variant: "outline",
          tone: "primary",
          confirmTitle: "确认该告警已解决？",
          confirmDescription:
            "确认问题已解决后，告警状态变为“已解决”；解决时间由服务端记录，仍可继续关闭归档。适用于已当场处理完毕的告警。",
          successText: "告警已标记为已解决",
        },
        {
          nextStatus: "CLOSED",
          label: "关闭",
          icon: "archive",
          variant: "outline",
          tone: "warning",
          confirmTitle: "确认直接关闭该告警？",
          confirmDescription:
            "关闭后告警不再出现在待处理列表中。如尚未处理，建议先“开始处理”再关闭，以便保留完整的处理留痕。",
          successText: "告警已关闭",
        },
      ];
    case "IN_PROGRESS":
      return [
        {
          nextStatus: "RESOLVED",
          label: "标记已解决",
          icon: "check",
          variant: "primary",
          tone: "primary",
          confirmTitle: "确认该告警已解决？",
          confirmDescription:
            "确认问题已解决后，告警状态变为“已解决”；仍可继续关闭归档。解决时间将由服务端记录。",
          successText: "告警已标记为已解决",
        },
        {
          nextStatus: "CLOSED",
          label: "关闭",
          icon: "archive",
          variant: "outline",
          tone: "primary",
          confirmTitle: "确认关闭该告警？",
          confirmDescription: "关闭后告警不再出现在待处理列表中；请确认已处理完毕或已转交后续跟进。",
          successText: "告警已关闭",
        },
      ];
    case "RESOLVED":
      return [
        {
          nextStatus: "CLOSED",
          label: "关闭",
          icon: "archive",
          variant: "primary",
          tone: "primary",
          confirmTitle: "确认关闭该告警？",
          confirmDescription:
            "告警已解决，关闭后归档留存；完整状态流转与操作人会保留在审计记录中。",
          successText: "告警已关闭",
        },
      ];
    default:
      return [];
  }
}

function AlertLevelIcon({ level, className }: { level: string; className?: string }) {
  if (level === "CRITICAL") return <TriangleAlert aria-hidden className={className} />;
  if (level === "WARNING") return <CircleAlert aria-hidden className={className} />;
  return <Info aria-hidden className={className} />;
}

function AlertActionIcon({ name, className }: { name: ActionIconName; className?: string }) {
  switch (name) {
    case "play":
      return <Play aria-hidden className={className} />;
    case "check":
      return <CheckCircle2 aria-hidden className={className} />;
    default:
      return <Archive aria-hidden className={className} />;
  }
}

function levelBoxClass(level: string): string {
  if (level === "CRITICAL") return "bg-danger-soft text-danger";
  if (level === "WARNING") return "bg-amber-soft text-amber-strong";
  return "bg-info-soft text-info";
}

export function AlertsTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<{ alert: AlertDTO; action: AlertActionDef } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["alerts", "list", { page, status }],
    queryFn: () =>
      api.alerts.list({
        page,
        pageSize: PAGE_SIZE,
        status: status === "ALL" ? undefined : status,
      }),
    placeholderData: keepPreviousData,
  });

  const alerts = query.data?.data ?? [];
  const meta = query.data?.meta;

  const mutation = useMutation({
    mutationFn: (variables: { alert: AlertDTO; action: AlertActionDef }) =>
      api.alerts.update(variables.alert.id, { status: variables.action.nextStatus }),
    onSuccess: (updated, variables) => {
      void queryClient.invalidateQueries({ queryKey: ["alerts"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
      toast.success(variables.action.successText, {
        description: `${updated.code} · ${updated.title}`,
      });
      if (page > 1 && alerts.length <= 1) {
        setPage(page - 1);
      }
      setPending(null);
      setActionError(null);
    },
    onError: (error) => {
      setActionError(getErrorMessage(error, "更新告警状态失败，请稍后重试。"));
    },
  });

  function handleStatusFilter(next: StatusFilter) {
    setStatus(next);
    setPage(1);
  }

  function openConfirm(alert: AlertDTO, action: AlertActionDef) {
    setActionError(null);
    setPending({ alert, action });
  }

  function closeConfirm() {
    if (mutation.isPending) return;
    setPending(null);
    setActionError(null);
  }

  function confirmAction() {
    if (!pending || mutation.isPending) return;
    setActionError(null);
    mutation.mutate(pending);
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="告警台账"
        subtitle={
          canManage
            ? "设备失联、异常中断与安全提示的统一处理台账；状态流转与操作人会写入审计日志"
            : "当前账号仅可查看告警；处理告警需 alerts:manage 权限，状态流转会写入审计日志"
        }
        icon={<BellRing aria-hidden className="h-4 w-4" />}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching && !query.isLoading}
            aria-label="刷新告警台账"
          >
            {!(query.isFetching && !query.isLoading) ? (
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            ) : null}
            刷新
          </Button>
        }
      />

      {/* Filter pills */}
      <div className="flex flex-col gap-2.5 border-b border-line/70 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="-mx-1 flex flex-wrap gap-1.5 px-1">
          <button
            type="button"
            onClick={() => handleStatusFilter("ALL")}
            aria-pressed={status === "ALL"}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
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
          </button>
          {ALERT_STATUSES.map((item) => {
            const style = alertStatusStyle(item);
            const active = status === item;
            return (
              <button
                key={item}
                type="button"
                onClick={() => handleStatusFilter(item)}
                aria-pressed={active}
                title={ALERT_STATUS_META[item].description}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                  active
                    ? "border-ink bg-ink text-white shadow-[0_8px_18px_-10px_rgba(16,32,27,0.6)]"
                    : "border-line bg-surface text-ink-soft hover:border-line-strong hover:bg-surface-soft",
                )}
              >
                <span
                  aria-hidden
                  className={cn("h-1.5 w-1.5 rounded-full", active ? "bg-white/80" : style.dot)}
                />
                {ALERT_STATUS_META[item].label}
              </button>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted">
          {query.isFetching && !query.isLoading ? <Spinner label="正在更新…" /> : null}
          {meta ? (
            <span>
              共 <span className="font-semibold text-ink-soft tabular-nums">{meta.total}</span> 条
            </span>
          ) : null}
          {status !== "ALL" ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleStatusFilter("ALL")}
              className="h-7 px-2 text-muted hover:text-ink"
            >
              <RotateCcw aria-hidden className="h-3 w-3" />
              清除筛选
            </Button>
          ) : null}
        </div>
      </div>

      {query.isLoading ? (
        <div className="space-y-3 p-5">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="rounded-xl border border-line/80 p-4">
              <div className="flex items-start gap-3">
                <Skeleton className="h-9 w-9 rounded-xl" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-52" />
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3 w-64" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <div className="p-5">
          <ErrorState
            title="告警台账加载失败"
            message={getErrorMessage(query.error, "暂时无法获取告警台账，请稍后重试。")}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : alerts.length === 0 ? (
        <div className="p-5">
          {status !== "ALL" ? (
            <EmptyState
              icon={BellRing}
              title={`“${ALERT_STATUS_META[status].label}”状态下暂无告警`}
              description="可以切换到其他状态查看，或查看全部告警记录。"
              action={
                <Button variant="secondary" size="sm" onClick={() => handleStatusFilter("ALL")}>
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  查看全部告警
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={BellRing}
              title="暂无告警记录"
              description="设备失联、异常中断、资源保留与安全提示等告警会在此登记；当前暂无需要处理的告警。"
            />
          )}
        </div>
      ) : (
        <>
          <ul className="space-y-2.5 p-5">
            {alerts.map((alert) => {
              const levelStyle = alertLevelStyle(alert.level);
              const statusStyle = alertStatusStyle(alert.status);
              const actions = canManage ? actionsForStatus(alert.status) : [];
              return (
                <li
                  key={alert.id}
                  className={cn(
                    "rounded-xl border bg-surface p-4 transition-colors",
                    alert.status === "OPEN"
                      ? "border-amber/25 bg-amber-soft/[0.18]"
                      : "border-line/80 hover:border-line-strong",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span
                        className={cn(
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                          levelBoxClass(alert.level),
                        )}
                      >
                        <AlertLevelIcon level={alert.level} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge status={levelStyle} showDescription={false} />
                          <h3 className="text-[13.5px] font-semibold leading-5 text-ink">
                            {alert.title}
                          </h3>
                          <StatusBadge
                            status={statusStyle}
                            pulse={alert.status === "OPEN"}
                            showDescription={false}
                          />
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">
                          {alert.message}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-muted">
                          <span className="font-mono text-[10px] text-muted-soft">{alert.code}</span>
                          {alert.deviceName ? (
                            <span className="inline-flex items-center gap-1">
                              <Cpu aria-hidden className="h-3 w-3 text-muted-soft" />
                              {alert.deviceName}
                            </span>
                          ) : null}
                          {alert.applicationCode ? (
                            <span className="inline-flex items-center gap-1">
                              <FlaskConical aria-hidden className="h-3 w-3 text-muted-soft" />
                              <span className="font-mono text-[10px]">{alert.applicationCode}</span>
                            </span>
                          ) : null}
                          {alert.source ? <span>来源：{alert.source}</span> : null}
                          <span title={formatDateTime(alert.createdAt, "full")}>
                            创建 {formatDateTime(alert.createdAt, "short")}
                          </span>
                          {alert.updatedAt !== alert.createdAt ? (
                            <span title={formatDateTime(alert.updatedAt, "full")}>
                              更新 {formatRelative(alert.updatedAt)}
                            </span>
                          ) : null}
                          {alert.resolvedAt ? (
                            <span title={formatDateTime(alert.resolvedAt, "full")}>
                              解决 {formatDateTime(alert.resolvedAt, "short")}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {canManage ? (
                        actions.length > 0 ? (
                          actions.map((action) => (
                            <Button
                              key={action.nextStatus}
                              variant={action.variant}
                              size="sm"
                              onClick={() => openConfirm(alert, action)}
                              disabled={mutation.isPending}
                              className={cn(
                                action.tone === "warning" &&
                                  "border-amber/35 text-amber-strong hover:border-amber/50 hover:bg-amber-soft hover:text-amber-strong",
                              )}
                            >
                              <AlertActionIcon name={action.icon} className="h-3.5 w-3.5" />
                              {action.label}
                            </Button>
                          ))
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-soft px-2.5 py-1.5 text-[10.5px] text-muted">
                            <CheckCircle2 aria-hidden className="h-3 w-3 text-success/70" />
                            已关闭归档
                          </span>
                        )
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-soft px-2.5 py-1.5 text-[10.5px] text-muted">
                          <Lock aria-hidden className="h-3 w-3" />
                          只读 · 需 alerts:manage
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          {meta ? (
            <Pagination
              page={meta.page}
              totalPages={meta.totalPages}
              total={meta.total}
              unit="条告警"
              onPageChange={setPage}
              disabled={query.isFetching || mutation.isPending}
            />
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open) closeConfirm();
        }}
        title={pending?.action.confirmTitle ?? "确认操作"}
        description={pending?.action.confirmDescription}
        tone={pending?.action.tone === "warning" ? "warning" : "primary"}
        confirmLabel={pending ? `确认${pending.action.label}` : "确认"}
        loading={mutation.isPending}
        error={actionError}
        onConfirm={confirmAction}
      >
        {pending ? (
          <div className="rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-3">
            <p className="flex flex-wrap items-center gap-2 text-[12px] font-medium text-ink">
              <span className="font-mono text-[10px] font-normal text-muted-soft">
                {pending.alert.code}
              </span>
              {pending.alert.title}
            </p>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{pending.alert.message}</p>
            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[10.5px] text-muted-soft">
              <span>{ALERT_STATUS_META[pending.alert.status].label}</span>
              <span aria-hidden>→</span>
              <span className="font-medium text-ink-soft">
                {ALERT_STATUS_META[pending.action.nextStatus].label}
              </span>
            </p>
          </div>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
