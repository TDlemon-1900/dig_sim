"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  BellRing,
  Boxes,
  ChevronRight,
  CircleAlert,
  Cpu,
  FlaskConical,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import type { LucideIcon } from "lucide-react";
import {
  DEVICE_AVAILABILITY_STATUSES,
  DEVICE_AVAILABILITY_META,
  EXPERIMENT_STATUSES,
  EXPERIMENT_STATUS_META,
  type DashboardSummaryDTO,
  type DeviceAvailability,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, formatPercent, formatRelative, greetingFor } from "@/lib/format";
import {
  TONE_HEX,
  alertLevelStyle,
  alertStatusStyle,
  deviceAvailabilityStyle,
  experimentStatusStyle,
  virtualBatchStatusStyle,
  type Tone,
} from "@/lib/status";
import { useSession } from "@/components/session-provider";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";

/* -------------------------------------------------------------------------- */
/* KPI                                                                         */
/* -------------------------------------------------------------------------- */

const KPI_TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-[#f1f3f1] text-[#58665f]",
  brand: "bg-brand-soft text-brand",
  success: "bg-success-soft text-success",
  warning: "bg-amber-soft text-amber-strong",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  violet: "bg-violet-soft text-violet",
};

interface KpiCardProps {
  label: string;
  value: React.ReactNode;
  unit?: string;
  icon: LucideIcon;
  tone: Tone;
  sub?: React.ReactNode;
  footer?: React.ReactNode;
}

function KpiCard({ label, value, unit, icon: Icon, tone, sub, footer }: KpiCardProps) {
  return (
    <Card className="relative overflow-hidden p-5">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full opacity-[0.55] blur-2xl"
        style={{ backgroundColor: TONE_HEX[tone] }}
      />
      <div className="relative flex items-start justify-between gap-3">
        <p className="text-[12px] font-medium tracking-wide text-muted">{label}</p>
        <span className={cn("flex h-9 w-9 items-center justify-center rounded-xl", KPI_TONE_CLASS[tone])}>
          <Icon aria-hidden className="h-[17px] w-[17px]" />
        </span>
      </div>
      <div className="relative mt-3 flex items-baseline gap-1.5">
        <span className="text-[30px] font-semibold leading-none tracking-tight text-ink tabular-nums">
          {value}
        </span>
        {unit ? <span className="text-[13px] font-medium text-muted">{unit}</span> : null}
      </div>
      {sub ? <div className="relative mt-2.5 text-[11.5px] leading-5 text-muted">{sub}</div> : null}
      {footer ? <div className="relative mt-3">{footer}</div> : null}
    </Card>
  );
}

