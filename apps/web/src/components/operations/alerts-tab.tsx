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
  ClipboardCheck,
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
import { api, getErrorMessage, isApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, formatRelative } from "@/lib/format";
import { alertLevelStyle, alertStatusStyle } from "@/lib/status";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/field";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

const PAGE_SIZE = 8;

type AlertNextStatus = UpdateAlertInput["status"];
type StatusFilter = AlertStatus | "ALL";
type ActionIconName = "play" | "check" | "archive";

interface AlertActionDef {
  nextStatus: AlertNextStatus;
  label: string;
  icon: ActionIconName;
  confirmTitle: string;
  confirmDescription: string;
  confirmLabel: string;
  successText: string;
  noteLabel: string;
  noteRequired: boolean;
  noteHint: string;
  notePlaceholder: string;
}

/**
 * 严格告警处置状态机（与 D5 ALT-01..03 对齐）：
 *  - OPEN → 开始处理(IN_PROGRESS)
 *  - IN_PROGRESS → 标记已解决(RESOLVED)，必须填写处理结论（根因/措施），写入 note → resolutionNote
 *  - RESOLVED → 关闭(CLOSED)，可填关闭说明，写入 note → closeNote（不覆盖解决信息）
 * 不提供 OPEN 直达已解决/关闭、IN_PROGRESS 直接关闭等捷径。
 */
