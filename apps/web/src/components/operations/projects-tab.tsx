"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, FolderKanban, MapPin, RefreshCw, Users } from "lucide-react";
import { api, getErrorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";

export function ProjectsTab() {
  const [projectId, setProjectId] = useState("");

  const projectsQuery = useQuery({
    queryKey: ["operations", "projects"],
    queryFn: () => api.projects.list(),
    staleTime: 15_000,
  });
  const projects = projectsQuery.data ?? [];
  const activeProjectId = projectId || projects[0]?.id || "";
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  const membersQuery = useQuery({
    queryKey: ["operations", "project-members", activeProjectId],
    queryFn: () => api.projects.members(activeProjectId),
    enabled: Boolean(activeProjectId),
    staleTime: 15_000,
  });
  const members = membersQuery.data ?? [];

  const areaNameById = new Map((activeProject?.labAreas ?? []).map((area) => [area.id, `${area.name} · ${area.code}`]));

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="项目与成员范围"
        subtitle="项目、实验区与成员数据范围（data_scope 事实来源）"
        icon={<Building2 aria-hidden className="h-4 w-4" />}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void projectsQuery.refetch();
              if (activeProjectId) void membersQuery.refetch();
            }}
            loading={(projectsQuery.isFetching || membersQuery.isFetching) && !projectsQuery.isLoading}
          >
            <RefreshCw aria-hidden className="h-3.5 w-3.5" /> 刷新
          </Button>
        }
      />

      {projectsQuery.isLoading ? (
        <div className="grid gap-4 p-5 md:grid-cols-[260px_1fr]">
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
        </div>
      ) : projectsQuery.isError ? (
        <div className="p-5">
          <ErrorState
            title="项目列表加载失败"
            message={getErrorMessage(projectsQuery.error, "暂时无法获取项目与实验区。")}
            onRetry={() => void projectsQuery.refetch()}
            retrying={projectsQuery.isFetching}
          />
        </div>
      ) : projects.length === 0 ? (
        <div className="p-5">
          <EmptyState icon={FolderKanban} title="暂无项目" description="尚未配置项目；项目与实验区是成员数据范围的依据。" />
        </div>
      ) : (
        <div className="grid gap-5 p-5 md:grid-cols-[260px_1fr]">
          <div className="space-y-2">
            {projects.map((project) => {
              const selected = project.id === activeProjectId;
              return (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => setProjectId(project.id)}
                  className={cn(
                    "w-full rounded-xl border px-3.5 py-3 text-left transition",
                    selected
                      ? "border-brand/35 bg-brand-tint shadow-card"
                      : "border-line bg-surface hover:border-line-strong hover:bg-surface-soft/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10.5px] text-muted">{project.code}</span>
                    <Badge tone={project.status === "ACTIVE" ? "success" : "neutral"} dot>
                      {project.status}
                    </Badge>
                  </div>
                  <p className="mt-1.5 text-[13px] font-semibold text-ink">{project.name}</p>
                  <p className="mt-1 text-[10.5px] text-muted">{project.labAreas.length} 个实验区</p>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 space-y-4">
            {activeProject ? (
              <>
                <div className="rounded-xl border border-line bg-surface-soft/50 px-4 py-3">
                  <p className="text-[13px] font-semibold text-ink">{activeProject.name}</p>
                  <p className="mt-1 text-[11.5px] leading-5 text-muted">{activeProject.description ?? "暂无项目说明"}</p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {activeProject.labAreas.map((area) => (
                      <span key={area.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[10.5px] text-ink-soft">
                        <MapPin aria-hidden className="h-3 w-3 text-muted-soft" /> {area.name} · {area.code}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                      <Users aria-hidden className="h-3.5 w-3.5 text-brand" /> 项目成员
                      <span className="rounded-full bg-surface-soft px-2 py-0.5 text-[10px] font-normal text-muted">{membersQuery.data?.length ?? 0}</span>
                    </p>
                    <span className="text-[10px] text-muted-soft">仅展示当前生效/历史成员记录</span>
                  </div>
                  {membersQuery.isLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-12 rounded-lg" />
                      <Skeleton className="h-12 rounded-lg" />
                    </div>
                  ) : membersQuery.isError ? (
                    <ErrorState
                      compact
                      title="项目成员加载失败"
                      message={getErrorMessage(membersQuery.error, "暂时无法获取项目成员。")}
                      onRetry={() => void membersQuery.refetch()}
                      retrying={membersQuery.isFetching}
                    />
                  ) : members.length === 0 ? (
                    <EmptyState compact icon={Users} title="暂无项目成员" description="成员及其实验区范围会决定项目/实验区 data_scope。" />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-line">
                      <table className="w-full min-w-[620px] text-left text-[11.5px]">
                        <thead className="bg-surface-soft/70 text-[10.5px] text-muted">
                          <tr>
                            <th className="px-3 py-2 font-medium">成员</th>
                            <th className="px-3 py-2 font-medium">状态</th>
                            <th className="px-3 py-2 font-medium">实验区范围</th>
                            <th className="px-3 py-2 font-medium">有效期</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line/70">
                          {members.map((member) => (
                            <tr key={member.id}>
                              <td className="px-3 py-2.5">
                                <p className="font-medium text-ink">{member.user.displayName}</p>
                                <p className="font-mono text-[10px] text-muted-soft">@{member.user.username}</p>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className={cn(
                                  "inline-flex rounded-full border px-2 py-0.5 text-[10px]",
                                  member.status === "ACTIVE" ? "border-success/25 bg-success-soft text-success" : "border-line bg-surface-soft text-muted",
                                )}>{member.status}</span>
                              </td>
                              <td className="max-w-[280px] px-3 py-2.5 text-ink-soft">
                                {Array.isArray(member.labAreaIds) && member.labAreaIds.length > 0 ? member.labAreaIds.map((id) => areaNameById.get(id) ?? id).join("、") : "项目级 / 未指定实验区"}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 text-[10.5px] text-muted">
                                {member.validFrom ? formatDateTime(member.validFrom, "date") : "—"} ~ {member.validTo ? formatDateTime(member.validTo, "date") : "长期"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  );
}
