"use client";

import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "primary" | "danger" | "warning";
  loading?: boolean;
  error?: string | null;
  onConfirm: () => void;
}

/**
 * 二次确认对话框：统一用于驳回、取消、异常结束、告警状态变更等。
 * 可通过 children 追加备注输入等表单内容；错误信息由 error 传入展示。
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel = "确认",
  cancelLabel = "取消",
  tone = "primary",
  loading = false,
  error,
  onConfirm,
}: ConfirmDialogProps) {
  const confirmVariant = tone === "danger" ? "danger" : "primary";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (loading) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        title={
          <span className="flex items-center gap-2">
            {tone === "danger" ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-danger-soft text-danger">
                <CircleAlert aria-hidden className="h-3.5 w-3.5" />
              </span>
            ) : null}
            {title}
          </span>
        }
        description={description}
        size="sm"
      >
        {children ? <div className="space-y-3">{children}</div> : null}
        {error ? (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft/60 px-3 py-2.5 text-xs leading-5 text-danger-strong"
          >
            <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant={confirmVariant} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
