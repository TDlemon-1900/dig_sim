"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ban,
  BrainCircuit,
  CalendarDays,
  Check,
  CheckCircle2,
  CircleX,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Download,
  FileText,
  FlaskConical,
  History,
  Info,
  Layers,
  ListChecks,
  Lock,
  MapPin,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  User,
  Workflow,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  EXPERIMENT_ACTIONS,
  EXPERIMENT_STAGE_GUIDE,
  EXPERIMENT_STATUS_META,
  type DispatchTaskDTO,
  type ExperimentActionCode,
  type ExperimentApplicationDetailDTO,
} from "@lab/shared";
import { api, getErrorMessage, isApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  formatBytes,
  formatDateTime,
  formatRelative,
  getInitials,
  shortCode,
} from "@/lib/format";
import {
  assetStatusStyle,
  assetTypeLabel,
  auditActionLabel,
  auditEntityLabel,
  cancelTypeLabel,
  dispatchStatusStyle,
  experimentStatusStyle,
  formatPriority,
  interruptionStatusStyle,
  isAssetMissing,
  priorityStyle,
  stepStatusStyle,
} from "@/lib/status";
import { useSession } from "@/components/session-provider";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/field";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

/* -------------------------------------------------------------------------- */
/* 操作配置                                                                    */
/* -------------------------------------------------------------------------- */

const ACTION_ICON: Record<ExperimentActionCode, LucideIcon> = {
  SCHEDULE: CalendarDays,
  START: Play,
  COMPLETE: CheckCircle2,
  INTERRUPT: TriangleAlert,
  RESUME: RotateCcw,
  FAIL: CircleX,
  REQUEST_CANCEL: XCircle,
  CONFIRM_CANCEL: ClipboardCheck,
  REJECT: Ban,
};

/** 破坏性或需说明原因的动作：弹出确认 Dialog，可填写备注。 */
const DIALOG_ACTIONS = new Set<ExperimentActionCode>([
  "INTERRUPT",
  "FAIL",
  "REJECT",
  "REQUEST_CANCEL",
  "CONFIRM_CANCEL",
]);

/** 必须填写原因的动作。 */
const NOTE_REQUIRED = new Set<ExperimentActionCode>(["REJECT", "FAIL"]);

/** 确认 Dialog 的标题与确认按钮文案（避免“确认确认取消”这类重复）。 */
const ACTION_DIALOG_TEXT: Record<ExperimentActionCode, { title: string; confirm: string }> = {
  SCHEDULE: { title: "确认排期？", confirm: "确认排期" },
  START: { title: "确认开工？", confirm: "确认开工" },
  COMPLETE: { title: "确认完成实验？", confirm: "确认完成实验" },
  INTERRUPT: { title: "确认标记中断？", confirm: "确认标记中断" },
  RESUME: { title: "确认核实恢复？", confirm: "确认核实恢复" },
  FAIL: { title: "确认异常结束？", confirm: "确认异常结束" },
  REQUEST_CANCEL: { title: "确认申请取消？", confirm: "提交取消申请" },
  CONFIRM_CANCEL: { title: "确认取消实验？", confirm: "确认取消实验" },
  REJECT: { title: "确认驳回申请？", confirm: "确认驳回" },
};

const NOTE_PLACEHOLDER: Record<string, string> = {
  INTERRUPT: "例如：机械臂在步骤 2 反馈超时，现场已暂停，等待核实。",
  FAIL: "例如：现场核实为样件破损导致执行失败，已按异常结束处理。",
  REJECT: "例如：当前实验区资源已排满，且算法审批范围未覆盖该实验区。",
  REQUEST_CANCEL: "例如：实验计划调整，申请取消本次实排。",
  CONFIRM_CANCEL: "例如：现场已确认停止派发并回收占用，同意取消。",
};

function actionButtonClass(tone: string): string {
  if (tone === "warning") {
    return "border border-amber/35 bg-amber-soft/50 text-amber-strong hover:border-amber/50 hover:bg-amber-soft";
  }
  return "";
}

function actionVariant(tone: string): "primary" | "secondary" | "danger" | "outline" {
  switch (tone) {
    case "danger":
      return "danger";
    case "warning":
      return "outline";
    case "neutral":
      return "secondary";
    case "success":
    case "primary":
    default:
      return "primary";
  }
}

/* -------------------------------------------------------------------------- */
/* Skeleton                                                                    */
/* -------------------------------------------------------------------------- */

