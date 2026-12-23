"use client";

import { Suspense, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Activity,
  BellRing,
  FolderKanban,
  Info,
  ListChecks,
  ScrollText,
  ServerCog,
  Ticket,
  Users,
} from "lucide-react";
import type { PermissionCode } from "@lab/shared";
import { useSession } from "@/components/session-provider";
import { AlertsTab } from "@/components/operations/alerts-tab";
import { AuditTab } from "@/components/operations/audit-tab";
import { ConsistencyTab } from "@/components/operations/consistency-tab";
import { ProjectsTab } from "@/components/operations/projects-tab";
import { TicketsTab } from "@/components/operations/tickets-tab";
import { UsersTab } from "@/components/operations/users-tab";
import { WorkerStatusTab } from "@/components/operations/worker-status-tab";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type TabValue = "users" | "projects" | "tickets" | "alerts" | "worker" | "consistency" | "audit";

interface TabDef {
  value: TabValue;
  label: string;
  permission?: PermissionCode;
  anyOf?: PermissionCode[];
}

const TAB_DEFS: TabDef[] = [
  { value: "users", label: "用户与角色", permission: "user:read" },
  { value: "projects", label: "项目与成员", permission: "user:read" },
  { value: "tickets", label: "权限工单", anyOf: ["ticket:approve", "ticket:request"] },
  { value: "alerts", label: "告警台账", permission: "alerts:read" },
  { value: "worker", label: "Worker 状态", permission: "ops:read" },
  { value: "consistency", label: "一致性对账", permission: "ops:read" },
  { value: "audit", label: "审计日志", permission: "audit:read" },
];

function TabIcon({ value, className }: { value: TabValue; className?: string }) {
  if (value === "users") return <Users aria-hidden className={className} />;
  if (value === "projects") return <FolderKanban aria-hidden className={className} />;
  if (value === "tickets") return <Ticket aria-hidden className={className} />;
  if (value === "worker") return <ServerCog aria-hidden className={className} />;
  if (value === "consistency") return <ListChecks aria-hidden className={className} />;
  if (value === "audit") return <ScrollText aria-hidden className={className} />;
  return <BellRing aria-hidden className={className} />;
}

function OperationsFallback() {
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Operations · 运营台账"
        title="运营管理"
        icon={<Activity aria-hidden className="h-5 w-5" />}
        description="按角色权限查看用户与角色、告警台账与审计日志。"
      />
      <div className="rounded-card border border-line bg-surface p-5 shadow-card">
        <div className="flex gap-2">
          <Skeleton className="h-9 w-28 rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
        </div>
        <div className="mt-5 space-y-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-10" />
          ))}
        </div>
      </div>
    </div>
  );
}

function OperationsView() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user, hasPermission } = useSession();

  const opsRead = hasPermission("ops:read");
  const canManageAlerts = hasPermission("alerts:manage");
  const visibleTabs = TAB_DEFS.filter(
    (tab) =>
      (!tab.permission || hasPermission(tab.permission)) &&
      (!tab.anyOf || tab.anyOf.some((permission) => hasPermission(permission))),
  );

  const [tab, setTab] = useState<TabValue>(() => {
    const requested = searchParams.get("tab");
    const matched = visibleTabs.find((item) => item.value === requested);
    return matched?.value ?? visibleTabs[0]?.value ?? "alerts";
  });

  function handleTabChange(next: string) {
    const value = next as TabValue;
    setTab(value);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", value);
    window.history.replaceState(null, "", `${pathname}?${params.toString()}`);
  }

  if (visibleTabs.length === 0) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Operations · 运营台账"
          title="运营管理"
          icon={<Activity aria-hidden className="h-5 w-5" />}
          description="按角色权限查看用户与角色、项目与成员、权限工单、告警台账、Worker 状态与审计日志。"
        />
        <PermissionDenied
          title="当前账号无权访问运营管理"
          description="运营管理下的各入口按权限分别开放：用户与角色/项目与成员需 user:read，权限工单需 ticket:approve 或 ticket:request，告警台账需 alerts:read，Worker 状态需 ops:read，审计日志需 audit:read。请联系平台管理员或实验运营负责人授权。"
          required={["user:read", "alerts:read", "audit:read", "ops:read"]}
          action={
            <a
              href="/dashboard"
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition hover:bg-surface-soft"
            >
              返回概览
            </a>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Operations · 运营台账"
        title="运营管理"
        icon={<Activity aria-hidden className="h-5 w-5" />}
        description="按角色权限查看用户与角色、项目与成员、权限工单、告警台账、Worker 状态、数据一致性对账与审计日志；工单审批/拒绝/撤销与告警状态流转需对应权限并写入审计。"
        actions={
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-[11px] text-muted shadow-[0_1px_2px_rgba(16,32,27,0.03)]">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand/70" />
            {user.role.name} · 可访问 {visibleTabs.length} 个台账
          </span>
        }
      />

      {!opsRead ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-brand/15 bg-brand-tint px-4 py-3 text-[12px] leading-relaxed text-brand-strong">
          <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            当前账号未具备
            <code className="mx-1 rounded bg-white/60 px-1 py-px font-mono text-[10px]">ops:read</code>
            运营查看权限，仅展示你有权访问的台账；完整运营视图需由平台管理员或实验运营负责人授权。
          </span>
        </div>
      ) : null}

      <Tabs value={tab} onValueChange={handleTabChange}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="运营台账">
            {visibleTabs.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                <TabIcon value={item.value} className="h-3.5 w-3.5" />
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <p className="text-[11px] text-muted-soft">
            台账数据实时读取；权限不足的入口不会展示
          </p>
        </div>

        {visibleTabs.some((item) => item.value === "users") ? (
          <TabsContent value="users" className="mt-4">
            <UsersTab />
          </TabsContent>
        ) : null}
        {visibleTabs.some((item) => item.value === "projects") ? (
          <TabsContent value="projects" className="mt-4">
            <ProjectsTab />
          </TabsContent>
        ) : null}
        {visibleTabs.some((item) => item.value === "tickets") ? (
          <TabsContent value="tickets" className="mt-4">
            <TicketsTab />
          </TabsContent>
        ) : null}
        {visibleTabs.some((item) => item.value === "alerts") ? (
          <TabsContent value="alerts" className="mt-4">
            <AlertsTab canManage={canManageAlerts} />
          </TabsContent>
        ) : null}
        {visibleTabs.some((item) => item.value === "worker") ? (
          <TabsContent value="worker" className="mt-4">
            <WorkerStatusTab />
          </TabsContent>
        ) : null}
        {visibleTabs.some((item) => item.value === "consistency") ? (
          <TabsContent value="consistency" className="mt-4">
            <ConsistencyTab />
          </TabsContent>
        ) : null}
        {visibleTabs.some((item) => item.value === "audit") ? (
          <TabsContent value="audit" className="mt-4">
            <AuditTab />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

export default function OperationsPage() {
  return (
    <Suspense fallback={<OperationsFallback />}>
      <OperationsView />
    </Suspense>
  );
}
