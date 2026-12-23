"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Boxes,
  Clock,
  Cpu,
  Crosshair,
  Gauge,
  History,
  Loader2,
  Map as MapIcon,
  MapPin,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import { SAFETY_BOUNDARY_NOTICE } from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import {
  capabilityLabel,
  deviceAvailabilityStyle,
  deviceConnectivityStyle,
  deviceTypeMeta,
} from "@/lib/status";
import { DeviceTypeGlyph } from "@/lib/device-icons";
import { useSession } from "@/components/session-provider";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { TWIN_LEGEND, TwinMapSvg } from "@/components/twin/twin-map-svg";

const REFRESH_INTERVAL = 15_000;

/* -------------------------------------------------------------------------- */
/* 图例                                                                        */
/* -------------------------------------------------------------------------- */

function LegendDot({
  color,
  label,
  ring = false,
}: {
  color: string;
  label: string;
  ring?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        aria-hidden
        className={cn("h-2.5 w-2.5 rounded-full", ring ? "border-2 bg-transparent" : "")}
        style={ring ? { borderColor: color } : { backgroundColor: color }}
      />
      {label}
    </span>
  );
}

function MapLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.07] px-4 py-3 text-[10.5px] text-white/45 sm:px-5">
      <span className="font-medium uppercase tracking-[0.14em] text-white/30">设备</span>
      {TWIN_LEGEND.deviceStatus.map((item) => (
        <LegendDot key={item.label} color={item.color} label={item.label} ring />
      ))}
      <span aria-hidden className="h-3 w-px bg-white/10" />
      <span className="font-medium uppercase tracking-[0.14em] text-white/30">连接</span>
      {TWIN_LEGEND.connectivity.map((item) => (
        <LegendDot key={item.label} color={item.color} label={item.label} />
      ))}
      <span aria-hidden className="h-3 w-px bg-white/10" />
      <span className="font-medium uppercase tracking-[0.14em] text-white/30">工位 / 共享区</span>
      {TWIN_LEGEND.resource.map((item) => (
        <LegendDot key={item.label} color={item.color} label={item.label} />
      ))}
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          aria-hidden
          className="h-2.5 w-2.5 rounded-[3px] border"
          style={{
            borderColor: "#f0b34a",
            backgroundImage:
              "repeating-linear-gradient(45deg, rgba(240,179,74,0.85) 0 2px, transparent 2px 4px)",
          }}
        />
        HELD 保留斜纹
      </span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 模式切换                                                                    */
/* -------------------------------------------------------------------------- */

