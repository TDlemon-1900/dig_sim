"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Activity,
  Clock,
  Cpu,
  Gauge,
  ListOrdered,
  Loader2,
  MapPin,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import {
  API_ROUTES,
  type TwinSimulationAppState,
  type TwinSimulationApplicationDTO,
  type TwinSimulationDTO,
  type TwinSimulationEventKind,
} from "@lab/shared";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { TwinMapSvg } from "@/components/twin/twin-map-svg";

const TZ = "Asia/Shanghai";

const APP_STATE_META: Record<TwinSimulationAppState, { label: string; text: string; bg: string; bar: string }> = {
  WAITING: { label: "等待中", text: "text-amber-200", bg: "bg-amber-300/10 border-amber-300/20", bar: "bg-amber-300" },
  SCHEDULED: { label: "已排期", text: "text-sky-200", bg: "bg-sky-300/10 border-sky-300/20", bar: "bg-sky-300" },
  RUNNING: { label: "执行中", text: "text-emerald-200", bg: "bg-emerald-300/10 border-emerald-300/25", bar: "bg-emerald-300" },
  INTERRUPTED: { label: "中断保留", text: "text-orange-200", bg: "bg-orange-300/10 border-orange-300/25", bar: "bg-orange-300" },
  CANCELLING: { label: "取消处理中", text: "text-amber-200", bg: "bg-amber-300/10 border-amber-300/20", bar: "bg-amber-300" },
  COMPLETED: { label: "已完成", text: "text-teal-200", bg: "bg-teal-300/10 border-teal-300/20", bar: "bg-teal-300" },
  FAILED: { label: "执行失败", text: "text-rose-200", bg: "bg-rose-300/10 border-rose-300/25", bar: "bg-rose-300" },
  CANCELLED: { label: "已取消", text: "text-slate-300", bg: "bg-slate-300/10 border-slate-300/15", bar: "bg-slate-300" },
};

const EVENT_META: Record<TwinSimulationEventKind, { label: string; color: string }> = {
  PLAN: { label: "计划", color: "text-sky-300" },
  WAIT: { label: "等待", color: "text-amber-300" },
  START: { label: "开始", color: "text-emerald-300" },
  INTERRUPT: { label: "中断", color: "text-orange-300" },
  COMPLETE: { label: "完成", color: "text-teal-300" },
  FAIL: { label: "失败", color: "text-rose-300" },
  CANCEL: { label: "取消", color: "text-slate-300" },
};

