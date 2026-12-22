"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  WifiOff,
  Wrench,
  X,
} from "lucide-react";
import {
  DEVICE_AVAILABILITY_META,
  DEVICE_AVAILABILITY_STATUSES,
  DEVICE_CONNECTIVITY_META,
  DEVICE_CONNECTIVITY_STATUSES,
  type DeviceAvailability,
  type DeviceConnectivity,
  type DeviceDTO,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, formatRelative } from "@/lib/format";
import {
  capabilityLabel,
  deviceAvailabilityStyle,
  deviceConnectivityStyle,
  deviceTypeMeta,
} from "@/lib/status";
import { DeviceTypeGlyph } from "@/lib/device-icons";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useSession } from "@/components/session-provider";
import {
  CreateDeviceDialog,
  DeviceDetailDialog,
  EditDeviceDialog,
} from "@/components/devices/device-dialogs";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

type StatusFilter = DeviceAvailability | "ALL";
type ConnectivityFilter = DeviceConnectivity | "ALL";

const PAGE_LIMIT = 100;

/* -------------------------------------------------------------------------- */
/* Stat card                                                                   */
/* -------------------------------------------------------------------------- */

function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
  loading,
}: {
  label: string;
  value: React.ReactNode;
  hint: React.ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  tone: "brand" | "success" | "warning" | "danger" | "neutral";
  loading?: boolean;
}) {
  const toneClass: Record<typeof tone, string> = {
    brand: "bg-brand-soft text-brand",
    success: "bg-success-soft text-success",
    warning: "bg-amber-soft text-amber-strong",
    danger: "bg-danger-soft text-danger",
    neutral: "bg-[#f1f3f1] text-[#58665f]",
  };
  return (
    <Card className="flex items-center justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className="text-[11.5px] font-medium tracking-wide text-muted">{label}</p>
        {loading ? (
          <Skeleton className="mt-2 h-7 w-14" />
        ) : (
          <p className="mt-1.5 text-[26px] font-semibold leading-none tracking-tight text-ink tabular-nums">
            {value}
          </p>
        )}
        <p className="mt-2 line-clamp-1 text-[11px] text-muted">{hint}</p>
      </div>
      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", toneClass[tone])}>
        <Icon aria-hidden className="h-[18px] w-[18px]" />
      </span>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export default function DevicesPage() {
  const { hasPermission } = useSession();
  const canRead = hasPermission("device:read");
  const canWrite = hasPermission("device:write");

  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [connectivity, setConnectivity] = useState<ConnectivityFilter>("ALL");
  const [labAreaId, setLabAreaId] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const debouncedSearch = useDebouncedValue(searchInput.trim(), 350);

  const [createOpen, setCreateOpen] = useState(false);
  const [editDevice, setEditDevice] = useState<DeviceDTO | null>(null);
  const [detailDevice, setDetailDevice] = useState<DeviceDTO | null>(null);

  const devicesQuery = useQuery({
    queryKey: ["devices", "list", { status, connectivity, labAreaId, search: debouncedSearch }],
    queryFn: () =>
      api.devices.list({
        page: 1,
        pageSize: PAGE_LIMIT,
        status: status === "ALL" ? undefined : status,
        connectivity: connectivity === "ALL" ? undefined : connectivity,
        labAreaId: labAreaId || undefined,
        search: debouncedSearch || undefined,
      }),
    placeholderData: keepPreviousData,
    enabled: canRead,
  });

  const allDevicesQuery = useQuery({
    queryKey: ["devices", "all"],
    queryFn: () => api.devices.list({ page: 1, pageSize: PAGE_LIMIT }),
    staleTime: 30_000,
    enabled: canRead,
  });

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 5 * 60_000,
    enabled: canRead,
  });

  const labAreas = lookupsQuery.data?.labAreas ?? [];
  const allDevices = allDevicesQuery.data?.data ?? [];
  const stats = {
    total: allDevicesQuery.data?.meta.total ?? 0,
    available: allDevices.filter((device) => device.status === "AVAILABLE").length,
    maintenance: allDevices.filter((device) => device.status === "MAINTENANCE").length,
    lost: allDevices.filter((device) => device.connectivity === "LOST").length,
    online: allDevices.filter((device) => device.connectivity === "ONLINE").length,
  };
  const statsLoading = allDevicesQuery.isLoading;

  const list = devicesQuery.data?.data ?? [];
  const meta = devicesQuery.data?.meta;
  const hasFilters =
    status !== "ALL" || connectivity !== "ALL" || labAreaId !== "" || searchInput.trim() !== "";

  function resetFilters() {
    setStatus("ALL");
    setConnectivity("ALL");
    setLabAreaId("");
    setSearchInput("");
  }

  if (!canRead) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Devices & Stations"
          title="设备与工位"
          description="查看实验区设备台账、可用状态、连接状态与维护责任人。"
        />
        <PermissionDenied
          title="当前账号无权查看设备台账"
          description="查看设备与工位需要 device:read 权限，请联系平台管理员开通。"
          required={["device:read"]}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Devices & Stations"
        title="设备与工位"
        icon={<Cpu aria-hidden className="h-5 w-5" />}
        description="管理实验区设备台账：查看可用状态、连接状态、能力项与维护责任人；有 device:write 权限的账号可新增设备并维护名称、责任人与可用状态。"
        actions={
          <>
            {!canWrite ? (
              <Badge tone="neutral" dot className="px-3 py-1.5">
                只读 · 需 device:write 维护
              </Badge>
            ) : null}
            <Button
              variant="secondary"
              size="md"
              onClick={() => {
                void devicesQuery.refetch();
                void allDevicesQuery.refetch();
              }}
              loading={(devicesQuery.isFetching || allDevicesQuery.isFetching) && !devicesQuery.isLoading}
              aria-label="刷新设备列表"
            >
              {!((devicesQuery.isFetching || allDevicesQuery.isFetching) && !devicesQuery.isLoading) ? (
                <RefreshCw aria-hidden className="h-4 w-4" />
              ) : null}
              刷新
            </Button>
            {canWrite ? (
              <Button variant="primary" size="md" onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden className="h-4 w-4" />
                新增设备
              </Button>
            ) : null}
          </>
        }
      />

      {/* Stats */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="设备总数"
          value={stats.total}
          hint={
            allDevicesQuery.isError
              ? "统计加载失败"
              : `已登记设备 · 在线 ${stats.online} 台`
          }
          icon={Cpu}
          tone="brand"
          loading={statsLoading}
        />
        <StatCard
          label="可用设备"
          value={stats.available}
          hint={
            stats.total > 0
              ? `可被调度 · 占 ${Math.round((stats.available / stats.total) * 100)}%`
              : "可被调度"
          }
          icon={CheckCircle2}
          tone="success"
          loading={statsLoading}
        />
        <StatCard
          label="维护中"
          value={stats.maintenance}
          hint="暂不可被调度"
          icon={Wrench}
          tone="warning"
          loading={statsLoading}
        />
        <StatCard
          label="失联设备"
          value={stats.lost}
          hint={stats.lost > 0 ? "心跳/反馈超时 · 需现场核实" : "连接状态正常"}
          icon={WifiOff}
          tone={stats.lost > 0 ? "danger" : "neutral"}
          loading={statsLoading}
        />
      </div>

      {/* Filters */}
      <Card className="p-4">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="relative min-w-[200px] flex-1 xl:max-w-[320px]">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft"
            />
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索设备名称 / 编号 / 型号…"
              aria-label="搜索设备"
              className="pl-9 pr-9"
            />
            {searchInput ? (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-soft transition hover:bg-surface-soft hover:text-ink"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <div className="grid flex-1 grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-center">
            <Select
              value={status}
              onChange={(event) => setStatus(event.target.value as StatusFilter)}
              aria-label="按可用状态筛选"
              className="sm:w-[138px]"
            >
              <option value="ALL">全部可用状态</option>
              {DEVICE_AVAILABILITY_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {DEVICE_AVAILABILITY_META[item].label}
                </option>
              ))}
            </Select>
            <Select
              value={connectivity}
              onChange={(event) => setConnectivity(event.target.value as ConnectivityFilter)}
              aria-label="按连接状态筛选"
              className="sm:w-[138px]"
            >
              <option value="ALL">全部连接状态</option>
              {DEVICE_CONNECTIVITY_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {DEVICE_CONNECTIVITY_META[item].label}
                </option>
              ))}
            </Select>
            <Select
              value={labAreaId}
              onChange={(event) => setLabAreaId(event.target.value)}
              aria-label="按实验区筛选"
              className="col-span-2 sm:w-[176px]"
            >
              <option value="">全部实验区</option>
              {labAreas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </Select>
            {hasFilters ? (
              <Button variant="ghost" size="sm" onClick={resetFilters} className="text-muted hover:text-ink">
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                重置
              </Button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted xl:ml-auto">
            {devicesQuery.isFetching && !devicesQuery.isLoading ? <Spinner label="更新中…" /> : null}
            {meta ? (
              <span>
                共 <span className="font-semibold text-ink-soft tabular-nums">{meta.total}</span> 台
                {meta.total > list.length ? `（仅展示前 ${list.length} 台）` : ""}
              </span>
            ) : null}
          </div>
        </div>
        {lookupsQuery.isError ? (
          <p className="mt-2 text-[11px] text-danger">
            实验区选项加载失败，
            <button
              type="button"
              onClick={() => void lookupsQuery.refetch()}
              className="font-medium underline underline-offset-2"
            >
              点击重试
            </button>
          </p>
        ) : null}
      </Card>

      {/* List */}
      {devicesQuery.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="rounded-card border border-line bg-surface p-4 shadow-card">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-xl" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3 w-20" />
                </div>
              </div>
              <div className="mt-4 flex gap-2">
                <Skeleton className="h-5 w-14 rounded-full" />
                <Skeleton className="h-5 w-14 rounded-full" />
              </div>
              <Skeleton className="mt-4 h-12" />
              <div className="mt-4 flex justify-end gap-2">
                <Skeleton className="h-8 w-16" />
                <Skeleton className="h-8 w-16" />
              </div>
            </div>
          ))}
        </div>
      ) : devicesQuery.isError ? (
        <ErrorState
          title="设备列表加载失败"
          message={getErrorMessage(devicesQuery.error, "暂时无法获取设备台账，请稍后重试。")}
          onRetry={() => void devicesQuery.refetch()}
          retrying={devicesQuery.isFetching}
        />
      ) : list.length === 0 ? (
        hasFilters ? (
          <EmptyState
            icon={Search}
            title="未找到匹配的设备"
            description="试试调整可用状态、连接状态、实验区或搜索关键字。"
            action={
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                清空筛选条件
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Cpu}
            title="还没有登记设备"
            description="登记实验区设备后，可在此维护可用状态、连接状态与维护责任人；设备也会出现在数字孪生地图中。"
            action={
              canWrite ? (
                <Button variant="primary" size="md" onClick={() => setCreateOpen(true)}>
                  <Plus aria-hidden className="h-4 w-4" />
                  新增设备
                </Button>
              ) : (
                <span className="text-xs text-muted">当前账号无新增设备权限，请联系平台管理员或现场设备负责人。</span>
              )
            }
          />
        )
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((device) => {
            const typeMeta = deviceTypeMeta(device.type);
            const statusStyle = deviceAvailabilityStyle(device.status);
            const connStyle = deviceConnectivityStyle(device.connectivity);
            const capabilities = device.capabilities ?? [];
            return (
              <Card
                key={device.id}
                className="group flex flex-col p-4 transition-all duration-200 hover:border-brand/25 hover:shadow-[0_16px_36px_-24px_rgba(15,118,110,0.55)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-tint text-brand ring-1 ring-inset ring-brand/10">
                      <DeviceTypeGlyph type={device.type} className="h-[18px] w-[18px]" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-semibold text-ink" title={device.name}>
                        {device.name}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px] text-muted">
                        <span>{device.code}</span>
                        <span aria-hidden className="text-line-strong">·</span>
                        <span className="font-sans">{typeMeta.label}</span>
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface-soft px-1.5 py-0.5 text-[10px] text-muted">
                    {device.labAreaName}
                  </span>
                </div>

                <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={statusStyle} />
                  <StatusBadge
                    status={connStyle}
                    pulse={device.connectivity === "LOST"}
                  />
                  {device.maintenanceOwner ? (
                    <Badge tone="neutral" dot>
                      维护：{device.maintenanceOwner}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">未指定维护责任人</Badge>
                  )}
                </div>

                <div className="mt-3 flex min-h-[24px] flex-wrap items-center gap-1.5">
                  {capabilities.length > 0 ? (
                    capabilities.map((capability) => (
                      <span
                        key={capability.code}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-soft px-1.5 py-0.5 text-[10px] text-muted"
                      >
                        <span aria-hidden className="h-1 w-1 rounded-full bg-brand/60" />
                        {capability.name || capabilityLabel(capability.code)}
                      </span>
                    ))
                  ) : (
                    <span className="text-[10.5px] text-muted-soft">未配置能力项</span>
                  )}
                  {device.model ? (
                    <span className="ml-auto font-mono text-[10px] text-muted-soft">{device.model}</span>
                  ) : null}
                </div>

                <div className="mt-auto pt-3.5">
                  <div className="flex items-center justify-between gap-2 border-t border-line/70 pt-3">
                    <span
                      className="inline-flex items-center gap-1 text-[10.5px] text-muted"
                      title={
                        device.lastHeartbeatAt
                          ? `最后心跳 ${formatDateTime(device.lastHeartbeatAt, "full")}`
                          : "暂无心跳记录"
                      }
                    >
                      <Activity
                        aria-hidden
                        className={cn(
                          "h-3 w-3",
                          device.connectivity === "ONLINE"
                            ? "text-success/70"
                            : device.connectivity === "LOST"
                              ? "text-danger"
                              : "text-muted-soft",
                        )}
                      />
                      心跳 {device.lastHeartbeatAt ? formatRelative(device.lastHeartbeatAt) : "—"}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDetailDevice(device)}
                        aria-label={`查看 ${device.name} 详情`}
                      >
                        <Eye aria-hidden className="h-3.5 w-3.5" />
                        详情
                      </Button>
                      {canWrite ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setEditDevice(device)}
                          aria-label={`编辑 ${device.name}`}
                        >
                          <Pencil aria-hidden className="h-3.5 w-3.5" />
                          编辑
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {list.length > 0 ? (
        <p className="flex items-start gap-1.5 text-[11px] leading-5 text-muted-soft">
          <Wrench aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand/50" />
          {canWrite
            ? "可用状态可由有 device:write 权限的账号维护（仅可设为 可用 / 维护 / 停用；占用 OCCUPIED 由调度系统自动维护）；存在活跃占用的设备需先在实验中完成 / 中断 / 结束 / 取消，释放后再维护。"
            : "当前账号对设备台账为只读；维护名称、型号、维护责任人与可用状态需 device:write 权限。"}
          连接状态与心跳由现场控制系统上报。设备位置与工位、共享区域布局见
          <a href="/twin" className="font-medium text-brand hover:underline">
            数字孪生地图
          </a>
          。{stats.total > 0 ? `当前在线 ${stats.online} / ${stats.total} 台。` : ""}
        </p>
      ) : null}

      {/* Dialogs */}
      {createOpen ? (
        <CreateDeviceDialog open onOpenChange={setCreateOpen} labAreas={labAreas} />
      ) : null}
      {editDevice ? (
        <EditDeviceDialog
          device={editDevice}
          open
          onOpenChange={(open) => {
            if (!open) setEditDevice(null);
          }}
        />
      ) : null}
      {detailDevice ? (
        <DeviceDetailDialog
          device={detailDevice}
          open
          onOpenChange={(open) => {
            if (!open) setDetailDevice(null);
          }}
          canWrite={canWrite}
          onEdit={(device) => {
            setDetailDevice(null);
            setEditDevice(device);
          }}
        />
      ) : null}
    </div>
  );
}