function ModeSwitch() {
  const disabledMode =
    "inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-muted-soft transition-colors";
  const p2 = "rounded bg-surface-soft px-1 py-px font-mono text-[9px] font-semibold text-muted-soft ring-1 ring-inset ring-line";
  return (
    <div
      role="group"
      aria-label="地图模式"
      className="inline-flex items-center gap-1 rounded-xl border border-line bg-surface p-1 shadow-[0_1px_2px_rgba(16,32,27,0.04)]"
    >
      <span
        aria-current="true"
        className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-2.5 py-1.5 text-[11px] font-medium text-white shadow-[0_6px_14px_-8px_rgba(16,32,27,0.6)]"
      >
        <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#4fd1c0]" />
        资源实况 · 15s
      </span>
      <button type="button" disabled title="历史回看为 P2 能力，暂未开放" className={disabledMode}>
        <History aria-hidden className="h-3 w-3" />
        历史回看
        <span className={p2}>P2</span>
      </button>
      <button type="button" disabled title="虚拟映射为 P2 能力，暂未开放" className={disabledMode}>
        <Boxes aria-hidden className="h-3 w-3" />
        虚拟映射
        <span className={p2}>P2</span>
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 小卡                                                                        */
/* -------------------------------------------------------------------------- */

function Metric({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: React.ReactNode;
  hint: React.ReactNode;
  tone?: "default" | "alert" | "good";
}) {
  return (
    <div
      className={cn(
        "rounded-xl border px-3.5 py-3",
        tone === "alert"
          ? "border-amber/25 bg-amber-soft/50"
          : tone === "good"
            ? "border-success/20 bg-success-soft/40"
            : "border-line/80 bg-surface-soft/60",
      )}
    >
      <p className="text-[10.5px] font-medium tracking-wide text-muted">{label}</p>
      <p
        className={cn(
          "mt-1.5 text-[22px] font-semibold leading-none tracking-tight tabular-nums",
          tone === "alert" ? "text-amber-strong" : "text-ink",
        )}
      >
        {value}
      </p>
      <p className="mt-2 text-[10.5px] leading-4 text-muted">{hint}</p>
    </div>
  );
}

function DeviceDetailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5 text-[12px]">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right font-medium leading-5 text-ink-soft">{children}</dd>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 骨架                                                                        */
/* -------------------------------------------------------------------------- */

function TwinLoadingSkeleton() {
  return (
    <div className="space-y-5">
      <div className="rounded-card border border-line bg-surface p-4 shadow-card">
        <div className="flex gap-2">
          <Skeleton className="h-8 w-20 rounded-full" />
          <Skeleton className="h-8 w-24 rounded-full" />
          <Skeleton className="h-8 w-24 rounded-full" />
        </div>
      </div>
      <div className="grid gap-5 xl:grid-cols-12">
        <div className="xl:col-span-8">
          <div className="overflow-hidden rounded-card border border-line bg-sidebar shadow-card">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
              <Skeleton className="h-4 w-36 bg-white/10" />
              <Skeleton className="h-6 w-28 rounded-full bg-white/10" />
            </div>
            <div className="flex aspect-[1000/620] w-full items-center justify-center bg-lab-grid-dark">
              <Loader2 aria-hidden className="h-5 w-5 animate-spin text-[#63dbc9]" />
            </div>
          </div>
        </div>
        <div className="space-y-5 xl:col-span-4">
          {Array.from({ length: 2 }).map((_, index) => (
            <div key={index} className="rounded-card border border-line bg-surface p-5 shadow-card">
              <Skeleton className="h-4 w-28" />
              <div className="mt-4 grid grid-cols-2 gap-2.5">
                {Array.from({ length: 4 }).map((__, row) => (
                  <Skeleton key={row} className="h-20 rounded-xl" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function MapLoading() {
  return (
    <div className="flex aspect-[1000/620] w-full flex-col items-center justify-center gap-2.5 bg-[#0b1714]">
      <Loader2 aria-hidden className="h-5 w-5 animate-spin text-[#63dbc9]" />
      <span className="text-[11.5px] text-white/50">正在加载实时孪生布局…</span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function TwinPage() {
  const { hasPermission } = useSession();
  const canReadDevices = hasPermission("device:read");
  const [labAreaId, setLabAreaId] = useState<string>("");
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 5 * 60_000,
    enabled: canReadDevices,
  });

  const labAreas = lookupsQuery.data?.labAreas ?? [];
  const activeAreaId = labAreaId || labAreas[0]?.id || "";

  const twinQuery = useQuery({
    queryKey: ["twin", activeAreaId],
    queryFn: () => api.twinMap.get(activeAreaId),
    enabled: canReadDevices && Boolean(activeAreaId),
    refetchInterval: REFRESH_INTERVAL,
    refetchIntervalInBackground: false,
  });

  const data = twinQuery.data;
  const devices = data?.devices ?? [];
  const stations = data?.stations ?? [];
  const sharedRegions = data?.sharedRegions ?? [];

  const selectedDevice = devices.find((device) => device.id === selectedDeviceId) ?? null;

  const onlineCount = devices.filter((device) => device.connectivity === "ONLINE").length;
  const lostCount = devices.filter((device) => device.connectivity === "LOST").length;
  const offlineCount = devices.filter((device) => device.connectivity === "OFFLINE").length;
  const maintenanceCount = devices.filter((device) => device.status === "MAINTENANCE").length;
  const busyStations = stations.filter(
    (station) => station.status === "OCCUPIED" || station.status === "HELD",
  ).length;
  const heldStations = stations.filter((station) => station.status === "HELD").length;
  const busyRegions = sharedRegions.filter(
    (region) => region.status === "OCCUPIED" || region.status === "HELD",
  ).length;
  const heldRegions = sharedRegions.filter((region) => region.status === "HELD").length;
  const heldTotal = heldStations + heldRegions;
  const anomalyCount = lostCount + heldTotal;

  function handleSelectArea(id: string) {
    if (id === activeAreaId) return;
    setLabAreaId(id);
    setSelectedDeviceId(null);
  }

  const refreshing = twinQuery.isFetching && !twinQuery.isLoading;
  const updatedAtLabel =
    twinQuery.dataUpdatedAt > 0 ? formatDateTime(new Date(twinQuery.dataUpdatedAt), "timeSeconds") : "—";

  if (!canReadDevices) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Twin Map · 实验区实时孪生"
          title="数字孪生"
          icon={<MapIcon aria-hidden className="h-5 w-5" />}
          description="以 2D 布局呈现实验区设备、工位与共享区域的实时状态。"
        />
        <PermissionDenied
          title="当前账号无权查看数字孪生地图"
          description="查看实验区孪生布局需要 device:read 权限；当前角色不包含设备/孪生查看范围。如需查看，请联系平台管理员或实验运营负责人调整角色。"
          required={["device:read"]}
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

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Twin Map · 实验区实时孪生"
        title="数字孪生"
        icon={<MapIcon aria-hidden className="h-5 w-5" />}
        description="以 2D 布局呈现实验区设备、工位与共享区域的实时状态；每 15 秒自动刷新，选中设备可查看能力、连接状态与当前实验。"
        actions={
          <>
            <Link
              href="/twin/screen"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-ink px-3.5 text-[12px] font-medium text-white shadow-[0_8px_18px_-10px_rgba(16,32,27,0.6)] transition hover:bg-ink/90"
            >
              调度仿真大屏
              <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
            </Link>
            <ModeSwitch />
            <Button
              variant="secondary"
              size="md"
              onClick={() => void twinQuery.refetch()}
              loading={refreshing}
              disabled={!activeAreaId || twinQuery.isLoading}
              aria-label="刷新孪生地图"
            >
              {!refreshing ? <RefreshCw aria-hidden className="h-4 w-4" /> : null}
              刷新
            </Button>
          </>
        }
      />

      {lookupsQuery.isLoading ? (
        <TwinLoadingSkeleton />
      ) : lookupsQuery.isError ? (
        <ErrorState
          title="实验区列表加载失败"
          message={getErrorMessage(lookupsQuery.error, "暂时无法获取实验区信息，请稍后重试。")}
          onRetry={() => void lookupsQuery.refetch()}
          retrying={lookupsQuery.isFetching}
        />
      ) : labAreas.length === 0 ? (
        <EmptyState
          icon={MapIcon}
          title="暂无可用实验区"
          description="请先由管理员配置实验区与地图布局，再查看数字孪生地图。"
        />
      ) : (
        <>
          {/* 实验区切换 */}
          <Card className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex shrink-0 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                <MapPin aria-hidden className="h-3.5 w-3.5 text-brand" />
                实验区
              </span>
              <div className="-mx-1 flex max-w-full gap-1.5 overflow-x-auto px-1 py-0.5">
                {labAreas.map((area) => {
                  const active = area.id === activeAreaId;
                  return (
                    <button
                      key={area.id}
                      type="button"
                      onClick={() => handleSelectArea(area.id)}
                      aria-pressed={active}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                        active
                          ? "border-ink bg-ink text-white shadow-[0_8px_18px_-10px_rgba(16,32,27,0.6)]"
                          : "border-line bg-surface text-ink-soft hover:border-line-strong hover:bg-surface-soft",
                      )}
                    >
                      {area.name}
                      <span
                        className={cn(
                          "font-mono text-[9.5px]",
                          active ? "text-white/55" : "text-muted-soft",
                        )}
                      >
                        {area.code}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
              {data ? (
                <>
                  <span>
                    服务端时间{" "}
                    <span className="font-mono tabular-nums text-ink-soft">
                      {formatDateTime(data.serverTime, "timeSeconds")}
                    </span>
                  </span>
                  <span aria-hidden className="text-line-strong">·</span>
                  <span>
                    {devices.length} 台设备 · {stations.length} 个工位 · {sharedRegions.length} 个共享区
                  </span>
                </>
              ) : (
                <span className="text-muted-soft">正在加载布局信息…</span>
              )}
            </div>
          </Card>

          <div className="grid gap-5 xl:grid-cols-12">
            {/* Map */}
            <Card className="overflow-hidden border-sidebar/30 bg-sidebar xl:col-span-8">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3.5 sm:px-5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#63dbc9] ring-1 ring-inset ring-white/10">
                    <MapPin aria-hidden className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[13px] font-semibold text-white">
                      <span className="truncate">
                        {data?.labArea.name ?? "实验区"} · 实时孪生
                      </span>
                      <span className="rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono text-[9.5px] font-normal text-white/50">
                        {data?.labArea.code ?? "—"}
                      </span>
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-white/40">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden
                          className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#4fd1c0]"
                        />
                        {refreshing ? "正在同步…" : "每 15 秒自动刷新"}
                      </span>
                      <span aria-hidden>·</span>
                      <span>布局 {data?.layout.version ?? "—"}</span>
                      <span aria-hidden>·</span>
                      <span>
                        布局更新 {data ? formatDateTime(data.layout.updatedAt, "short") : "—"}
                      </span>
                    </p>
                  </div>
                </div>
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] text-white/55"
                  title="最近一次成功同步时间"
                >
                  <Clock aria-hidden className="h-3 w-3" />
                  最近同步 {updatedAtLabel}
                </span>
              </div>

              {twinQuery.isLoading ? (
                <MapLoading />
              ) : twinQuery.isError ? (
                <div className="p-5">
                  <ErrorState
                    compact
                    title="孪生地图加载失败"
                    message={getErrorMessage(twinQuery.error, "暂时无法获取实验区布局，请稍后重试。")}
                    onRetry={() => void twinQuery.refetch()}
                    retrying={twinQuery.isFetching}
                  />
                </div>
              ) : data ? (
                <TwinMapSvg
                  data={data}
                  selectedDeviceId={selectedDeviceId}
                  onSelectDevice={setSelectedDeviceId}
                />
              ) : (
                <MapLoading />
              )}

              {data && !twinQuery.isError ? <MapLegend /> : null}
            </Card>

            {/* Side panel */}
            <div className="space-y-5 xl:col-span-4">
              {/* Overview */}
              <Card>
                <CardHeader
                  title="实验区概览"
                  subtitle="设备、工位与异常关注项"
                  icon={<Gauge aria-hidden className="h-4 w-4" />}
                />
                <CardContent className="pt-4">
                  {twinQuery.isLoading ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      {Array.from({ length: 4 }).map((_, index) => (
                        <Skeleton key={index} className="h-[92px] rounded-xl" />
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2.5">
                      <Metric
                        label="设备总数"
                        value={devices.length}
                        hint={`在线 ${onlineCount} · 离线 ${offlineCount} · 失联 ${lostCount}`}
                        tone={lostCount > 0 ? "alert" : "default"}
                      />
                      <Metric
                        label="工位"
                        value={stations.length}
                        hint={`占用/保留 ${busyStations} · 保留 ${heldStations}`}
                        tone={heldStations > 0 ? "alert" : "default"}
                      />
                      <Metric
                        label="共享区域"
                        value={sharedRegions.length}
                        hint={`占用/保留 ${busyRegions} · 保留 ${heldRegions}`}
                        tone={heldRegions > 0 ? "alert" : "default"}
                      />
                      <Metric
                        label="异常关注"
                        value={anomalyCount}
                        hint={`失联 ${lostCount} · 保留 ${heldTotal}${maintenanceCount > 0 ? ` · 维护 ${maintenanceCount}` : ""}`}
                        tone={anomalyCount > 0 ? "alert" : "good"}
                      />
                    </div>
                  )}
                  <p className="mt-3 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-muted-soft">
                    <WifiOff aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
                    失联设备停止新派发并保留占用；HELD 工位/共享区在核实前保持保留，不会自动重派。
                  </p>
                </CardContent>
              </Card>

              {/* Device list */}
              <Card>
                <CardHeader
                  title="设备列表"
                  subtitle={
                    devices.length > 0
                      ? `共 ${devices.length} 台 · 点击选中并联动地图`
                      : "当前实验区暂无设备"
                  }
                  icon={<Cpu aria-hidden className="h-4 w-4" />}
                  action={
                    devices.length > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-muted-soft">
                        <Crosshair aria-hidden className="h-3 w-3" />
                        点击选中
                      </span>
                    ) : undefined
                  }
                />
                <CardContent className="p-2">
                  {twinQuery.isLoading ? (
                    <div className="space-y-1.5 p-1">
                      {Array.from({ length: 4 }).map((_, index) => (
                        <Skeleton key={index} className="h-14 rounded-xl" />
                      ))}
                    </div>
                  ) : devices.length === 0 ? (
                    <EmptyState
                      compact
                      icon={Cpu}
                      title="暂无设备"
                      description="在设备与工位页面登记设备后，设备会显示在地图中。"
                      action={
                        <Link
                          href="/devices"
                          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand hover:text-brand-strong"
                        >
                          前往设备台账
                          <ArrowUpRight aria-hidden className="h-3 w-3" />
                        </Link>
                      }
                    />
                  ) : (
                    <ul className="dark-scroll max-h-[336px] space-y-0.5 overflow-y-auto pr-0.5">
                      {devices.map((device) => {
                        const selected = device.id === selectedDeviceId;
                        const aStyle = deviceAvailabilityStyle(device.status);
                        const cStyle = deviceConnectivityStyle(device.connectivity);
                        const online = device.connectivity === "ONLINE";
                        return (
                          <li key={device.id}>
                            <button
                              type="button"
                              onClick={() => setSelectedDeviceId(device.id)}
                              aria-pressed={selected}
                              className={cn(
                                "flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                                selected
                                  ? "bg-brand-tint ring-1 ring-inset ring-brand/25"
                                  : "hover:bg-surface-soft",
                              )}
                            >
                              <span
                                className={cn(
                                  "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface ring-1 ring-inset ring-line",
                                  online ? "text-ink-soft" : "text-muted-soft",
                                )}
                              >
                                <DeviceTypeGlyph type={device.type} className="h-4 w-4" />
                                <span
                                  aria-hidden
                                  className={cn(
                                    "absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface",
                                    device.connectivity === "LOST"
                                      ? "bg-[#d0483c]"
                                      : cStyle.tone === "success"
                                        ? "bg-[#2f9e6a]"
                                        : "bg-[#a3b0aa]",
                                  )}
                                />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="truncate text-[12.5px] font-medium text-ink">
                                    {device.name}
                                  </span>
                                  <StatusBadge
                                    status={aStyle}
                                    showDescription={false}
                                    className="shrink-0 px-1.5 py-0 text-[10px]"
                                  />
                                </span>
                                <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted">
                                  <span className="font-mono">{device.code}</span>
                                  <span aria-hidden className="text-line-strong">·</span>
                                  <span
                                    className={cn(
                                      device.connectivity === "LOST"
                                        ? "font-medium text-danger"
                                        : "text-muted",
                                    )}
                                  >
                                    {cStyle.label}
                                  </span>
                                  {device.currentApplicationCode ? (
                                    <>
                                      <span aria-hidden className="text-line-strong">·</span>
                                      <span className="font-mono text-[10px] text-brand">
                                        {device.currentApplicationCode}
                                      </span>
                                    </>
                                  ) : null}
                                </span>
                                {device.capabilities.length > 0 ? (
                                  <span className="mt-1 block truncate text-[10px] text-muted-soft">
                                    {device.capabilities.map((cap) => capabilityLabel(cap)).join(" / ")}
                                  </span>
                                ) : null}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </CardContent>
              </Card>

              {/* Selected device */}
              <Card>
                <CardHeader
                  title="选中设备"
                  subtitle="能力、状态与当前实验"
                  icon={<Crosshair aria-hidden className="h-4 w-4" />}
                  action={
                    selectedDevice ? (
                      <button
                        type="button"
                        onClick={() => setSelectedDeviceId(null)}
                        className="text-[10.5px] font-medium text-muted transition hover:text-ink"
                      >
                        取消选中
                      </button>
                    ) : undefined
                  }
                />
                <CardContent className="pt-4">
                  {!selectedDevice ? (
                    <EmptyState
                      compact
                      icon={Crosshair}
                      title="尚未选中设备"
                      description="点击地图上的设备标记，或在上方设备列表中点击任意设备，查看其能力、连接状态与当前任务。"
                    />
                  ) : (
                    <>
                      <div className="flex items-start gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-tint text-brand ring-1 ring-inset ring-brand/10">
                          <DeviceTypeGlyph type={selectedDevice.type} className="h-[18px] w-[18px]" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13.5px] font-semibold text-ink">
                            {selectedDevice.name}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10.5px] text-muted">
                            <span className="font-mono">{selectedDevice.code}</span>
                            <span aria-hidden className="text-line-strong">·</span>
                            <span>{deviceTypeMeta(selectedDevice.type).label}</span>
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={deviceAvailabilityStyle(selectedDevice.status)} />
                        <StatusBadge
                          status={deviceConnectivityStyle(selectedDevice.connectivity)}
                          pulse={selectedDevice.connectivity === "LOST"}
                        />
                        {selectedDevice.currentApplicationCode ? (
                          <Badge tone="brand" dot>
                            当前任务进行中
                          </Badge>
                        ) : null}
                      </div>

                      <dl className="mt-3 divide-y divide-line/60">
                        <DeviceDetailRow label="设备类型">
                          {deviceTypeMeta(selectedDevice.type).label}
                        </DeviceDetailRow>
                        <DeviceDetailRow label="地图坐标">
                          <span className="font-mono text-[11px]">
                            X {selectedDevice.x} · Y {selectedDevice.y}
                          </span>
                        </DeviceDetailRow>
                        <DeviceDetailRow label="当前实验">
                          {selectedDevice.currentApplicationId ? (
                            <Link
                              href={`/experiments/${selectedDevice.currentApplicationId}`}
                              className="inline-flex items-center gap-1 rounded-lg bg-brand-tint px-2 py-1 font-mono text-[11px] font-medium text-brand transition hover:bg-brand-soft"
                            >
                              {selectedDevice.currentApplicationCode ?? "查看实验"}
                              <ArrowUpRight aria-hidden className="h-3 w-3" />
                            </Link>
                          ) : selectedDevice.currentApplicationCode ? (
                            <span className="font-mono text-[11px]">
                              {selectedDevice.currentApplicationCode}
                            </span>
                          ) : (
                            <span className="font-normal text-muted">当前无关联实验</span>
                          )}
                        </DeviceDetailRow>
                        <DeviceDetailRow label="能力项">
                          <span className="flex flex-wrap justify-end gap-1">
                            {selectedDevice.capabilities.length > 0 ? (
                              selectedDevice.capabilities.map((cap) => (
                                <span
                                  key={cap}
                                  className="inline-flex items-center rounded-md border border-line bg-surface-soft px-1.5 py-0.5 text-[10.5px] font-normal text-ink-soft"
                                >
                                  {capabilityLabel(cap)}
                                </span>
                              ))
                            ) : (
                              <span className="font-normal text-muted">未配置能力项</span>
                            )}
                          </span>
                        </DeviceDetailRow>
                      </dl>

                      {selectedDevice.connectivity === "LOST" ? (
                        <div className="mt-3 flex items-start gap-2 rounded-xl border border-danger/20 bg-danger-soft/50 px-3 py-2.5 text-[11px] leading-relaxed text-danger-strong">
                          <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            设备失联：心跳/反馈超时，平台停止新派发并保留占用；请现场核实，并前往
                            <Link
                              href="/operations?tab=alerts"
                              className="mx-0.5 font-medium underline underline-offset-2"
                            >
                              告警台账
                            </Link>
                            跟进处理。
                          </span>
                        </div>
                      ) : selectedDevice.status === "MAINTENANCE" ? (
                        <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber/20 bg-amber-soft/50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-strong">
                          <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>设备处于维护中，调度不会为其安排新任务；维护完成后请现场设备负责人恢复为“可用”。</span>
                        </div>
                      ) : selectedDevice.connectivity === "OFFLINE" ? (
                        <div className="mt-3 rounded-xl border border-line bg-surface-soft/70 px-3 py-2.5 text-[11px] leading-relaxed text-muted">
                          设备当前离线（未在线设备在地图中降饱和展示）；恢复心跳后将自动变为在线。
                        </div>
                      ) : selectedDevice.currentApplicationId ? (
                        <div className="mt-3 flex items-start gap-2 rounded-xl border border-brand/15 bg-brand-tint px-3 py-2.5 text-[11px] leading-relaxed text-brand-strong">
                          <ShieldCheck aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            当前任务来自运行中或中断待核对的实验申请；地图中关联的工位/共享区会同步高亮，任务明细以实验详情为准。
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>

          {/* Safety boundary */}
          <div className="flex items-start gap-2.5 rounded-xl border border-amber/20 bg-amber-soft/40 px-4 py-3.5 text-[12px] leading-relaxed text-amber-strong">
            <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">安全边界说明</p>
              <p className="mt-0.5 text-amber-strong/85">
                {SAFETY_BOUNDARY_NOTICE}
                数字孪生为 2D 示意布局，仅反映平台记录的资源与设备状态；现场急停、防护与安全联锁以现场控制系统为准。
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
