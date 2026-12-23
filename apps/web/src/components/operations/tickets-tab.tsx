"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, RefreshCw, ShieldAlert, Ticket, X } from "lucide-react";
import { toast } from "sonner";
import { api, getErrorMessage, type AccessTicketDTO } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";

const STATUS_META: Record<string, { label: string; tone: "warning" | "success" | "danger" | "neutral" | "info" }> = {
  PENDING: { label: "待审批", tone: "warning" },
  APPROVED: { label: "已批准", tone: "success" },
  ACTIVE: { label: "生效中", tone: "success" },
  REJECTED: { label: "已拒绝", tone: "danger" },
  REVOKED: { label: "已撤销", tone: "neutral" },
  EXPIRED: { label: "已过期", tone: "neutral" },
};

type TicketAction = { action: "approve" | "reject" | "revoke"; ticket: AccessTicketDTO; note?: string };

export function TicketsTab() {
  const { hasPermission } = useSession();
  const canApprove = hasPermission("ticket:approve");
  const canRequest = hasPermission("ticket:request");
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const ticketsQuery = useQuery({
    queryKey: ["operations", "tickets", statusFilter],
    queryFn: () => api.tickets.list({ status: statusFilter || undefined, limit: 100 }),
    staleTime: 5_000,
  });
  const tickets = ticketsQuery.data ?? [];

  const mutation = useMutation({
    mutationFn: (variables: TicketAction) => {
      if (variables.action === "approve") return api.tickets.approve(variables.ticket.id, variables.note);
      if (variables.action === "reject") return api.tickets.reject(variables.ticket.id, variables.note ?? "");
      return api.tickets.revoke(variables.ticket.id, variables.note);
    },
    onSuccess: (_data, variables) => {
      const actionLabel = variables.action === "approve" ? "通过" : variables.action === "reject" ? "拒绝" : "撤销";
      toast.success(`工单 ${variables.ticket.ticketNo} 已${actionLabel}`);
      setNotes((prev) => ({ ...prev, [variables.ticket.id]: "" }));
      void queryClient.invalidateQueries({ queryKey: ["operations", "tickets"] });
    },
    onError: (error) => toast.error(getErrorMessage(error, "工单操作失败")),
  });

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title={canApprove ? "权限工单审批" : "我的权限工单"}
        subtitle={canApprove ? "审批人可见全部工单并按状态处理；非自审、白名单、到期与撤销留痕" : "当前账号可查看本人提交的临时权限工单"}
        icon={<Ticket aria-hidden className="h-4 w-4" />}
        action={
          <>
            <label className="sr-only" htmlFor="operations-ticket-status">工单状态</label>
            <select
              id="operations-ticket-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-8 rounded-lg border border-line bg-surface px-2 text-[11.5px] text-ink-soft outline-none focus:border-brand/50"
            >
              <option value="">全部状态</option>
              <option value="PENDING">待审批</option>
              <option value="APPROVED">已批准</option>
              <option value="ACTIVE">生效中</option>
              <option value="REJECTED">已拒绝</option>
              <option value="REVOKED">已撤销</option>
              <option value="EXPIRED">已过期</option>
            </select>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void ticketsQuery.refetch()}
              loading={ticketsQuery.isFetching && !ticketsQuery.isLoading}
            >
              <RefreshCw aria-hidden className="h-3.5 w-3.5" /> 刷新
            </Button>
          </>
        }
      />

      {ticketsQuery.isLoading ? (
        <div className="space-y-3 p-5">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
        </div>
      ) : ticketsQuery.isError ? (
        <div className="p-5">
          <ErrorState
            title="工单加载失败"
            message={getErrorMessage(ticketsQuery.error, "暂时无法获取权限工单。")}
            onRetry={() => void ticketsQuery.refetch()}
            retrying={ticketsQuery.isFetching}
          />
        </div>
      ) : tickets.length === 0 ? (
        <div className="p-5">
          <EmptyState
            icon={Ticket}
            title="暂无权限工单"
            description={
              canRequest && !canApprove
                ? "当前没有你提交的临时权限工单。工单申请 API：POST /api/v1/access-tickets。"
                : "当前筛选条件下没有工单。IMPLEMENTER 可通过工单申请 API 提交临时权限申请。"
            }
          />
        </div>
      ) : (
        <div className="space-y-3 p-5">
          {tickets.map((ticket) => {
            const meta = STATUS_META[ticket.status] ?? { label: ticket.status, tone: "neutral" as const };
            const note = notes[ticket.id] ?? "";
            const pending = ticket.status === "PENDING";
            const revocable = ["PENDING", "APPROVED", "ACTIVE"].includes(ticket.status);
            const busy = mutation.isPending;
            return (
              <article key={ticket.id} className="rounded-xl border border-line bg-surface p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11.5px] font-medium text-ink">{ticket.ticketNo}</span>
                      <Badge tone={meta.tone} dot>{meta.label}</Badge>
                    </div>
                    <p className="mt-2 text-[13px] font-medium text-ink">{ticket.reason}</p>
                  </div>
                  <span className="text-[10.5px] text-muted">申请：{formatDateTime(ticket.requestedAt, "short")}</span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                  <span className="text-muted">授权：</span>
                  {ticket.grants.map((grant) => (
                    <span key={grant.id} className="rounded-md border border-line bg-surface-soft px-1.5 py-0.5 font-mono text-[10px] text-ink-soft">
                      {grant.permissionCode}
                    </span>
                  ))}
                  <span className="ml-2 text-muted">到期：{ticket.expiresAt ? formatDateTime(ticket.expiresAt, "short") : "—"}</span>
                  <span className="ml-2 text-muted-soft">申请人：{ticket.requesterId.slice(0, 8)}…</span>
                </div>

                {ticket.approvalNote ? (
                  <p className="mt-2 rounded-lg bg-surface-soft px-2.5 py-1.5 text-[11px] text-muted">审批备注：{ticket.approvalNote}</p>
                ) : null}

                {canApprove && revocable ? (
                  <div className="mt-3 border-t border-line/70 pt-3">
                    <label className="sr-only" htmlFor={`ticket-note-${ticket.id}`}>审批/撤销备注</label>
                    <textarea
                      id={`ticket-note-${ticket.id}`}
                      value={note}
                      onChange={(event) => setNotes((prev) => ({ ...prev, [ticket.id]: event.target.value }))}
                      rows={2}
                      placeholder={pending ? "审批备注（拒绝时必填）" : "撤销备注（可选）"}
                      className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[11.5px] text-ink outline-none placeholder:text-muted-soft focus:border-brand/50"
                    />
                    <div className="mt-2 flex flex-wrap gap-2">
                      {pending ? (
                        <>
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => mutation.mutate({ action: "approve", ticket, note: note.trim() || undefined })}
                          >
                            <Check aria-hidden className="h-3.5 w-3.5" /> 通过
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={busy || !note.trim()}
                            title={!note.trim() ? "拒绝必须填写原因" : undefined}
                            onClick={() => mutation.mutate({ action: "reject", ticket, note: note.trim() })}
                          >
                            <X aria-hidden className="h-3.5 w-3.5" /> 拒绝
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => mutation.mutate({ action: "revoke", ticket, note: note.trim() || undefined })}
                        >
                          <ShieldAlert aria-hidden className="h-3.5 w-3.5" /> 撤销工单
                        </Button>
                      )}
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
      <div className="border-t border-line/70 px-5 py-3 text-[10.5px] leading-4 text-muted-soft">
        审批人不可审批本人提交的工单；拒绝需填写原因；批准/撤销会按服务端口径撤销 requester 会话（如适用）。第一版界面覆盖审批/拒绝/撤销与筛选，创建工单暂通过 API 完成。
      </div>
    </Card>
  );
}