function actionsForStatus(status: AlertStatus): AlertActionDef[] {
  switch (status) {
    case "OPEN":
      return [
        {
          nextStatus: "IN_PROGRESS",
          label: "开始处理",
          icon: "play",
          confirmTitle: "确认开始处理该告警？",
          confirmDescription:
            "告警将进入“处理中”，表示已开始现场核实或处置；处理完成后请继续执行“标记已解决”并填写处理结论。",
          confirmLabel: "确认开始处理",
          successText: "告警已开始处理",
          noteLabel: "处理备注",
          noteRequired: false,
          noteHint:
            "选填；可填写已开始的核实/处置安排，仅记入审计日志（处理结论在“标记已解决”时填写并写入台账）。",
          notePlaceholder: "例如：已联系现场核实 AMR-02 心跳与网络状态，预计 10 分钟内反馈。",
        },
      ];
    case "IN_PROGRESS":
      return [
        {
          nextStatus: "RESOLVED",
          label: "标记已解决",
          icon: "check",
          confirmTitle: "确认该告警已解决？",
          confirmDescription:
            "请填写处理结论（根因 / 措施）。确认后告警变为“已解决”，处理结论、解决人与解决时间将写入台账并保留；后续关闭不会覆盖这些信息。",
          confirmLabel: "确认标记已解决",
          successText: "告警已标记为已解决",
          noteLabel: "处理结论（根因 / 措施）",
          noteRequired: true,
          noteHint:
            "必填；请说明根因与已采取措施，写入处理结论（resolutionNote）并记录解决人/解决时间。",
          notePlaceholder:
            "例如：根因为 Wi-Fi 漫游超时导致 AMR-02 心跳中断；已重启通信模块并复核心跳，现场确认恢复正常，实验已恢复。",
        },
      ];
    case "RESOLVED":
      return [
        {
          nextStatus: "CLOSED",
          label: "关闭",
          icon: "archive",
          confirmTitle: "确认关闭该告警？",
          confirmDescription:
            "关闭后告警归档留存，不再出现在待处理列表中；已记录的处理结论、解决人与解决时间不会被覆盖。",
          confirmLabel: "确认关闭",
          successText: "告警已关闭",
          noteLabel: "关闭说明",
          noteRequired: false,
          noteHint: "选填；可填写关闭依据或归档说明，写入关闭说明（closeNote）与审计日志。",
          notePlaceholder: "例如：已确认现场恢复、告警消除，按流程关闭归档。",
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
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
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
    mutationFn: (variables: { alert: AlertDTO; action: AlertActionDef; note: string }) =>
      api.alerts.update(variables.alert.id, {
        status: variables.action.nextStatus,
        ...(variables.note ? { note: variables.note } : {}),
      }),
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
      setNote("");
      setNoteError(null);
      setActionError(null);
    },
    onError: (error, variables) => {
      const message = getErrorMessage(error, "更新告警状态失败，请稍后重试。");
      const labeled = /[。；;.!?！？]$/.test(message) ? message : `${message}。`;
      const httpStatus = isApiError(error) ? error.status : 0;
      // 400 校验错误 / 409 状态冲突：刷新告警列表，并提示按最新状态重试
      if (httpStatus === 400 || httpStatus === 409) {
        void queryClient.invalidateQueries({ queryKey: ["alerts"] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
        if (httpStatus === 409) {
          setActionError(
            `${labeled} 告警状态可能已发生变化（可能已被他人处理）；已自动刷新告警列表，请关闭弹窗后按最新状态重试。`,
          );
        } else {
          setActionError(`${labeled} 已刷新告警列表，请检查填写内容后重试。`);
        }
      } else {
        setActionError(message);
      }
      if (variables.action.noteRequired && httpStatus === 400) {
        setNoteError("请检查处理结论是否完整（必填，最多 500 字）。");
      }
    },
  });

  function handleStatusFilter(next: StatusFilter) {
    setStatus(next);
    setPage(1);
  }

  function openConfirm(alert: AlertDTO, action: AlertActionDef) {
    setActionError(null);
    setNoteError(null);
    setNote("");
    setPending({ alert, action });
  }

  function closeConfirm() {
    if (mutation.isPending) return;
    setPending(null);
    setNote("");
    setNoteError(null);
    setActionError(null);
  }

  function confirmAction() {
    if (!pending || mutation.isPending) return;
    const trimmed = note.trim();
    if (pending.action.noteRequired && !trimmed) {
      setNoteError(
        pending.action.nextStatus === "RESOLVED"
          ? "请填写处理结论（根因 / 措施）后再标记已解决。"
          : "请填写处理说明。",
      );
      return;
    }
    setNoteError(null);
    setActionError(null);
    mutation.mutate({ alert: pending.alert, action: pending.action, note: trimmed });
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="告警台账"
        subtitle={
          canManage
            ? "严格处置流程：待处理 → 开始处理 → 标记已解决（必填结论）→ 关闭；处理结论、关闭说明与操作人写入审计日志"
            : "当前账号仅可查看告警；处理告警需 alerts:manage 权限。处置流程：待处理 → 处理中 → 已解决 → 已关闭"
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
              const occurrence = alert.occurrenceCount ?? 1;
              const hasResolution =
                alert.status === "RESOLVED" ||
                alert.status === "CLOSED" ||
                Boolean(alert.resolutionNote || alert.resolvedAt || alert.resolvedByName);
              const hasClosure =
                alert.status === "CLOSED" ||
                Boolean(alert.closedAt || alert.closedByName || alert.closeNote);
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
                          {occurrence > 1 ? (
                            <Badge
                              tone="warning"
                              dot
                              title={`同一告警在未关闭期间重复触发，已合并计数（最近发生 ${formatDateTime(alert.lastOccurredAt, "full")}）`}
                            >
                              重复触发 ×{occurrence}
                            </Badge>
                          ) : null}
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
                          {occurrence > 1 && alert.lastOccurredAt ? (
                            <span title={formatDateTime(alert.lastOccurredAt, "full")}>
                              最近发生 {formatDateTime(alert.lastOccurredAt, "short")}
                            </span>
                          ) : null}
                        </div>

                        {/* 处理记录：处理结论 + 解决人/时间（关闭不覆盖） */}
                        {hasResolution ? (
                          <div className="mt-2.5 rounded-lg border border-success/15 bg-success-soft/35 px-3 py-2">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-muted">
                              <span className="inline-flex items-center gap-1 font-semibold text-success">
                                <ClipboardCheck aria-hidden className="h-3 w-3" />
                                处理记录
                              </span>
                              <span>
                                解决人 <span className="font-medium text-ink-soft">{alert.resolvedByName ?? "—"}</span>
                              </span>
                              <span aria-hidden className="text-line-strong">·</span>
                              <span title={formatDateTime(alert.resolvedAt, "full")}>
                                解决时间{" "}
                                <span className="font-medium text-ink-soft">
                                  {alert.resolvedAt ? formatDateTime(alert.resolvedAt, "short") : "—"}
                                </span>
                              </span>
                            </div>
                            <p className="mt-1 break-words text-[11.5px] leading-relaxed text-ink-soft">
                              <span className="text-muted">处理结论：</span>
                              {alert.resolutionNote ? (
                                alert.resolutionNote
                              ) : (
                                <span className="text-muted-soft">未填写处理说明（历史数据或自动解决）</span>
                              )}
                            </p>
                          </div>
                        ) : null}

                        {/* 关闭记录：关闭人/时间/说明（不覆盖处理记录） */}
                        {hasClosure ? (
                          <div className="mt-2 rounded-lg border border-line/80 bg-surface-soft/70 px-3 py-2">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-muted">
                              <span className="inline-flex items-center gap-1 font-semibold text-ink-soft">
                                <Archive aria-hidden className="h-3 w-3" />
                                关闭记录
                              </span>
                              <span>
                                关闭人 <span className="font-medium text-ink-soft">{alert.closedByName ?? "—"}</span>
                              </span>
                              <span aria-hidden className="text-line-strong">·</span>
                              <span title={formatDateTime(alert.closedAt, "full")}>
                                关闭时间{" "}
                                <span className="font-medium text-ink-soft">
                                  {alert.closedAt ? formatDateTime(alert.closedAt, "short") : "—"}
                                </span>
                              </span>
                            </div>
                            <p className="mt-1 break-words text-[11.5px] leading-relaxed text-ink-soft">
                              <span className="text-muted">关闭说明：</span>
                              {alert.closeNote ? (
                                alert.closeNote
                              ) : (
                                <span className="text-muted-soft">未填写关闭说明</span>
                              )}
                            </p>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {canManage ? (
                        actions.length > 0 ? (
                          actions.map((action) => (
                            <Button
                              key={action.nextStatus}
                              variant={action.nextStatus === "RESOLVED" ? "primary" : action.nextStatus === "CLOSED" ? "outline" : "primary"}
                              size="sm"
                              onClick={() => openConfirm(alert, action)}
                              disabled={mutation.isPending}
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
        tone="primary"
        confirmLabel={pending?.action.confirmLabel ?? "确认"}
        loading={mutation.isPending}
        error={actionError}
        onConfirm={confirmAction}
      >
        {pending ? (
          <>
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
                {pending.alert.deviceName ? (
                  <>
                    <span aria-hidden>·</span>
                    <span>关联设备 {pending.alert.deviceName}</span>
                  </>
                ) : null}
                {pending.alert.applicationCode ? (
                  <>
                    <span aria-hidden>·</span>
                    <span className="font-mono">{pending.alert.applicationCode}</span>
                  </>
                ) : null}
              </p>
            </div>

            <Field
              label={pending.action.noteLabel}
              htmlFor="alert-action-note"
              required={pending.action.noteRequired}
              optional={!pending.action.noteRequired}
              error={noteError ?? undefined}
              hint={
                <span className="flex items-start justify-between gap-2">
                  <span>{pending.action.noteHint}</span>
                  <span className="shrink-0 tabular-nums text-muted-soft">{note.length}/500</span>
                </span>
              }
            >
              <Textarea
                id="alert-action-note"
                rows={pending.action.noteRequired ? 4 : 3}
                maxLength={500}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  if (noteError) setNoteError(null);
                  if (actionError) setActionError(null);
                }}
                placeholder={pending.action.notePlaceholder}
                invalid={Boolean(noteError)}
              />
            </Field>

            <div className="flex items-start gap-2 rounded-xl bg-surface-soft px-3 py-2.5 text-[11px] leading-relaxed text-muted">
              <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-soft" />
              <span>
                {pending.action.nextStatus === "IN_PROGRESS"
                  ? "开始处理仅表示已受理；处理完成后请在台账中继续“标记已解决”并填写根因与措施，最后再“关闭”。"
                  : pending.action.nextStatus === "RESOLVED"
                    ? "处理结论必填，将写入处理记录（resolutionNote）并记录解决人与时间；关闭时不会覆盖。"
                    : "关闭仅归档，不覆盖已记录的处理结论、解决人与解决时间；关闭人与关闭说明将单独记录。"}
              </span>
            </div>
          </>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
