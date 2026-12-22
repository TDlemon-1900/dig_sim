"use client";

import { RefreshCw, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";

export interface ErrorStateProps {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
  className?: string;
}

/** 通用错误态：展示错误信息 + 重试按钮。 */
export function ErrorState({
  title = "加载失败",
  message = "暂时无法获取数据，请稍后重试。",
  onRetry,
  retrying = false,
  compact = false,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-danger/15 bg-danger-soft/40 text-center",
        compact ? "px-4 py-6" : "px-6 py-12",
        className,
      )}
    >
      <span
        className={cn(
          "flex items-center justify-center rounded-2xl bg-danger-soft text-danger ring-1 ring-inset ring-danger/10",
          compact ? "h-9 w-9" : "h-11 w-11",
        )}
      >
        <TriangleAlert aria-hidden className={compact ? "h-4 w-4" : "h-5 w-5"} />
      </span>
      <p className={cn("font-medium text-ink", compact ? "mt-2.5 text-[13px]" : "mt-3.5 text-sm")}>{title}</p>
      <p className={cn("max-w-md leading-relaxed text-muted", compact ? "mt-1 text-xs" : "mt-1.5 text-[13px]")}>
        {message}
      </p>
      {onRetry ? (
        <Button
          variant="secondary"
          size="sm"
          className="mt-4"
          onClick={onRetry}
          loading={retrying}
          aria-label="重新加载"
        >
          {!retrying ? <RefreshCw aria-hidden className="h-3.5 w-3.5" /> : null}
          重新加载
        </Button>
      ) : null}
    </div>
  );
}