function fmtTime(iso: string | null | undefined, withDate = false): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ,
    ...(withDate ? { month: "2-digit", day: "2-digit" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function fmtClock(iso: string | null | undefined): string {
  if (!iso) return "--:--:--";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).format(date);
}

function Panel({
  title,
  subtitle,
  icon,
  className,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className={cn(
        "rounded-2xl border border-emerald-200/10 bg-[#0a1b16]/90 shadow-[0_24px_60px_-36px_rgba(0,0,0,0.9)]",
        className,
      )}
    >
      <header className="flex items-center gap-2.5 border-b border-white/[0.07] px-4 py-3">
        {icon ? (
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-300/10 text-emerald-200">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <h2 className="truncate text-[13px] font-semibold tracking-wide text-white">{title}</h2>
          {subtitle ? <p className="mt-0.5 truncate text-[10.5px] text-emerald-100/40">{subtitle}</p> : null}
        </div>
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

function MetricTile({
  label,
  value,
  hint,
  tone = "emerald",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "emerald" | "amber" | "orange" | "sky" | "rose";
}) {
  const toneClass = {
    emerald: "text-emerald-200",
    amber: "text-amber-200",
    orange: "text-orange-200",
    sky: "text-sky-200",
    rose: "text-rose-200",
  }[tone];
  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-3">
      <p className="text-[10.5px] tracking-wide text-emerald-100/45">{label}</p>
      <p className={cn("mt-1.5 text-[26px] font-semibold leading-none tabular-nums", toneClass)}>{value}</p>
      {hint ? <p className="mt-2 truncate text-[10px] text-emerald-100/35">{hint}</p> : null}
    </div>
  );
}

function AppStatusDot({ state }: { state: TwinSimulationAppState }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-1.5 w-1.5 shrink-0 rounded-full",
        state === "RUNNING" || state === "COMPLETED"
          ? "bg-emerald-300"
          : state === "INTERRUPTED"
            ? "bg-orange-300"
            : state === "WAITING" || state === "CANCELLING"
              ? "bg-amber-300"
              : state === "FAILED"
                ? "bg-rose-300"
                : "bg-sky-300",
      )}
    />
  );
}

function QueuePanel({ data }: { data: TwinSimulationDTO }) {
  return (
    <Panel
      title="调度队列"
      subtitle={`${data.metrics.waiting} 个申请等待资源`}
      icon={<ListOrdered aria-hidden className="h-4 w-4" />}
      className="xl:col-span-3"
    >
      {data.queue.length === 0 ? (
        <p className="py-5 text-center text-[11px] text-emerald-100/35">当前虚拟时刻没有等待中的申请</p>
      ) : (
        <ol className="space-y-2">
          {data.queue.map((item) => (
            <li key={item.applicationId} className="rounded-xl border border-amber-200/10 bg-amber-200/[0.035] px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-amber-200/10 font-mono text-[10px] text-amber-200">
                  {item.position}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-amber-100/80">{item.code}</span>
                <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-white/55">
                  {item.priority}
                </span>
              </div>
              <p className="mt-1.5 line-clamp-2 text-[11px] leading-4 text-white/65">{item.name}</p>
              <p className="mt-1.5 text-[10px] leading-4 text-amber-100/45">
                {item.waitReasonDetail ?? item.waitReasonCode ?? "等待调度评估"}
              </p>
              <p className="mt-1 font-mono text-[9.5px] text-emerald-100/30">计划 {fmtTime(item.plannedStartAt, true)}</p>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function Timeline({ data }: { data: TwinSimulationDTO }) {
  const start = new Date(data.simulation.window.startAt).getTime();
  const end = new Date(data.simulation.window.endAt).getTime();
  const total = Math.max(1, end - start);
  const now = new Date(data.simulation.virtualAt).getTime();
  const nowPct = Math.min(100, Math.max(0, ((now - start) / total) * 100));
  const rows = data.applications
    .filter((app) => app.startAt && app.endAt)
    .slice()
    .sort((a, b) => (a.startAt ?? "").localeCompare(b.startAt ?? ""));
  return (
    <div>
      <div className="mb-2 flex items-center justify-between font-mono text-[9.5px] text-emerald-100/35">
        <span>{fmtTime(data.simulation.window.startAt, true)}</span>
        <span>虚拟时钟</span>
        <span>{fmtTime(data.simulation.window.endAt, true)}</span>
      </div>
      <div className="relative space-y-1.5">
        {rows.length === 0 ? (
          <p className="py-2 text-[11px] text-emerald-100/35">当前窗口没有带计划起止时间的申请</p>
        ) : (
          rows.map((app) => {
            const appStart = new Date(app.startAt!).getTime();
            const appEnd = new Date(app.endAt!).getTime();
            const left = Math.min(100, Math.max(0, ((appStart - start) / total) * 100));
            const width = Math.min(100 - left, Math.max(1.5, ((appEnd - appStart) / total) * 100));
            const meta = APP_STATE_META[app.simulatedStatus];
            return (
              <div key={app.id} className="flex items-center gap-2">
                <span className="w-[78px] shrink-0 truncate text-right font-mono text-[9.5px] text-emerald-100/45">
                  {app.code.replace("EXP-", "")}
                </span>
                <div className="relative h-5 flex-1 overflow-hidden rounded-md bg-white/[0.035]">
                  <div
                    className={cn("absolute inset-y-1 rounded-sm opacity-75", meta.bar)}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    title={`${app.code} · ${meta.label}`}
                  />
                </div>
              </div>
            );
          })
        )}
        <div className="pointer-events-none absolute bottom-0 left-[86px] right-0 top-0 z-10">
          <div
            className="absolute bottom-0 top-0 w-px bg-emerald-200/90 shadow-[0_0_8px_rgba(110,231,183,0.9)]"
            style={{ left: `${nowPct}%` }}
          />
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between text-[10px] text-emerald-100/35">
        <span>按计划起止时间铺排；越界状态由虚拟时钟推演</span>
        <span className="font-mono text-emerald-200/70">{nowPct.toFixed(1)}%</span>
      </div>
    </div>
  );
}

function ActiveApps({ data }: { data: TwinSimulationDTO }) {
  const active = data.applications
    .filter((app) => ["RUNNING", "INTERRUPTED", "CANCELLING"].includes(app.simulatedStatus))
    .sort((a, b) => b.progress - a.progress);
  const upcoming = data.applications
    .filter((app) => app.simulatedStatus === "SCHEDULED")
    .sort((a, b) => (a.startAt ?? "").localeCompare(b.startAt ?? ""));
  const rows = active.length > 0 ? active.slice(0, 4) : upcoming.slice(0, 3);
  if (rows.length === 0) {
    return <p className="py-5 text-center text-[11px] text-emerald-100/35">当前虚拟时刻暂无执行中或即将开始的实验</p>;
  }
  return (
    <ul className="space-y-3">
      {rows.map((app) => {
        const meta = APP_STATE_META[app.simulatedStatus];
        return (
          <li key={app.id} className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
            <div className="flex items-center gap-2">
              <AppStatusDot state={app.simulatedStatus} />
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-emerald-100/65">{app.code}</span>
              <span className={cn("rounded-full border px-2 py-0.5 text-[9.5px]", meta.bg, meta.text)}>{meta.label}</span>
            </div>
            <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-4 text-white/75">{app.name}</p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07]">
              <div className={cn("h-full rounded-full transition-[width] duration-700", meta.bar)} style={{ width: `${app.progress}%` }} />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[10px] text-emerald-100/35">
              <span>{app.currentStepName ? `当前：${app.currentStepName}` : app.simulatedStatus === "SCHEDULED" ? `预计 ${fmtTime(app.startAt, true)} 开始` : "—"}</span>
              <span className="font-mono text-emerald-200/60">{app.progress}%</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function EventFeed({ data }: { data: TwinSimulationDTO }) {
  const atMs = new Date(data.simulation.virtualAt).getTime();
  const occurred = data.events.filter((event) => new Date(event.at).getTime() <= atMs).slice(-6).reverse();
  const upcoming = data.events.filter((event) => new Date(event.at).getTime() > atMs).slice(0, 2);
  return (
    <ul className="space-y-2">
      {[...occurred, ...upcoming].length === 0 ? (
        <li className="py-4 text-center text-[11px] text-emerald-100/35">当前窗口没有事件</li>
      ) : null}
      {occurred.map((event) => {
        const meta = EVENT_META[event.kind];
        return (
          <li key={event.id} className="flex items-start gap-2 text-[10.5px] leading-4">
            <span className="mt-1 w-[52px] shrink-0 font-mono text-[9.5px] text-emerald-100/35">{fmtClock(event.at)}</span>
            <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", meta.color.replace("text-", "bg-"))} />
            <span className="min-w-0 flex-1 text-white/65">{event.message}</span>
          </li>
        );
      })}
      {upcoming.map((event) => {
        const meta = EVENT_META[event.kind];
        return (
          <li key={event.id} className="flex items-start gap-2 rounded-lg border border-dashed border-white/[0.07] px-2 py-1.5 text-[10.5px] leading-4 opacity-55">
            <span className="mt-1 w-[52px] shrink-0 font-mono text-[9.5px] text-emerald-100/45">{fmtClock(event.at)}</span>
            <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", meta.color.replace("text-", "bg-"))} />
            <span className="min-w-0 flex-1 text-white/55">预告：{event.message}</span>
          </li>
        );
      })}
    </ul>
  );
}

function RulesPanel({ data }: { data: TwinSimulationDTO }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {data.rules.map((rule) => (
        <div key={rule.code} className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2.5">
          <p className="text-[11px] font-medium text-emerald-100/80">{rule.title}</p>
          <p className="mt-1 text-[10.5px] leading-4 text-emerald-100/40">{rule.detail}</p>
        </div>
      ))}
    </div>
  );
}

function DevicePeek({ app, code }: { app: TwinSimulationApplicationDTO | null; code: string }) {
  if (!app) {
    return (
      <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[10px] text-emerald-100/45">
        <MapPin aria-hidden className="h-3 w-3" /> 选中设备 {code} · 当前无仿真任务
      </p>
    );
  }
  const meta = APP_STATE_META[app.simulatedStatus];
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-[10.5px]">
      <span className="text-emerald-100/45">选中设备</span>
      <span className="font-mono text-emerald-100/65">{code}</span>
      <span className={cn("rounded-full border px-2 py-0.5 text-[9.5px]", meta.bg, meta.text)}>{meta.label}</span>
      <span className="truncate text-white/65">{app.code} · {app.currentStepName ?? app.name}</span>
    </div>
  );
}

export default function TwinSimulationScreenPage() {
  const { hasPermission } = useSession();
  const canRead = hasPermission("device:read");
  const [labAreaId, setLabAreaId] = useState("");
  const [virtualAtState, setVirtualAtState] = useState<string | null>(null);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(300);
  const [loop, setLoop] = useState(true);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [streamMode, setStreamMode] = useState(false);
  const [streamData, setStreamData] = useState<TwinSimulationDTO | null>(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamError, setStreamError] = useState(false);
  const virtualAtRef = useRef<string | null>(null);

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 5 * 60_000,
    enabled: canRead,
  });
  const labAreas = lookupsQuery.data?.labAreas ?? [];
  const activeAreaId = labAreaId || labAreas[0]?.id || "";

  const simQuery = useQuery<TwinSimulationDTO>({
    queryKey: ["twin-simulation", activeAreaId, virtualAtState],
    queryFn: () => api.twinSimulation.get(activeAreaId, virtualAtState ?? undefined),
    enabled: canRead && Boolean(activeAreaId) && !(streamMode && playing),
    placeholderData: keepPreviousData,
    staleTime: 250,
    refetchOnWindowFocus: false,
  });
  const data = streamMode && playing && streamData ? streamData : simQuery.data;
  const virtualAt = virtualAtState ?? data?.simulation.virtualAt ?? null;
  const windowStartAt = data?.simulation.window.startAt ?? null;
  const windowEndAt = data?.simulation.window.endAt ?? null;
  const tickMs = data?.simulation.tickMs ?? 1000;

  useEffect(() => {
    if (streamMode || !playing || !windowStartAt || !windowEndAt) return;
    const startMs = new Date(windowStartAt).getTime();
    const endMs = new Date(windowEndAt).getTime();
    const step = tickMs * speed;
    const timer = window.setInterval(() => {
      setVirtualAtState((previous) => {
        let next = new Date(previous ?? windowStartAt).getTime() + step;
        if (next >= endMs) next = loop ? startMs : endMs;
        return new Date(next).toISOString();
      });
    }, tickMs);
    return () => window.clearInterval(timer);
  }, [streamMode, playing, speed, loop, tickMs, windowStartAt, windowEndAt]);

  useEffect(() => {
    if (!streamMode || !playing || !activeAreaId) return;
    const apiBase = (process.env.NEXT_PUBLIC_API_BASE ?? "/api/v1").replace(/\/$/, "");
    const params = new URLSearchParams({
      labAreaId: activeAreaId,
      speed: String(speed),
      loop: loop ? "1" : "0",
    });
    if (virtualAtRef.current) params.set("at", virtualAtRef.current);
    const source = new EventSource(`${apiBase}${API_ROUTES.twinSimulationStream}?${params.toString()}`);
    const onSnapshot = (event: MessageEvent<string>) => {
      try {
        const snapshot = (JSON.parse(event.data) as { data: TwinSimulationDTO }).data;
        virtualAtRef.current = snapshot.simulation.virtualAt;
        setStreamData(snapshot);
        setVirtualAtState(snapshot.simulation.virtualAt);
      } catch {
        // 忽略无法解析的帧；下一帧会自愈
      }
    };
    source.addEventListener("snapshot", onSnapshot as EventListener);
    source.onerror = () => {
      source.close();
      setStreamMode(false);
      setStreamError(true);
    };
    return () => {
      source.removeEventListener("snapshot", onSnapshot as EventListener);
      source.close();
    };
  }, [streamMode, playing, activeAreaId, speed, loop, streamNonce]);

  const selectedDevice = data?.devices.find((device) => device.id === selectedDeviceId) ?? null;
  const selectedApp = useMemo(() => {
    if (!data || !selectedDevice?.currentApplicationCode) return null;
    return data.applications.find((app) => app.code === selectedDevice.currentApplicationCode) ?? null;
  }, [data, selectedDevice]);
  const windowStartMs = data ? new Date(data.simulation.window.startAt).getTime() : 0;
  const windowEndMs = data ? new Date(data.simulation.window.endAt).getTime() : 0;
  const scrubMaxMs = Math.max(1, windowEndMs - windowStartMs);
  const scrubOffsetMs = virtualAt
    ? Math.min(scrubMaxMs, Math.max(0, new Date(virtualAt).getTime() - windowStartMs))
    : 0;
  const atWindowEnd = Boolean(data && virtualAt && new Date(virtualAt).getTime() >= windowEndMs);

  if (!canRead) {
    return (
      <div className="space-y-5">
        <h1 className="text-2xl font-semibold text-ink">数字孪生调度大屏</h1>
        <PermissionDenied
          title="当前账号无权查看数字孪生调度仿真"
          description="查看实验区实时仿真大屏需要 device:read 权限；当前角色不包含设备/孪生查看范围。"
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
    <div className="-mt-2 space-y-4 text-emerald-50">
      <div className="relative overflow-hidden rounded-[26px] border border-emerald-300/15 bg-[#06110e] p-4 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.9)] sm:p-5">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-28 h-80 w-80 rounded-full bg-emerald-400/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-40 -left-28 h-96 w-96 rounded-full bg-cyan-400/[0.07] blur-3xl" />

        <header className="relative flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <p className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.28em] text-emerald-300/65">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]" />
              TWIN SCHEDULING SIMULATION
            </p>
            <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-white sm:text-[30px]">
              数字孪生 · 调度实时仿真大屏
            </h1>
            <p className="mt-1.5 max-w-2xl text-[11.5px] leading-5 text-emerald-100/45">
              {data?.simulation.boundary ?? "虚拟时钟调度推演（非现场实况，不写回业务状态）"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="twin-screen-area">
              实验区
            </label>
            <select
              id="twin-screen-area"
              value={activeAreaId}
              onChange={(event) => {
                setLabAreaId(event.target.value);
                setVirtualAtState(null);
                setSelectedDeviceId(null);
                setStreamMode(false);
                setStreamData(null);
                setStreamError(false);
                virtualAtRef.current = null;
              }}
              className="h-9 rounded-lg border border-white/15 bg-[#0b1e19] px-3 text-[12px] text-white outline-none transition focus:border-emerald-300/50"
            >
              {labAreas.map((area) => (
                <option key={area.id} value={area.id}>{area.name} · {area.code}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
                else void document.documentElement.requestFullscreen?.();
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-[11px] text-emerald-100/65 transition hover:bg-white/[0.08]"
            >
              <Maximize2 aria-hidden className="h-3.5 w-3.5" /> 全屏
            </button>
            <Link
              href="/twin"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-[11px] text-emerald-100/65 transition hover:bg-white/[0.08]"
            >
              资源实况地图
            </Link>
          </div>
        </header>

        {lookupsQuery.isLoading ? (
          <div className="flex h-[360px] items-center justify-center gap-2 text-[12px] text-emerald-100/45">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> 正在加载实验区与仿真引擎…
          </div>
        ) : lookupsQuery.isError ? (
          <div className="mt-4 rounded-xl bg-white/[0.03] p-4">
            <ErrorState
              compact
              title="实验区加载失败"
              message={getErrorMessage(lookupsQuery.error, "暂时无法获取实验区信息，请稍后重试。")}
              onRetry={() => void lookupsQuery.refetch()}
              retrying={lookupsQuery.isFetching}
            />
          </div>
        ) : labAreas.length === 0 ? (
          <p className="mt-10 text-center text-[12px] text-emerald-100/45">暂无可用实验区；请先由管理员配置实验区与布局。</p>
        ) : simQuery.isLoading && !data ? (
          <div className="flex h-[420px] items-center justify-center gap-2 text-[12px] text-emerald-100/45">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> 正在生成调度仿真快照…
          </div>
        ) : simQuery.isError && !data ? (
          <div className="mt-4 rounded-xl bg-white/[0.03] p-4">
            <ErrorState
              compact
              title="仿真快照加载失败"
              message={getErrorMessage(simQuery.error, "暂时无法获取仿真快照，请稍后重试。")}
              onRetry={() => void simQuery.refetch()}
              retrying={simQuery.isFetching}
            />
          </div>
        ) : data ? (
          <>
            <div className="relative mt-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-300/15 bg-black/25 px-4 py-3">
              <div className="flex items-center gap-4">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.18em] text-emerald-100/35">虚拟时钟</p>
                  <p
                    data-testid="virtual-clock"
                    className="mt-1 font-mono text-[30px] font-semibold leading-none tracking-tight text-emerald-100 tabular-nums sm:text-[36px]"
                  >
                    {fmtClock(data.simulation.virtualAt)}
                  </p>
                </div>
                <div className="border-l border-white/10 pl-4 text-[10.5px] leading-5 text-emerald-100/45">
                  <p>{fmtDate(data.simulation.virtualAt)}</p>
                  <p>仿真日 {data.simulation.window.dayKey}</p>
                  <p className="text-emerald-200/55">
                    {atWindowEnd && !loop ? "已到终点" : playing ? `播放中 · ${speed}× · ${streamMode ? "SSE 推送" : "轮询"}` : "已暂停"}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!playing) {
                      const endMs = new Date(data.simulation.window.endAt).getTime();
                      if (virtualAt && new Date(virtualAt).getTime() >= endMs) {
                        virtualAtRef.current = data.simulation.window.startAt;
                        setVirtualAtState(data.simulation.window.startAt);
                      } else {
                        virtualAtRef.current = virtualAt;
                      }
                    } else {
                      virtualAtRef.current = virtualAt;
                    }
                    setPlaying((value) => !value);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-300 px-3.5 text-[11.5px] font-semibold text-[#06110e] transition hover:bg-emerald-200"
                >
                  {playing ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
                  {playing ? "暂停仿真" : "继续仿真"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const startAt = data.simulation.window.startAt;
                    virtualAtRef.current = startAt;
                    setVirtualAtState(startAt);
                    setPlaying(true);
                    if (streamMode) setStreamNonce((value) => value + 1);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-[11px] text-emerald-100/65 transition hover:bg-white/[0.08]"
                >
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" /> 回到起点
                </button>
                <label className="sr-only" htmlFor="twin-screen-speed">倍速</label>
                <select
                  id="twin-screen-speed"
                  value={speed}
                  onChange={(event) => setSpeed(Number(event.target.value))}
                  className="h-9 rounded-lg border border-white/15 bg-[#0b1e19] px-2.5 text-[11px] text-white outline-none focus:border-emerald-300/50"
                >
                  {data.simulation.speedOptions.map((option) => (
                    <option key={option} value={option}>{option}×</option>
                  ))}
                </select>
                <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-[10.5px] text-emerald-100/55">
                  <input
                    type="checkbox"
                    checked={loop}
                    onChange={(event) => setLoop(event.target.checked)}
                    className="accent-emerald-300"
                  />
                  循环
                </label>
                <button
                  type="button"
                  aria-pressed={streamMode}
                  title="开启后由服务端 SSE 持续推送仿真快照；断开自动回落轮询"
                  onClick={() => {
                    if (streamMode) {
                      setStreamMode(false);
                      return;
                    }
                    virtualAtRef.current = virtualAt;
                    setStreamError(false);
                    setStreamNonce((value) => value + 1);
                    setStreamMode(true);
                  }}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[10.5px] transition",
                    streamMode
                      ? "border-emerald-300/40 bg-emerald-300/15 text-emerald-200"
                      : "border-white/10 bg-white/[0.04] text-emerald-100/55 hover:bg-white/[0.08]",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      streamMode && playing ? "animate-pulse bg-emerald-300" : "bg-emerald-100/30",
                    )}
                  />
                  {streamMode ? (playing ? "SSE 推送中" : "SSE 待继续") : "SSE 实时推送"}
                </button>
                {streamError ? (
                  <span role="status" className="text-[10px] text-amber-200/75">SSE 推送中断，已回落轮询</span>
                ) : null}
              </div>
              <div className="relative flex w-full items-center gap-2">
                <span className="shrink-0 font-mono text-[9px] text-emerald-100/35">窗口起点</span>
                <input
                  type="range"
                  aria-label="拖动虚拟时钟"
                  min={0}
                  max={scrubMaxMs}
                  step={1000}
                  value={scrubOffsetMs}
                  onChange={(event) => {
                    const nextAt = new Date(windowStartMs + Number(event.target.value)).toISOString();
                    virtualAtRef.current = nextAt;
                    setPlaying(false);
                    setVirtualAtState(nextAt);
                  }}
                  className="h-1.5 min-w-0 flex-1 cursor-pointer accent-emerald-300"
                />
                <span className="shrink-0 font-mono text-[9px] text-emerald-100/35">窗口终点</span>
              </div>
            </div>

            <div className="relative mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
              <MetricTile label="调度队列 / 等待" value={data.metrics.waiting} hint="按优先级 · 计划时间排序" tone="amber" />
              <MetricTile label="已排期" value={data.metrics.scheduled} hint="资源已预留，尚未开始" tone="sky" />
              <MetricTile label="执行中" value={data.metrics.running} hint={`已完成 ${data.metrics.completed}`} tone="emerald" />
              <MetricTile label="中断保留" value={data.metrics.interrupted} hint="HELD 资源不自动释放" tone="orange" />
              <MetricTile label="异常 / 终止" value={data.metrics.failed + data.metrics.cancelled} hint="失败 / 取消（仿真）" tone="rose" />
              <MetricTile label="设备占用率" value={`${data.metrics.deviceUtilizationPct}%`} hint={`${data.metrics.occupiedDevices} 占用 · ${data.metrics.availableDevices} 可用 · ${data.metrics.maintenanceDevices} 维护`} tone="emerald" />
            </div>

            <div className="relative mt-4 grid gap-4 xl:grid-cols-12">
              <QueuePanel data={data} />

              <div className="space-y-4 xl:col-span-6">
                <Panel
                  title="实验区 · 实时调度仿真"
                  subtitle={`${data.labArea.name} · ${data.labArea.code} · 布局 ${data.layout.version}`}
                  icon={<MapPin aria-hidden className="h-4 w-4" />}
                >
                  <TwinMapSvg data={data} selectedDeviceId={selectedDeviceId} onSelectDevice={setSelectedDeviceId} />
                  {selectedDevice ? (
                    <DevicePeek app={selectedApp} code={`${selectedDevice.code} · ${selectedDevice.name}`} />
                  ) : (
                    <p className="mt-3 text-[10.5px] text-emerald-100/35">点击地图设备可查看其当前仿真任务与步骤；设备位置按资源占用进行推演。</p>
                  )}
                </Panel>
                <Panel title="申请时间轴" subtitle="计划起止 · 当前虚拟时钟位置" icon={<Clock aria-hidden className="h-4 w-4" />}>
                  <Timeline data={data} />
                </Panel>
              </div>

              <div className="space-y-4 xl:col-span-3">
                <Panel title="执行 / 即将开始" subtitle="进度与当前步骤（推演）" icon={<Activity aria-hidden className="h-4 w-4" />}>
                  <ActiveApps data={data} />
                </Panel>
                <Panel title="仿真事件" subtitle={`近 6 条已发生 + 2 条预告 · ${data.events.length} 条总事件`} icon={<Gauge aria-hidden className="h-4 w-4" />}>
                  <EventFeed data={data} />
                </Panel>
              </div>
            </div>

            <div className="relative mt-4 grid gap-4 lg:grid-cols-12">
              <Panel className="lg:col-span-8" title="调度说明" subtitle="自动排程口径与仿真边界" icon={<ShieldCheck aria-hidden className="h-4 w-4" />}>
                <RulesPanel data={data} />
              </Panel>
              <Panel className="lg:col-span-4" title="仿真观察提示" icon={<Cpu aria-hidden className="h-4 w-4" />}>
                <ul className="space-y-2 text-[10.5px] leading-4 text-emerald-100/45">
                  <li className="flex items-start gap-2"><TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300/70" />输入为平台排期、预约、流程定义与布局；不是现场遥测镜像。</li>
                  <li className="flex items-start gap-2"><TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300/70" />仅对 RUNNING / SCHEDULED 申请按计划推演；SCHEDULED 申请超过计划结束时间会显示“已完成（仿真）”。</li>
                  <li className="flex items-start gap-2"><TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300/70" />真实业务状态不会被该大屏修改；刷新回退以真实“资源实况地图”与审计为准。</li>
                </ul>
              </Panel>
            </div>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[10.5px] text-muted">
        <span className="inline-flex items-center gap-1.5"><Clock aria-hidden className="h-3.5 w-3.5" /> 仿真每 {data?.simulation.tickMs ?? 1000}ms 推进一次；1 秒真实时间 = {speed} 秒虚拟时间</span>
        <Button variant="secondary" size="sm" onClick={() => void simQuery.refetch()} loading={simQuery.isFetching}>
          <RotateCcw aria-hidden className="h-3.5 w-3.5" /> 刷新快照
        </Button>
      </div>
    </div>
  );
}