function DetailSkeleton() {
  return (
    <div className="space-y-5">
      <Skeleton className="h-4 w-24" />
      <div className="rounded-card border border-line bg-surface p-6 shadow-card">
        <div className="flex flex-col gap-5 xl:flex-row xl:justify-between">
          <div className="space-y-3">
            <Skeleton className="h-3 w-48" />
            <Skeleton className="h-7 w-80 max-w-full" />
            <div className="flex gap-2">
              <Skeleton className="h-5 w-20 rounded-full" />
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-32 rounded-full" />
            </div>
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-10 w-20" />
            <Skeleton className="h-10 w-20" />
          </div>
        </div>
      </div>
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-8">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="rounded-card border border-line bg-surface p-5 shadow-card">
              <div className="flex items-center justify-between">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-16" />
              </div>
              <div className="mt-5 space-y-4">
                {Array.from({ length: 3 }).map((__, row) => (
                  <div key={row} className="flex gap-3">
                    <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
                    <Skeleton className="h-16 flex-1 rounded-xl" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="space-y-5 lg:col-span-4">
          {Array.from({ length: 2 }).map((_, index) => (
            <div key={index} className="rounded-card border border-line bg-surface p-5 shadow-card">
              <Skeleton className="h-4 w-24" />
              <div className="mt-5 space-y-3">
                {Array.from({ length: 7 }).map((__, row) => (
                  <div key={row} className="flex justify-between gap-4">
                    <Skeleton className="h-3.5 w-16" />
                    <Skeleton className="h-3.5 w-28" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Small building blocks                                                       */
/* -------------------------------------------------------------------------- */

function InfoRow({
  label,
  icon: Icon,
  children,
  className,
}: {
  label: string;
  icon?: LucideIcon;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-4 py-2.5 text-[12.5px]", className)}>
      <dt className="flex shrink-0 items-center gap-1.5 text-muted">
        {Icon ? <Icon aria-hidden className="h-3.5 w-3.5 text-muted-soft" /> : null}
        {label}
      </dt>
      <dd className="min-w-0 break-words text-right font-medium leading-5 text-ink-soft">{children}</dd>
    </div>
  );
}

function StepResultChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-surface px-1.5 py-0.5 text-[10.5px] text-muted ring-1 ring-inset ring-line">
      <span className="text-muted-soft">{label}</span>
      <span className="font-medium text-ink-soft">{value}</span>
    </span>
  );
}

const WORKBENCH_RESOURCE_LABEL: Record<string, string> = {
  DEVICE: "设备",
  STATION: "工位",
  SHARED_REGION: "共享区",
};

const WORKBENCH_RESERVATION_LABEL: Record<string, string> = {
  RESERVED: "预留",
  ACTIVE: "占用",
  HELD: "保留",
};

function ExecutionWorkbench({ detail }: { detail: ExperimentApplicationDetailDTO }) {
  const guide = EXPERIMENT_STAGE_GUIDE[detail.status];
  const statusStyle = experimentStatusStyle(detail.status);
  const steps = [...detail.steps].sort((a, b) => a.order - b.order);
  const currentStep =
    steps.find((step) => step.status === "RUNNING") ??
    steps.find((step) => step.status === "WAITING_CONFIRM") ??
    steps.find((step) => step.status === "READY") ??
    null;
  const doneSteps = steps.filter((step) => step.status === "COMPLETED").length;
  const stepProgress = steps.length > 0 ? Math.round((doneSteps / steps.length) * 100) : 0;
  const reservations = detail.reservations.filter((row) => ["RESERVED", "ACTIVE", "HELD"].includes(row.status));
  const latestEvent = detail.events[0] ?? null;
  const actionCodes = detail.allowedActions ?? [];

  return (
    <Card>
      <CardHeader
        title="执行工作台"
        subtitle="当前阶段 · 当前步骤 · 预约资源 · 最近事件 · 当前账号允许动作"
        icon={<Workflow aria-hidden className="h-4 w-4" />}
        action={
          <Badge tone={statusStyle.tone} dot pulse={detail.status === "RUNNING"}>
            {statusStyle.label}
          </Badge>
        }
      />
      <CardContent>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
            <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">当前阶段</p>
            <p className="mt-1 text-[14px] font-semibold text-ink">{statusStyle.label}</p>
            <p className="mt-1 text-[11px] text-muted">责任人：{guide.owner}</p>
            <p className="mt-1.5 text-[11px] leading-4 text-ink-soft">{guide.nextStep}</p>
          </div>
          <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
            <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">步骤进度</p>
            <p className="mt-1 truncate text-[14px] font-semibold text-ink">
              {steps.length > 0 ? (currentStep?.name ?? (doneSteps === steps.length ? "全部步骤已完成" : "等待下一步")) : "尚未生成步骤"}
            </p>
            <p className="mt-1 text-[11px] text-muted">已完成 {doneSteps}/{steps.length} 步</p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface">
              <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${stepProgress}%` }} />
            </div>
          </div>
          <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
            <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">资源预约</p>
            {reservations.length === 0 ? (
              <p className="mt-1 text-[12px] text-muted">暂无有效预约</p>
            ) : (
              <ul className="mt-1 space-y-1.5">
                {reservations.slice(0, 4).map((reservation) => (
                  <li key={reservation.id} className="text-[11px] leading-4">
                    <span className="font-medium text-ink-soft">{reservation.resourceName ?? reservation.code}</span>
                    <span className="ml-1.5 rounded bg-surface px-1 py-0.5 text-[9.5px] text-muted">
                      {WORKBENCH_RESOURCE_LABEL[reservation.resourceType] ?? reservation.resourceType} · {WORKBENCH_RESERVATION_LABEL[reservation.status] ?? reservation.status}
                    </span>
                    <p className="mt-0.5 font-mono text-[9.5px] text-muted-soft">
                      {formatDateTime(reservation.reservedFrom, "time")} ~ {formatDateTime(reservation.reservedTo, "time")}
                    </p>
                  </li>
                ))}
                {reservations.length > 4 ? <li className="text-[10px] text-muted-soft">另有 {reservations.length - 4} 项预约</li> : null}
              </ul>
            )}
          </div>
          <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
            <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">最近事件</p>
            {latestEvent ? (
              <>
                <p className="mt-1 line-clamp-2 text-[12px] leading-4 text-ink-soft">{latestEvent.message}</p>
                <p className="mt-1 font-mono text-[9.5px] text-muted-soft">{formatDateTime(latestEvent.occurredAt, "short")}</p>
              </>
            ) : (
              <p className="mt-1 text-[12px] text-muted">暂无现场事件</p>
            )}
          </div>
        </div>

        <div className="mt-4 border-t border-line/70 pt-3">
          <p className="flex flex-wrap items-center gap-2 text-[11.5px] font-medium text-ink-soft">
            当前账号允许动作
            <span className="font-mono text-[10px] font-normal text-muted-soft">{actionCodes.length} 项</span>
          </p>
          {actionCodes.length > 0 ? (
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {actionCodes.map((code) => {
                const meta = EXPERIMENT_ACTIONS[code];
                return (
                  <li key={code} className="rounded-lg border border-line/80 bg-surface px-2.5 py-2 text-[11px] leading-4">
                    <span className="font-semibold text-ink">{meta.label}</span>
                    <span className="ml-1.5 text-muted">{meta.description}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-[11px] text-muted">当前状态或权限下无可执行动作；可联系实验运营或现场设备负责人处理。</p>
          )}
          <p className="mt-2 text-[10.5px] text-muted-soft">
            操作按钮与上方清单一致；执行前请确认当前阶段、权限与操作后果。
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function ExperimentDetailPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === "string" ? params.id : "";
  const queryClient = useQueryClient();
  const { user, hasPermission } = useSession();
  const canRead = hasPermission("experiment:read");
  const canExport = hasPermission("export:create");

  const [dialogAction, setDialogAction] = useState<ExperimentActionCode | null>(null);
  const [actionNote, setActionNote] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ["experiment", id],
    queryFn: () => api.experiments.get(id),
    enabled: Boolean(id) && canRead,
    retry: (failureCount, error) => {
      if (isApiError(error) && [401, 403, 404].includes(error.status)) return false;
      return failureCount < 1;
    },
  });

  const actionMutation = useMutation({
    mutationFn: (variables: { action: ExperimentActionCode; note?: string; viaDialog: boolean }) =>
      api.experiments.action(id, { action: variables.action, note: variables.note }),
    onSuccess: (data, variables) => {
      queryClient.setQueryData(["experiment", id], data);
      void queryClient.invalidateQueries({ queryKey: ["experiment", id] });
      void queryClient.invalidateQueries({ queryKey: ["experiments"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["alerts"] });
      toast.success(`${EXPERIMENT_ACTIONS[variables.action].label}成功`);
      setDialogAction(null);
      setActionNote("");
      setActionError(null);
    },
    onError: (error, variables) => {
      const message = getErrorMessage(error, "操作失败，请稍后重试。");
      if (variables.viaDialog) {
        setActionError(message);
      } else {
        toast.error(message);
      }
    },
  });

  const exportMutation = useMutation({
    mutationFn: () => api.exports.create(id),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ["experiment-exports", id] });
      triggerDownload(api.exports.downloadPath(data.id), data.fileName);
      toast.success(`实验档案已生成：${data.code}`);
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "导出实验档案失败，请稍后重试。"));
    },
  });

  const exportsQuery = useQuery({
    queryKey: ["experiment-exports", id],
    queryFn: () => api.exports.list(id),
    enabled: Boolean(id) && canRead && detailQuery.isSuccess,
    retry: false,
  });

  function triggerDownload(downloadPath: string, fileName?: string | null) {
    const anchor = document.createElement("a");
    anchor.href = downloadPath;
    if (fileName) anchor.download = fileName;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  function handleAction(code: ExperimentActionCode) {
    if (actionMutation.isPending) return;
    setActionError(null);
    if (DIALOG_ACTIONS.has(code)) {
      setActionNote("");
      setDialogAction(code);
      return;
    }
    actionMutation.mutate({ action: code, viaDialog: false });
  }

  function closeDialog() {
    if (actionMutation.isPending) return;
    setDialogAction(null);
    setActionNote("");
    setActionError(null);
  }

  function confirmDialogAction() {
    if (!dialogAction || actionMutation.isPending) return;
    const trimmed = actionNote.trim();
    if (NOTE_REQUIRED.has(dialogAction) && !trimmed) {
      setActionError(
        dialogAction === "REJECT"
          ? "请填写驳回原因，便于申请人了解驳回依据。"
          : "请填写异常结束原因，便于审计与复盘。",
      );
      return;
    }
    setActionError(null);
    actionMutation.mutate({
      action: dialogAction,
      note: trimmed || undefined,
      viaDialog: true,
    });
  }

  /* ------------------------------- 加载 / 错误 ------------------------------ */

  if (!canRead) {
    return (
      <div className="space-y-5">
        <Link
          href="/experiments"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition hover:text-brand"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          返回实验列表
        </Link>
        <PermissionDenied
          title="当前账号无权查看实验详情"
          description="查看实验申请与运行记录需要 experiment:read 权限；当前角色不包含实验查看范围，请联系平台管理员或实验运营负责人调整角色。"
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

  if (!id) {
    return (
      <div className="space-y-5">
        <Link
          href="/experiments"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition hover:text-brand"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          返回实验列表
        </Link>
        <ErrorState
          title="实验编号无效"
          message="当前链接缺少实验编号，请从实验列表重新进入。"
        />
        <div className="flex justify-center">
          <Link href="/experiments" className={buttonVariants({ variant: "secondary", size: "md" })}>
            返回实验列表
          </Link>
        </div>
      </div>
    );
  }

  if (detailQuery.isLoading) {
    return <DetailSkeleton />;
  }

  if (detailQuery.isError) {
    const notFound = isApiError(detailQuery.error) && detailQuery.error.isNotFound;
    const forbidden = isApiError(detailQuery.error) && detailQuery.error.isForbidden;
    return (
      <div className="space-y-5">
        <Link
          href="/experiments"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition hover:text-brand"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          返回实验列表
        </Link>
        <ErrorState
          title={
            notFound ? "未找到该实验申请" : forbidden ? "无权查看该实验申请" : "实验详情加载失败"
          }
          message={
            notFound
              ? "该实验申请可能已被移除，或链接中的编号有误。"
              : forbidden
                ? "当前账号没有查看该实验申请的权限，请联系实验运营负责人或平台管理员。"
                : getErrorMessage(detailQuery.error, "暂时无法获取实验详情，请稍后重试。")
          }
          onRetry={notFound || forbidden ? undefined : () => void detailQuery.refetch()}
          retrying={detailQuery.isFetching}
        />
        <div className="flex justify-center">
          <Link href="/experiments" className={buttonVariants({ variant: "secondary", size: "md" })}>
            <ArrowLeft aria-hidden className="h-4 w-4" />
            返回实验列表
          </Link>
        </div>
      </div>
    );
  }

  const detail = detailQuery.data;
  if (!detail) {
    return (
      <div className="space-y-5">
        <Link
          href="/experiments"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition hover:text-brand"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          返回实验列表
        </Link>
        <EmptyState title="暂无实验详情" description="后端未返回该实验的数据，请稍后重试。" />
      </div>
    );
  }

  const statusStyle = experimentStatusStyle(detail.status);
  const pStyle = priorityStyle(detail.priority);
  const currentStatusLabel = EXPERIMENT_STATUS_META[detail.status]?.label ?? detail.status;
  const allowedActions = (detail.allowedActions ?? []).filter((code): code is ExperimentActionCode => {
    if (!(code in EXPERIMENT_ACTIONS)) return false;
    // REQUEST_CANCEL 仅申请人本人或实验运营负责人（具备排期权限的 R3）可发起；非本人且无排期权限时
    // 后端会 403，前端不展示该按钮，避免必然失败的操作入口（权限 + 数据范围双重判断）。
    if (
      code === "REQUEST_CANCEL" &&
      detail.applicant.id !== user.id &&
      !hasPermission("experiment:schedule")
    ) {
      return false;
    }
    return true;
  });
  const dialogMeta = dialogAction ? EXPERIMENT_ACTIONS[dialogAction] : null;
  const dialogText = dialogAction ? ACTION_DIALOG_TEXT[dialogAction] : null;
  const anyPending = actionMutation.isPending;
  const isRefreshing = detailQuery.isFetching && !detailQuery.isLoading;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/experiments"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition hover:text-brand"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          返回实验列表
        </Link>
        <span className="text-[11px] text-muted-soft">
          实验编号 <span className="font-mono text-muted">{detail.code}</span>
        </span>
      </div>

      {/* Header */}
      <Card className="overflow-hidden">
        <div className="relative p-5 sm:p-6">
          <div
            aria-hidden
            className="pointer-events-none absolute right-0 top-0 h-44 w-72 bg-[radial-gradient(300px_150px_at_80%_0%,rgba(15,118,110,0.09),transparent)]"
          />
          <div className="relative flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
                <span className="font-mono tracking-wide text-ink-soft">{detail.code}</span>
                <span aria-hidden className="text-line-strong">/</span>
                <span>{detail.template.name}</span>
                {detail.cancelType ? (
                  <>
                    <span aria-hidden className="text-line-strong">/</span>
                    <Badge tone="warning" dot>
                      取消类型：{cancelTypeLabel(detail.cancelType)}
                    </Badge>
                  </>
                ) : null}
              </div>
              <h1 className="mt-2 max-w-3xl text-[23px] font-semibold leading-snug tracking-tight text-ink sm:text-[26px]">
                {detail.name}
              </h1>
              <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[11.5px] text-muted">
                <StatusBadge
                  status={statusStyle}
                  pulse={detail.status === "RUNNING"}
                  className="px-3 py-0.5 text-xs"
                />
                <Badge tone={pStyle.tone} dot>
                  {formatPriority(detail.priority)}
                </Badge>
                <span className="inline-flex items-center gap-1">
                  <User aria-hidden className="h-3.5 w-3.5 text-muted-soft" />
                  {detail.applicant.name}
                </span>
                <span aria-hidden className="text-line-strong">·</span>
                <span className="inline-flex items-center gap-1" title={formatDateTime(detail.createdAt, "full")}>
                  <Clock aria-hidden className="h-3.5 w-3.5 text-muted-soft" />
                  创建 {formatDateTime(detail.createdAt, "full")}
                </span>
                <span aria-hidden className="text-line-strong">·</span>
                <span title={formatDateTime(detail.updatedAt, "full")}>
                  更新 {formatRelative(detail.updatedAt)}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 flex-col gap-2 xl:items-end">
              <div className="flex flex-wrap items-center gap-2">
                {allowedActions.length > 0 ? (
                  allowedActions.map((code) => {
                    const meta = EXPERIMENT_ACTIONS[code];
                    const Icon = ACTION_ICON[code];
                    const inDialog = actionMutation.isPending && actionMutation.variables?.viaDialog;
                    const loadingThis =
                      actionMutation.isPending &&
                      actionMutation.variables?.action === code &&
                      !inDialog;
                    return (
                      <Button
                        key={code}
                        variant={actionVariant(meta.tone)}
                        size="md"
                        onClick={() => handleAction(code)}
                        loading={Boolean(loadingThis)}
                        disabled={anyPending && !loadingThis}
                        title={meta.description}
                        className={actionButtonClass(meta.tone)}
                      >
                        {!loadingThis ? <Icon aria-hidden className="h-4 w-4" /> : null}
                        {meta.label}
                      </Button>
                    );
                  })
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-surface-soft px-3 py-2 text-[11.5px] text-muted">
                    <Lock aria-hidden className="h-3.5 w-3.5" />
                    当前状态下无可用操作
                  </span>
                )}
                {canExport ? (
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => exportMutation.mutate()}
                    loading={exportMutation.isPending}
                    disabled={actionMutation.isPending}
                    title="导出本实验档案（JSON 包，含运行记录、资料清单与审计）"
                  >
                    {!exportMutation.isPending ? <Download aria-hidden className="h-4 w-4" /> : null}
                    导出档案
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => void detailQuery.refetch()}
                  loading={isRefreshing}
                  aria-label="刷新实验详情"
                  title="刷新实验详情"
                >
                  {!isRefreshing ? <RefreshCw aria-hidden className="h-4 w-4" /> : null}
                </Button>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-soft xl:text-right">
                操作按钮按当前账号（{user.role.name}）权限展示；状态冲突以系统校验结果为准。
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2.5 border-t border-line/70 bg-amber-soft/40 px-5 py-3 text-[12px] leading-relaxed text-amber-strong sm:px-6">
          <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <span className="font-semibold">安全边界：</span>
            {detail.safetyNotice}
          </span>
        </div>
      </Card>

      <ExecutionWorkbench detail={detail} />

      {/* Body */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Main column */}
        <div className="space-y-5 lg:col-span-8">
          {/* Steps */}
          <Card>
            <CardHeader
              title="流程进度"
              subtitle={
                detail.steps.length > 0
                  ? `按流程模板执行 · 共 ${detail.steps.length} 个步骤`
                  : "尚未生成步骤记录"
              }
              icon={<Workflow aria-hidden className="h-4 w-4" />}
              action={
                <Badge tone={statusStyle.tone} dot pulse={detail.status === "RUNNING"}>
                  {statusStyle.label}
                </Badge>
              }
            />
            <CardContent>
              {detail.steps.length === 0 ? (
                <EmptyState
                  compact
                  icon={ListChecks}
                  title="尚未开工"
                  description="实验排期并开工后，平台将按所选流程版本生成步骤与执行记录。"
                />
              ) : (
                <ol className="relative">
                  {[...detail.steps]
                    .sort((a, b) => a.order - b.order)
                    .map((step, index, list) => {
                      const sStyle = stepStatusStyle(step.status);
                      const isLast = index === list.length - 1;
                      const isDone = step.status === "COMPLETED";
                      const isActive = step.status === "RUNNING" || step.status === "WAITING_CONFIRM";
                      const isFailed = step.status === "FAILED";
                      return (
                        <li key={step.id} className="relative flex gap-3.5 pb-5 last:pb-0">
                          {!isLast ? (
                            <span
                              aria-hidden
                              className="absolute left-[15px] top-8 h-[calc(100%-28px)] w-px bg-line"
                            />
                          ) : null}
                          <span
                            className={cn(
                              "relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold",
                              isDone
                                ? "border-success/25 bg-success-soft text-success"
                                : isFailed
                                  ? "border-danger/25 bg-danger-soft text-danger"
                                  : isActive
                                    ? "border-brand/25 bg-brand-soft text-brand"
                                    : "border-line bg-surface text-muted",
                            )}
                          >
                            {isDone ? (
                              <Check aria-hidden className="h-4 w-4" />
                            ) : isFailed ? (
                              <X aria-hidden className="h-4 w-4" />
                            ) : isActive ? (
                              <span
                                aria-hidden
                                className="h-2 w-2 animate-pulse rounded-full bg-brand"
                              />
                            ) : (
                              step.order
                            )}
                          </span>

                          <div className="min-w-0 flex-1 rounded-xl border border-line/70 bg-surface-soft/50 px-3.5 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13px] font-medium text-ink">{step.name}</span>
                              <span className="font-mono text-[10px] text-muted-soft">
                                {step.code}
                              </span>
                              <StatusBadge status={sStyle} />
                              {step.requiredConfirmation ? (
                                <Badge tone="warning" dot>
                                  需人工确认
                                </Badge>
                              ) : null}
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                              <span className="inline-flex items-center gap-1">
                                <Clock aria-hidden className="h-3 w-3 text-muted-soft" />
                                开始 {formatDateTime(step.startedAt, "short")}
                              </span>
                              <span aria-hidden className="text-line-strong">·</span>
                              <span>结束 {formatDateTime(step.endedAt, "short")}</span>
                              {step.result ? (
                                <>
                                  <span aria-hidden className="text-line-strong">·</span>
                                  <StepResultChip label="结果" value={step.result} />
                                </>
                              ) : null}
                            </div>
                            {step.status === "PENDING" && !step.startedAt ? (
                              <p className="mt-1.5 text-[11px] text-muted-soft">
                                等待前序步骤完成或运营开工后执行。
                              </p>
                            ) : null}
                            {step.status === "WAITING_CONFIRM" ? (
                              <p className="mt-1.5 flex items-start gap-1 text-[11px] leading-5 text-amber-strong">
                                <Info aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
                                该步骤需现场人工确认后继续；确认由现场设备负责人完成。
                              </p>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                </ol>
              )}
            </CardContent>
          </Card>

          {/* Run + interruptions */}
          <Card>
            <CardHeader
              title="运行信息"
              subtitle={detail.run ? `运行编号 ${detail.run.runNo}` : "开工后生成运行记录"}
              icon={<Radio aria-hidden className="h-4 w-4" />}
              action={
                detail.run ? (
                  <StatusBadge
                    status={experimentStatusStyle(detail.run.status)}
                    pulse={detail.run.status === "RUNNING"}
                  />
                ) : undefined
              }
            />
            <CardContent className="space-y-4">
              {!detail.run && detail.interruptions.length === 0 ? (
                <EmptyState
                  compact
                  icon={Radio}
                  title="尚未产生运行记录"
                  description="实验开工后，将记录运行编号、起止时间与最后事件时间。"
                />
              ) : null}

              {detail.run ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
                    <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">
                      运行编号
                    </p>
                    <p className="mt-1 font-mono text-[13px] font-medium text-ink">{detail.run.runNo}</p>
                  </div>
                  <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
                    <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">
                      最后事件
                    </p>
                    <p
                      className="mt-1 text-[13px] font-medium text-ink"
                      title={formatDateTime(detail.run.lastEventAt, "full")}
                    >
                      {detail.run.lastEventAt
                        ? `${formatDateTime(detail.run.lastEventAt, "short")}（${formatRelative(detail.run.lastEventAt)}）`
                        : "—"}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
                    <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">
                      开始时间
                    </p>
                    <p className="mt-1 text-[13px] font-medium text-ink">
                      {formatDateTime(detail.run.startedAt, "full")}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line/80 bg-surface-soft/60 px-3.5 py-3">
                    <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-muted-soft">
                      结束时间
                    </p>
                    <p className="mt-1 text-[13px] font-medium text-ink">
                      {detail.run.endedAt ? formatDateTime(detail.run.endedAt, "full") : "未结束"}
                    </p>
                  </div>
                </div>
              ) : null}

              {detail.interruptions.length > 0 ? (
                <div>
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-soft">
                      <TriangleAlert aria-hidden className="h-3.5 w-3.5 text-amber" />
                      中断记录
                    </p>
                    <span className="text-[11px] text-muted-soft">{detail.interruptions.length} 条</span>
                  </div>
                  <ul className="space-y-2.5">
                    {[...detail.interruptions]
                      .sort(
                        (a, b) =>
                          new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
                      )
                      .map((item) => (
                        <li
                          key={item.id}
                          className="rounded-xl border border-amber/20 bg-amber-soft/35 px-3.5 py-3"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[10.5px] text-muted">{item.code}</span>
                            <StatusBadge status={interruptionStatusStyle(item.status)} />
                            <span className="ml-auto text-[10.5px] text-muted-soft">
                              {formatDateTime(item.startedAt, "short")}
                            </span>
                          </div>
                          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
                            {item.reason}
                          </p>
                          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                            <span>处理人：{item.handlerName ?? "待指派"}</span>
                            <span aria-hidden className="text-line-strong">·</span>
                            <span>解决时间：{formatDateTime(item.resolvedAt, "short")}</span>
                          </p>
                        </li>
                      ))}
                  </ul>
                </div>
              ) : detail.run ? (
                <p className="flex items-center gap-1.5 border-t border-line/70 pt-3 text-[11.5px] text-muted">
                  <CheckCircle2 aria-hidden className="h-3.5 w-3.5 text-success/70" />
                  本次运行暂无中断记录。
                </p>
              ) : null}
            </CardContent>
          </Card>

          {/* Field events */}
          <Card>
            <CardHeader
              title="现场事件"
              subtitle={`按发生时间倒序 · 共 ${detail.events.length} 条`}
              icon={<Radio aria-hidden className="h-4 w-4" />}
            />
            <CardContent>
              {detail.events.length === 0 ? (
                <EmptyState
                  compact
                  icon={Radio}
                  title="暂无现场事件"
                  description="现场控制系统上报的派发、受理、步骤反馈、交接与联锁事件将在此展示。"
                />
              ) : (
                <ol className="relative">
                  {[...detail.events]
                    .sort(
                      (a, b) =>
                        new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
                    )
                    .map((event, index, list) => (
                      <li key={event.id} className="relative flex gap-3.5 pb-4 last:pb-0">
                        {index !== list.length - 1 ? (
                          <span
                            aria-hidden
                            className="absolute left-[5px] top-4 h-[calc(100%-12px)] w-px bg-line"
                          />
                        ) : null}
                        <span
                          aria-hidden
                          className="relative z-10 mt-0.5 h-[11px] w-[11px] shrink-0 rounded-full border-2 border-surface bg-brand/70 ring-1 ring-brand/20"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="rounded-md border border-line bg-surface-soft px-1.5 py-0.5 font-mono text-[10px] text-muted">
                              {event.eventType}
                            </code>
                            {event.deviceName ? (
                              <span className="text-[11px] text-muted">{event.deviceName}</span>
                            ) : null}
                            <span
                              className="ml-auto shrink-0 text-[10.5px] tabular-nums text-muted-soft"
                              title={`接收时间 ${formatDateTime(event.receivedAt, "full")}`}
                            >
                              {formatDateTime(event.occurredAt, "short")}
                            </span>
                          </div>
                          <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                            {event.message}
                          </p>
                        </div>
                      </li>
                    ))}
                </ol>
              )}
            </CardContent>
          </Card>

          {/* Dispatch tasks */}
          <Card className="overflow-hidden">
            <CardHeader
              title="派发任务"
              subtitle={`下发至现场控制系统的动作指令 · 共 ${detail.dispatchTasks.length} 条`}
              icon={<Send aria-hidden className="h-4 w-4" />}
            />
            {detail.dispatchTasks.length === 0 ? (
              <CardContent>
                <EmptyState
                  compact
                  icon={Send}
                  title="暂无派发任务"
                  description="开工后平台按流程步骤生成派发任务，并记录现场受理与执行状态。"
                />
              </CardContent>
            ) : (
              <Table className="min-w-[600px]">
                <THead>
                  <TR>
                    <TH>任务编号</TH>
                    <TH>动作</TH>
                    <TH>目标设备</TH>
                    <TH>状态</TH>
                    <TH>创建时间</TH>
                    <TH>更新时间</TH>
                  </TR>
                </THead>
                <TBody>
                  {[...detail.dispatchTasks]
                    .sort(
                      (a, b) =>
                        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
                    )
                    .map((task: DispatchTaskDTO) => (
                      <TR key={task.id} className="hover:bg-surface-soft/60">
                        <TD className="whitespace-nowrap font-mono text-[11.5px] text-ink-soft">
                          {task.taskNo}
                        </TD>
                        <TD>
                          <code className="rounded-md border border-line bg-surface-soft px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                            {task.action}
                          </code>
                        </TD>
                        <TD className="whitespace-nowrap text-[12px] text-ink-soft">
                          {task.deviceName ?? "—"}
                        </TD>
                        <TD>
                          <StatusBadge status={dispatchStatusStyle(task.status)} />
                        </TD>
                        <TD
                          className="whitespace-nowrap text-[11.5px] text-muted tabular-nums"
                          title={formatDateTime(task.createdAt, "full")}
                        >
                          {formatDateTime(task.createdAt, "short")}
                        </TD>
                        <TD
                          className="whitespace-nowrap text-[11.5px] text-muted tabular-nums"
                          title={formatDateTime(task.updatedAt, "full")}
                        >
                          {formatDateTime(task.updatedAt, "short")}
                        </TD>
                      </TR>
                    ))}
                </TBody>
              </Table>
            )}
          </Card>

          {/* Assets */}
          <Card>
            <CardHeader
              title="实验资料"
              subtitle={`执行日志、现场视频、报告与模型文件 · 共 ${detail.assets.length} 项${
                detail.run?.dataCompleteness != null
                  ? ` · 资料完整率 ${detail.run.dataCompleteness}%`
                  : ""
              }${
                detail.run?.archiveStatus
                  ? ` · ${detail.run.archiveStatus === "COMPLETE" ? "归档完整" : "归档不完整"}`
                  : ""
              }`}
              icon={<Layers aria-hidden className="h-4 w-4" />}
            />
            <CardContent>
              {detail.assets.length === 0 ? (
                <EmptyState
                  compact
                  icon={FileText}
                  title="暂无实验资料"
                  description="实验执行与归档过程中产生的资料会在此登记；缺失资料将带缺失标识提示。"
                />
              ) : (
                <ul className="divide-y divide-line/70">
                  {[...detail.assets]
                    .sort(
                      (a, b) =>
                        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
                    )
                    .map((asset) => {
                      const missing = isAssetMissing(asset);
                      const aStyle = assetStatusStyle(asset.status);
                      return (
                        <li
                          key={asset.id}
                          className="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
                        >
                          <span
                            className={cn(
                              "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                              missing
                                ? "bg-danger-soft text-danger"
                                : "bg-brand-tint text-brand",
                            )}
                          >
                            <FileText aria-hidden className="h-4 w-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-[13px] font-medium text-ink">{asset.name}</p>
                              <span className="rounded-md border border-line bg-surface-soft px-1.5 py-0.5 text-[10px] text-muted">
                                {assetTypeLabel(asset.assetType)}
                              </span>
                              {missing ? (
                                <Badge tone="danger" dot>
                                  资料缺失
                                </Badge>
                              ) : (
                                <StatusBadge status={aStyle} />
                              )}
                              {missing && aStyle.label !== "缺失" ? (
                                <span className="text-[10.5px] text-danger/80">{aStyle.label}</span>
                              ) : null}
                            </div>
                            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                              <span className="inline-flex items-center gap-1">
                                <FileText aria-hidden className="h-3 w-3 text-muted-soft" />
                                {asset.fileName ? (
                                  <span className="font-mono text-[10.5px]">{asset.fileName}</span>
                                ) : (
                                  "无关联文件"
                                )}
                              </span>
                              {asset.sizeBytes !== null ? (
                                <>
                                  <span aria-hidden className="text-line-strong">·</span>
                                  <span>{formatBytes(asset.sizeBytes)}</span>
                                </>
                              ) : null}
                              <span aria-hidden className="text-line-strong">·</span>
                              <span>{formatDateTime(asset.createdAt, "short")}</span>
                            </p>
                          </div>
                          {asset.assetType === "RESULT" && asset.status === "AVAILABLE" ? (
                            <a
                              href={api.experimentAssets.downloadPath(asset.id)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11px] font-medium text-ink-soft transition hover:border-brand/40 hover:text-brand"
                              title="下载归档报告"
                            >
                              <Download aria-hidden className="h-3.5 w-3.5" />
                              下载报告
                            </a>
                          ) : null}
                        </li>
                      );
                    })}
                </ul>
              )}
              <div className="mt-4 border-t border-line/70 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11.5px] font-medium text-ink-soft">导出记录</p>
                  <span className="text-[10.5px] text-muted-soft">仅展示当前账号数据范围内的导出包</span>
                </div>
                {exportsQuery.data && exportsQuery.data.length > 0 ? (
                  <ul className="mt-2 space-y-1.5">
                    {exportsQuery.data.map((item) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-surface-soft/40 px-2.5 py-2 text-[11px]"
                      >
                        <span className="min-w-0">
                          <span className="font-mono text-[10.5px] text-ink-soft">{item.code}</span>
                          <span className="ml-2 text-muted">{formatDateTime(item.createdAt, "short")}</span>
                          {item.requestedByName ? (
                            <span className="ml-2 text-muted-soft">导出人：{item.requestedByName}</span>
                          ) : null}
                        </span>
                        {item.packageAvailable ? (
                          <a
                            href={api.exports.downloadPath(item.id)}
                            className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                          >
                            <Download aria-hidden className="h-3 w-3" />
                            下载 JSON
                          </a>
                        ) : (
                          <span className="text-muted-soft">导出包不可用</span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-[11px] text-muted">
                    暂无导出记录；点击页面右上角“导出档案”生成含运行记录、资料清单与审计的 JSON 包。
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Side column */}
        <div className="space-y-5 lg:col-span-4">
          {/* Basic info */}
          <Card>
            <CardHeader
              title="基本信息"
              subtitle="实验申请与资源快照"
              icon={<FlaskConical aria-hidden className="h-4 w-4" />}
            />
            <CardContent className="pt-2">
              <dl className="divide-y divide-line/60">
                <InfoRow label="实验区" icon={MapPin}>
                  {detail.labArea.name}
                </InfoRow>
                <InfoRow label="所属项目" icon={Layers}>
                  {detail.project.name}
                </InfoRow>
                <InfoRow label="实验模板" icon={FlaskConical}>
                  {detail.template.name}
                </InfoRow>
                <InfoRow label="流程版本" icon={Workflow}>
                  <span className="font-mono">{detail.flowVersion.version}</span> · {detail.flowVersion.name}
                </InfoRow>
                <InfoRow label="算法版本" icon={BrainCircuit}>
                  {detail.algorithmVersion.name}{" "}
                  <span className="font-mono text-[11.5px] text-muted">
                    {detail.algorithmVersion.version}
                  </span>
                </InfoRow>
                <InfoRow label="样件" icon={Sparkles}>
                  {detail.sample.name}
                  <span className="ml-1 font-mono text-[10.5px] font-normal text-muted">
                    {detail.sample.code}
                  </span>
                </InfoRow>
                <InfoRow label="申请人" icon={User}>
                  {detail.applicant.name}
                </InfoRow>
                <InfoRow label="计划开始" icon={CalendarDays}>
                  {detail.plannedStartAt ? formatDateTime(detail.plannedStartAt, "full") : "未填写"}
                </InfoRow>
                <InfoRow label="创建时间">
                  {formatDateTime(detail.createdAt, "full")}
                </InfoRow>
                <InfoRow label="更新时间">
                  {formatDateTime(detail.updatedAt, "full")}
                </InfoRow>
                <InfoRow label="取消类型">
                  {detail.cancelType ? cancelTypeLabel(detail.cancelType) : "—"}
                </InfoRow>
              </dl>
              {detail.note ? (
                <div className="mt-3 rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
                    <ClipboardList aria-hidden className="h-3.5 w-3.5" />
                    备注
                  </p>
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink-soft">
                    {detail.note}
                  </p>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* Audit logs */}
          <Card>
            <CardHeader
              title="审计记录"
              subtitle={`操作留痕 · 倒序 · 共 ${detail.auditLogs.length} 条`}
              icon={<History aria-hidden className="h-4 w-4" />}
            />
            <CardContent className="pt-4">
              {detail.auditLogs.length === 0 ? (
                <EmptyState
                  compact
                  icon={History}
                  title="暂无审计记录"
                  description="提交、排期、开工、中断核实与审批等操作都会写入审计日志。"
                />
              ) : (
                <ol className="dark-scroll relative max-h-[560px] space-y-4 overflow-y-auto pr-1">
                  {[...detail.auditLogs]
                    .sort(
                      (a, b) =>
                        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
                    )
                    .map((log, index, list) => (
                      <li key={log.id} className="relative flex gap-3">
                        {index !== list.length - 1 ? (
                          <span
                            aria-hidden
                            className="absolute left-[11px] top-7 h-[calc(100%-16px)] w-px bg-line"
                          />
                        ) : null}
                        <span className="relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-soft text-[9.5px] font-semibold text-ink-soft ring-1 ring-inset ring-line">
                          {getInitials(log.actorName)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-[12px] font-medium text-ink">
                              {auditActionLabel(log.action)}
                            </span>
                            <code className="font-mono text-[9.5px] text-muted-soft">
                              {log.action}
                            </code>
                            <span
                              className="ml-auto shrink-0 text-[10.5px] tabular-nums text-muted-soft"
                              title={formatDateTime(log.createdAt, "full")}
                            >
                              {formatDateTime(log.createdAt, "short")}
                            </span>
                          </div>
                          <p className="mt-1 break-words text-[11.5px] leading-relaxed text-ink-soft">
                            {log.summary}
                          </p>
                          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[10.5px] text-muted-soft">
                            <span>
                              {log.actorName}
                              {log.actorRole ? ` · ${log.actorRole}` : ""}
                            </span>
                            <span aria-hidden className="text-line-strong">·</span>
                            <span title={log.entityId ?? undefined}>
                              {auditEntityLabel(log.entityType)}
                              {log.entityId ? ` ${shortCode(log.entityId, 12)}` : ""}
                            </span>
                          </p>
                        </div>
                      </li>
                    ))}
                </ol>
              )}
            </CardContent>
          </Card>

          <div className="flex items-start gap-2 rounded-xl border border-line/80 bg-surface/60 px-3.5 py-3 text-[11px] leading-relaxed text-muted">
            <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-soft" />
            <span>
              运行时长、步骤耗时与现场事件均以系统记录为准；如发现状态与现场不一致，请联系现场设备负责人核实并在
              <Link href="/operations?tab=alerts" className="mx-0.5 font-medium text-brand hover:underline">
                告警台账
              </Link>
              中跟进。
            </span>
          </div>
        </div>
      </div>

      {/* Action confirm dialog */}
      <ConfirmDialog
        open={Boolean(dialogAction)}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        title={dialogText?.title ?? "确认操作"}
        description={
          dialogMeta
            ? `当前状态「${currentStatusLabel}」将变更为「${EXPERIMENT_STATUS_META[dialogMeta.to]?.label ?? dialogMeta.to}」。${dialogMeta.description}。`
            : undefined
        }
        tone={
          dialogMeta?.tone === "danger"
            ? "danger"
            : dialogMeta?.tone === "warning"
              ? "warning"
              : "primary"
        }
        confirmLabel={dialogText?.confirm ?? "确认"}
        loading={actionMutation.isPending && actionMutation.variables?.viaDialog === true}
        error={actionError}
        onConfirm={confirmDialogAction}
      >
        {dialogAction ? (
          <>
            <Field
              label="操作备注"
              htmlFor="action-note"
              required={NOTE_REQUIRED.has(dialogAction)}
              optional={!NOTE_REQUIRED.has(dialogAction)}
              hint={
                NOTE_REQUIRED.has(dialogAction)
                  ? "请填写原因，将写入审计记录与取消/异常说明。"
                  : dialogAction === "INTERRUPT"
                    ? "选填；不填时使用默认原因“现场异常/失联待核实”。"
                    : "选填；将写入审计记录，便于后续追溯。"
              }
            >
              <Textarea
                id="action-note"
                rows={3}
                maxLength={300}
                value={actionNote}
                onChange={(event) => {
                  setActionNote(event.target.value);
                  if (actionError) setActionError(null);
                }}
                placeholder={NOTE_PLACEHOLDER[dialogAction] ?? "可填写操作说明…"}
                invalid={Boolean(actionError) && NOTE_REQUIRED.has(dialogAction)}
              />
            </Field>
            <div className="flex items-start gap-2 rounded-xl bg-surface-soft px-3 py-2.5 text-[11px] leading-relaxed text-muted">
              <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-soft" />
              <span>
                {dialogAction === "REJECT"
                  ? "驳回将计入已取消，取消类型记为“运营驳回”；请确认已与申请人沟通。"
                  : dialogAction === "FAIL"
                    ? "异常结束仅可在现场核实后执行，需由现场设备负责人完成；平台会保留占用释放记录。"
                    : dialogAction === "INTERRUPT"
                      ? "标记中断后资源保持占用并等待现场核实；核实前不会自动重派任务。"
                      : dialogAction === "REQUEST_CANCEL"
                        ? "申请取消后进入取消处理中，需现场回填结果后由有权限人员确认取消。"
                        : "确认取消前请确认现场已停止派发并回填结果；确认后实验进入已取消。"}
              </span>
            </div>
          </>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