/** 无权限查看某数据域时的占位卡（避免把"无权限"误显示为 0/空）。 */
function NoAccessCard({
  title,
  subtitle,
  icon: Icon,
  permission,
  description,
  className,
}: {
  title: string;
  subtitle?: string;
  icon: LucideIcon;
  permission: string;
  description: string;
  className?: string;
}) {
  return (
    <Card className={className}>
      <CardHeader title={title} subtitle={subtitle} icon={<Icon aria-hidden className="h-4 w-4" />} />
      <CardContent className="pt-4">
        <EmptyState
          compact
          icon={Lock}
          title={`无权限查看（需 ${permission}）`}
          description={description}
        />
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Chart helpers                                                               */
/* -------------------------------------------------------------------------- */

const DEVICE_TONE: Record<DeviceAvailability, Tone> = {
  AVAILABLE: "success",
  OCCUPIED: "brand",
  MAINTENANCE: "warning",
  DISABLED: "neutral",
};

const STATUS_BAR_TONE: Record<string, Tone> = {
  DRAFT: "neutral",
  PENDING: "warning",
  SCHEDULED: "info",
  RUNNING: "brand",
  INTERRUPTED: "danger",
  CANCELLING: "warning",
  COMPLETED: "success",
  CANCELLED: "neutral",
  FAILED: "danger",
};

/* -------------------------------------------------------------------------- */
/* Skeleton                                                                    */
/* -------------------------------------------------------------------------- */

function DashboardSkeleton() {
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
        <div className="rounded-card border border-line bg-surface p-5 shadow-card lg:col-span-7">
          <Skeleton className="h-4 w-28" />
          <div className="mt-6 space-y-3.5">
            {Array.from({ length: 7 }).map((_, index) => (
              <div key={index} className="flex items-center gap-3">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-3.5 flex-1" style={{ width: `${82 - index * 9}%` }} />
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-card border border-line bg-surface p-5 shadow-card lg:col-span-5">
          <Skeleton className="h-4 w-28" />
          <div className="mt-6 flex items-center justify-center">
            <Skeleton className="h-40 w-40 rounded-full" />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-4" />
            ))}
          </div>
        </div>
      </div>
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="rounded-card border border-line bg-surface p-5 shadow-card lg:col-span-8">
          <Skeleton className="h-4 w-24" />
          <div className="mt-5 space-y-4">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-9" />
            ))}
          </div>
        </div>
        <div className="rounded-card border border-line bg-surface p-5 shadow-card lg:col-span-4">
          <Skeleton className="h-4 w-24" />
          <div className="mt-5 space-y-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-12" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function DashboardPage() {
  const { user, hasPermission } = useSession();
  const canCreate = hasPermission("experiment:create");
  const canReadAlerts = hasPermission("alerts:read");
  const canReadVirtual = hasPermission("virtual:read");
  // 仅 EXPERIMENTER（R1）按本人统计：无 alerts:read 且无 virtual:read；其余角色为单项目全量（按权限收敛）
  const selfScoped = !canReadAlerts && !canReadVirtual;

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ["dashboard", "summary"],
    queryFn: () => api.dashboard.summary(),
  });

  const greeting = greetingFor(new Date());

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Overview · 运行总览"
        title={
          <span suppressHydrationWarning>
            {greeting}，{user.displayName}
          </span>
        }
        description={
          selfScoped
            ? "以下为你本人实验申请的进度与待办事项。数据按当前账号权限范围汇总；无权限的数据域不会展示。"
            : canReadAlerts
              ? "以下为实验室当前运行态势与待办事项。数据按当前账号权限范围汇总；告警与异常请及时核实处理。"
              : "以下为实验室当前运行态势与待办事项。数据按当前账号权限范围汇总；无权限的数据域不会展示。"
        }
        actions={
          <>
            <Button
              variant="secondary"
              size="md"
              onClick={() => void refetch()}
              loading={isFetching && !isLoading}
              aria-label="刷新概览数据"
            >
              {!(isFetching && !isLoading) ? <RefreshCw aria-hidden className="h-4 w-4" /> : null}
              刷新
            </Button>
            {canCreate ? (
              <Link href="/experiments/new" className={buttonVariants({ variant: "primary", size: "md" })}>
                <Plus aria-hidden className="h-4 w-4" />
                新建实验
              </Link>
            ) : null}
          </>
        }
      />

      {isLoading ? (
        <DashboardSkeleton />
      ) : isError ? (
        <ErrorState
          title="概览数据加载失败"
          message={getErrorMessage(error, "暂时无法获取运行概览，请稍后重试。")}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : data ? (
        <DashboardContent data={data} canCreate={canCreate} />
      ) : (
        <EmptyState title="暂无概览数据" description="后端尚未返回汇总数据，请稍后刷新重试。" />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Content                                                                     */
/* -------------------------------------------------------------------------- */

function DashboardContent({
  data,
  canCreate,
}: {
  data: DashboardSummaryDTO;
  canCreate: boolean;
}) {
  const { hasPermission } = useSession();
  const canReadExperiments = hasPermission("experiment:read");
  const canReadDevices = hasPermission("device:read");
  const canReadAlerts = hasPermission("alerts:read");
  const canReadVirtual = hasPermission("virtual:read");
  const canReadTemplates = hasPermission("template:read");
  // 仅 EXPERIMENTER（R1）按本人统计：无 alerts:read 且无 virtual:read；RESEARCHER 仍为项目全量视图
  const selfScoped = !canReadAlerts && !canReadVirtual;
  // 右侧栏仅在有告警或虚拟评测查看权限时展示；否则最近实验铺满整行
  const showSide = canReadAlerts || canReadVirtual;

  const { stats, applicationsByStatus, devicesByStatus, recentApplications, openAlerts, runningBatches } = data;

  const onlinePercent = stats.devicesTotal > 0 ? Math.round((stats.devicesOnline / stats.devicesTotal) * 100) : 0;

  const statusChartData = EXPERIMENT_STATUSES.map((status) => ({
    status,
    label: EXPERIMENT_STATUS_META[status].label,
    count: applicationsByStatus?.[status] ?? 0,
    fill: TONE_HEX[STATUS_BAR_TONE[status] ?? "neutral"],
  }));

  const deviceChartData = DEVICE_AVAILABILITY_STATUSES.map((status) => ({
    status,
    label: DEVICE_AVAILABILITY_META[status].label,
    value: devicesByStatus?.[status] ?? 0,
    fill: TONE_HEX[DEVICE_TONE[status]],
  }));

  const totalAlerts = openAlerts.length;

  return (
    <div className="space-y-5">
      {/* KPI（按权限收敛：无权限的数据域显示“—”与说明，不显示易误解的 0） */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {canReadExperiments ? (
          <KpiCard
            label={selfScoped ? "我的进行中实验" : "进行中实验"}
            value={stats.applicationsActive}
            unit="项"
            icon={FlaskConical}
            tone="brand"
            sub={
              <span>
                {selfScoped ? "我的申请" : "全部申请"}{" "}
                <span className="font-medium text-ink-soft tabular-nums">{stats.applicationsTotal}</span> 项
                {canReadTemplates ? (
                  <>
                    <span className="mx-1.5 text-line-strong">·</span>
                    已发布流程模板{" "}
                    <span className="font-medium text-ink-soft tabular-nums">{stats.publishedTemplates}</span> 个
                  </>
                ) : null}
              </span>
            }
            footer={
              <Link
                href="/experiments?status=RUNNING"
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand transition hover:text-brand-strong"
              >
                查看实验管理
                <ArrowUpRight aria-hidden className="h-3 w-3" />
              </Link>
            }
          />
        ) : (
          <KpiCard
            label="进行中实验"
            value="—"
            icon={FlaskConical}
            tone="neutral"
            sub="无 experiment:read 权限，不展示实验统计"
          />
        )}

        {canReadDevices ? (
          <KpiCard
            label="设备在线"
            value={
              <>
                {stats.devicesOnline}
                <span className="text-lg font-medium text-muted-soft"> / {stats.devicesTotal}</span>
              </>
            }
            unit="台"
            icon={Cpu}
            tone="success"
            sub={
              <span className="inline-flex items-center gap-1.5">
                <Wrench aria-hidden className="h-3 w-3 text-amber" />
                维护中 <span className="font-medium text-ink-soft tabular-nums">{stats.devicesInMaintenance}</span> 台
                <span className="mx-1 text-line-strong">·</span>
                在线率 {stats.devicesTotal > 0 ? `${onlinePercent}%` : "—"}
              </span>
            }
            footer={
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#edf1ee]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#34a97b] to-[#0f766e] transition-[width] duration-500"
                  style={{ width: `${Math.min(100, onlinePercent)}%` }}
                />
              </div>
            }
          />
        ) : (
          <KpiCard
            label="设备在线"
            value="—"
            icon={Cpu}
            tone="neutral"
            sub="无 device:read 权限，不展示设备数据"
          />
        )}

        {canReadAlerts ? (
          <KpiCard
            label="待处理告警"
            value={stats.openAlerts}
            unit="条"
            icon={BellRing}
            tone={stats.openAlerts > 0 ? "warning" : "neutral"}
            sub={
              stats.openAlerts > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-amber-strong">
                  <CircleAlert aria-hidden className="h-3 w-3" />
                  待处理 / 处理中告警，请及时核实
                </span>
              ) : (
                <span>当前无待处理 / 处理中告警</span>
              )
            }
            footer={
              <Link
                href="/operations?tab=alerts"
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand transition hover:text-brand-strong"
              >
                前往告警台账
                <ArrowUpRight aria-hidden className="h-3 w-3" />
              </Link>
            }
          />
        ) : (
          <KpiCard
            label="待处理告警"
            value="—"
            icon={BellRing}
            tone="neutral"
            sub="无 alerts:read 权限，不展示告警数据"
          />
        )}

        {canReadVirtual ? (
          <KpiCard
            label="运行中批次"
            value={stats.runningBatches}
            unit="个"
            icon={Boxes}
            tone="violet"
            sub="虚拟评测运行中 / 排队中批次，与实机执行隔离"
            footer={
              <Link
                href="/virtual"
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand transition hover:text-brand-strong"
              >
                查看虚拟评测
                <ArrowUpRight aria-hidden className="h-3 w-3" />
              </Link>
            }
          />
        ) : (
          <KpiCard
            label="运行中批次"
            value="—"
            icon={Boxes}
            tone="neutral"
            sub="无 virtual:read 权限，不展示虚拟评测数据"
          />
        )}
      </div>

      {/* Charts（按权限显示；无权限用占位卡说明，不渲染空图表） */}
      <div className="grid gap-5 lg:grid-cols-12">
        {canReadExperiments ? (
        <Card className="lg:col-span-7">
          <CardHeader
            title="实验状态分布"
            subtitle={
              selfScoped
                ? `你本人实验申请按状态汇总，共 ${stats.applicationsTotal} 项`
                : `全部实验申请按状态汇总，共 ${stats.applicationsTotal} 项`
            }
            icon={<FlaskConical aria-hidden className="h-4 w-4" />}
            action={
              <Link
                href="/experiments"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand transition hover:text-brand-strong"
              >
                实验列表
                <ChevronRight aria-hidden className="h-3.5 w-3.5" />
              </Link>
            }
          />
          <CardContent className="pt-4">
            <div className="h-[304px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={statusChartData}
                  layout="vertical"
                  margin={{ top: 2, right: 40, bottom: 2, left: 0 }}
                  barCategoryGap={9}
                >
                  <CartesianGrid horizontal={false} stroke="#eef1ee" />
                  <XAxis type="number" hide domain={[0, "dataMax + 1"]} />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={80}
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "#58665f", fontSize: 11.5, fontWeight: 500 }}
                  />
                  <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={13} isAnimationActive>
                    {statusChartData.map((entry) => (
                      <Cell key={entry.status} fill={entry.fill} />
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
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line/70 pt-3 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand" />
                进行中 {applicationsByStatus?.RUNNING ?? 0}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#d38a26]" />
                  待排期 {applicationsByStatus?.PENDING ?? 0}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#d0483c]" />
                中断待核对 {applicationsByStatus?.INTERRUPTED ?? 0}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#2f9e6a]" />
                已完成 {applicationsByStatus?.COMPLETED ?? 0}
              </span>
            </div>
          </CardContent>
        </Card>
        ) : (
          <NoAccessCard
            className="lg:col-span-7"
            title="实验状态分布"
            icon={FlaskConical}
            permission="experiment:read"
            description="当前账号无实验查看权限，不展示实验状态分布。"
          />
        )}

        {canReadDevices ? (
        <Card className="lg:col-span-5">
          <CardHeader
            title="设备状态分布"
            subtitle={`按可用状态汇总 · 共 ${stats.devicesTotal} 台`}
            icon={<Cpu aria-hidden className="h-4 w-4" />}
            action={
              <Link
                href="/devices"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand transition hover:text-brand-strong"
              >
                设备台账
                <ChevronRight aria-hidden className="h-3.5 w-3.5" />
              </Link>
            }
          />
          <CardContent className="pt-4">
            <div className="relative mx-auto h-[204px] w-full max-w-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={deviceChartData}
                    dataKey="value"
                    nameKey="label"
                    innerRadius="64%"
                    outerRadius="88%"
                    paddingAngle={2.5}
                    stroke="none"
                    startAngle={90}
                    endAngle={-270}
                  >
                    {deviceChartData.map((entry) => (
                      <Cell key={entry.status} fill={entry.fill} />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-[26px] font-semibold leading-none text-ink tabular-nums">
                  {stats.devicesTotal}
                </span>
                <span className="mt-1 text-[11px] text-muted">设备总数</span>
                <span className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-muted-soft">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#2f9e6a]" />
                  在线 {stats.devicesOnline}
                </span>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2.5">
              {deviceChartData.map((entry) => {
                const style = deviceAvailabilityStyle(entry.status);
                return (
                  <div
                    key={entry.status}
                    className="flex items-center justify-between gap-2 rounded-xl border border-line/80 bg-surface-soft/70 px-3 py-2"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2 text-[12px] text-ink-soft">
                      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: entry.fill }} />
                      <span className="truncate">{style.label}</span>
                    </span>
                    <span className="text-[13px] font-semibold text-ink tabular-nums">{entry.value}</span>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
        ) : (
          <NoAccessCard
            className="lg:col-span-5"
            title="设备状态分布"
            icon={Cpu}
            permission="device:read"
            description="当前账号无设备查看权限，不展示设备状态分布。"
          />
        )}
      </div>

      {/* Recent experiments + alerts（无告警/虚拟权限时右侧栏不渲染，最近实验铺满） */}
      <div className="grid gap-5 lg:grid-cols-12">
        {canReadExperiments ? (
        <Card className={cn("overflow-hidden", showSide ? "lg:col-span-8" : "lg:col-span-12")}>
          <CardHeader
            title="最近实验"
            subtitle={selfScoped ? "你本人最新提交或更新的实验申请" : "最新提交或更新的实验申请"}
            icon={<FlaskConical aria-hidden className="h-4 w-4" />}
            action={
              <Link
                href="/experiments"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand transition hover:text-brand-strong"
              >
                全部实验
                <ChevronRight aria-hidden className="h-3.5 w-3.5" />
              </Link>
            }
          />
          {recentApplications.length === 0 ? (
            <CardContent>
              <EmptyState
                compact
                title="暂无实验申请"
                description="提交第一项实验申请后，这里会显示最新动态。"
                action={
                  canCreate ? (
                    <Link href="/experiments/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
                      <Plus aria-hidden className="h-3.5 w-3.5" />
                      新建实验
                    </Link>
                  ) : undefined
                }
              />
            </CardContent>
          ) : (
            <Table className="min-w-[600px] [&_td]:px-1.5 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th]:px-1.5 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
              <THead>
                <TR>
                  <TH>编号</TH>
                  <TH>实验名称</TH>
                  <TH>实验区</TH>
                  <TH>状态</TH>
                  <TH>时间</TH>
                  <TH className="text-right">操作</TH>
                </TR>
              </THead>
              <TBody>
                {recentApplications.map((application) => (
                  <TR key={application.id} className="hover:bg-surface-soft/70">
                    <TD className="whitespace-nowrap font-mono text-[10.5px] text-muted">{application.code}</TD>
                    <TD className="max-w-[220px]">
                      <Link
                        href={`/experiments/${application.id}`}
                        className="line-clamp-1 font-medium text-ink transition hover:text-brand"
                        title={application.name}
                      >
                        {application.name}
                      </Link>
                      <span className="mt-0.5 line-clamp-1 text-[11px] text-muted">
                        {application.template.name} · {application.algorithmVersion.name} {application.algorithmVersion.version}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap text-[12px] text-muted">{application.labArea.name}</TD>
                    <TD>
                      <StatusBadge
                        status={experimentStatusStyle(application.status)}
                        pulse={application.status === "RUNNING"}
                      />
                    </TD>
                    <TD className="whitespace-nowrap text-[12px] text-muted" title={formatDateTime(application.createdAt, "full")}>
                      {formatRelative(application.createdAt)}
                    </TD>
                    <TD className="text-right">
                      <Link
                        href={`/experiments/${application.id}`}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium text-brand transition hover:bg-brand-tint"
                      >
                        查看
                        <ChevronRight aria-hidden className="h-3.5 w-3.5" />
                      </Link>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        ) : (
          <NoAccessCard
            className={cn(showSide ? "lg:col-span-8" : "lg:col-span-12")}
            title="最近实验"
            icon={FlaskConical}
            permission="experiment:read"
            description="当前账号无实验查看权限，不展示最近实验。"
          />
        )}

        {showSide ? (
        <div className="space-y-5 lg:col-span-4">
          {/* Open alerts */}
          {canReadAlerts ? (
          <Card>
            <CardHeader
              title="待处理告警"
              subtitle={
                totalAlerts > 0 ? `共 ${totalAlerts} 条待处理 / 处理中告警` : "当前无待处理告警"
              }
              icon={<BellRing aria-hidden className="h-4 w-4" />}
              action={
                <Link
                  href="/operations?tab=alerts"
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand transition hover:text-brand-strong"
                >
                  告警台账
                  <ChevronRight aria-hidden className="h-3.5 w-3.5" />
                </Link>
              }
            />
            <CardContent className="p-3">
              {openAlerts.length === 0 ? (
                <EmptyState
                  compact
                  icon={ShieldCheck}
                  title="当前无待处理告警"
                  description="设备心跳与运行状态正常，可继续关注实验进展。"
                />
              ) : (
                <ul className="space-y-1">
                  {openAlerts.slice(0, 5).map((alert) => {
                    const levelStyle = alertLevelStyle(alert.level);
                    const statusStyle = alertStatusStyle(alert.status);
                    return (
                      <li key={alert.id}>
                        <Link
                          href="/operations?tab=alerts"
                          className="group flex items-start gap-3 rounded-xl px-2.5 py-2.5 transition hover:bg-surface-soft"
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "mt-1 h-2 w-2 shrink-0 rounded-full ring-2 ring-white",
                              levelStyle.tone === "danger"
                                ? "bg-[#d0483c]"
                                : levelStyle.tone === "warning"
                                  ? "bg-[#d38a26]"
                                  : "bg-[#3b7bc4]",
                            )}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-start justify-between gap-2">
                              <span className="line-clamp-1 text-[12.5px] font-medium text-ink group-hover:text-brand">
                                {alert.title}
                              </span>
                              <Badge tone={statusStyle.tone} className="shrink-0">
                                {statusStyle.label}
                              </Badge>
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                              <Badge tone={levelStyle.tone} dot className="px-1.5 py-0 text-[10px]">
                                {levelStyle.label}
                              </Badge>
                              {alert.deviceName ? <span>{alert.deviceName}</span> : null}
                              {alert.applicationCode ? (
                                <span className="font-mono text-[10.5px]">{alert.applicationCode}</span>
                              ) : null}
                              <span className="ml-auto shrink-0 tabular-nums">{formatRelative(alert.createdAt)}</span>
                            </span>
                          </span>
                          <ChevronRight
                            aria-hidden
                            className="mt-1 h-3.5 w-3.5 shrink-0 text-line-strong transition group-hover:text-brand"
                          />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
              {totalAlerts > 5 ? (
                <div className="border-t border-line/70 px-2.5 pb-1 pt-2.5">
                  <Link
                    href="/operations?tab=alerts"
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand transition hover:text-brand-strong"
                  >
                    查看全部 {totalAlerts} 条告警
                    <ArrowUpRight aria-hidden className="h-3 w-3" />
                  </Link>
                </div>
              ) : null}
            </CardContent>
          </Card>
          ) : null}

          {/* Running batches */}
          {canReadVirtual ? (
          <Card>
            <CardHeader
              title="运行中批次"
              subtitle="虚拟评测运行中 / 排队中 · 与实机隔离"
              icon={<Boxes aria-hidden className="h-4 w-4" />}
              action={
                <Link
                  href="/virtual"
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand transition hover:text-brand-strong"
                >
                  虚拟评测
                  <ChevronRight aria-hidden className="h-3.5 w-3.5" />
                </Link>
              }
            />
            <CardContent className="p-3">
              {runningBatches.length === 0 ? (
                <EmptyState
                  compact
                  icon={Boxes}
                  title="当前无运行中批次"
                  description="批量评测启动后，会在此显示执行进度。"
                />
              ) : (
                <ul className="space-y-1">
                  {runningBatches.map((batch) => {
                    const rate = batch.successRate;
                    const bStyle = virtualBatchStatusStyle(batch.status);
                    const barWidth =
                      rate ?? (batch.status === "RUNNING" ? 35 : batch.status === "QUEUED" ? 0 : 100);
                    return (
                      <li key={batch.id}>
                        <Link
                          href={`/virtual?batch=${batch.id}`}
                          className="group block rounded-xl px-2.5 py-2.5 transition hover:bg-surface-soft"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[10.5px] text-muted">{batch.batchNo}</span>
                            <StatusBadge
                              status={bStyle}
                              pulse={batch.status === "RUNNING"}
                              showDescription={false}
                              className="shrink-0 px-2 py-0 text-[10px]"
                            />
                          </div>
                          <p className="mt-1 line-clamp-1 text-[12.5px] font-medium text-ink group-hover:text-brand">
                            {batch.name}
                          </p>
                          <div className="mt-2 flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#edf1ee]">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-[#34a97b] to-[#0f766e]"
                                style={{ width: `${Math.min(100, Math.max(0, barWidth))}%` }}
                              />
                            </div>
                            <span className="shrink-0 text-[10.5px] text-muted tabular-nums">
                              {batch.totalRuns > 0
                                ? `${batch.succeededRuns}/${batch.totalRuns}${rate !== null ? ` · ${formatPercent(rate)}` : ""}`
                                : "等待执行"}
                            </span>
                          </div>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
          ) : null}
        </div>
        ) : null}
      </div>

      <p className="flex items-start gap-1.5 text-[11px] leading-5 text-muted-soft">
        <ShieldCheck aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand/50" />
        安全边界：现场急停、防护与安全联锁由甲方现场控制系统执行；平台仅负责实验安排、派发/停止派发、记录现场反馈并提示核实。
      </p>
    </div>
  );
}
