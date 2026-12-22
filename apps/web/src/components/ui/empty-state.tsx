import type { ReactNode } from "react";
import { Inbox, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** 紧凑模式（用于卡片内部的小空态） */
  compact?: boolean;
  className?: string;
}

export function EmptyState({ icon: Icon = Inbox, title, description, action, compact = false, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong/80 bg-surface-soft/60 text-center",
        compact ? "px-4 py-6" : "px-6 py-12",
        className,
      )}
    >
      <span
        className={cn(
          "flex items-center justify-center rounded-2xl bg-brand-tint text-brand/80 ring-1 ring-inset ring-brand/10",
          compact ? "h-9 w-9" : "h-11 w-11",
        )}
      >
        <Icon aria-hidden className={compact ? "h-4 w-4" : "h-5 w-5"} />
      </span>
      <p className={cn("font-medium text-ink-soft", compact ? "mt-2.5 text-[13px]" : "mt-3.5 text-sm")}>{title}</p>
      {description ? (
        <p className={cn("max-w-md leading-relaxed text-muted", compact ? "mt-1 text-xs" : "mt-1.5 text-[13px]")}>
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
