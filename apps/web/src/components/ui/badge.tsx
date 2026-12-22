import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { TONE_CLASS, TONE_DOT, type StatusStyle, type Tone } from "@/lib/status";

export interface BadgeProps {
  tone?: Tone;
  /** 是否显示状态圆点 */
  dot?: boolean;
  /** 圆点呼吸动画（如运行中/待处理） */
  pulse?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
}

/** 通用胶囊标签：底色 + 文字 + 细边，可选状态圆点。 */
export function Badge({ tone = "neutral", dot = false, pulse = false, children, className, title }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium leading-5 ring-1 ring-inset",
        TONE_CLASS[tone],
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[tone], pulse && "animate-pulse")}
        />
      ) : null}
      {children}
    </span>
  );
}

export interface StatusBadgeProps {
  status: StatusStyle;
  pulse?: boolean;
  className?: string;
  /** 是否用 title 展示状态说明 */
  showDescription?: boolean;
}

/** 由 lib/status 的 StatusStyle 渲染状态胶囊。 */
export function StatusBadge({ status, pulse = false, className, showDescription = true }: StatusBadgeProps) {
  return (
    <Badge
      tone={status.tone}
      dot
      pulse={pulse}
      className={className}
      title={showDescription ? status.description : undefined}
    >
      {status.label}
    </Badge>
  );
}
