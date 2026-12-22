import { cn } from "@/lib/cn";

/** 骨架屏块：带轻微流光动画。 */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn("skeleton-shimmer rounded-lg", className)}
      {...props}
    />
  );
}

/** 常用骨架组合：卡片头部 + 内容行。 */
export function SkeletonCard({ className, rows = 3 }: { className?: string; rows?: number }) {
  return (
    <div className={cn("rounded-card border border-line bg-surface p-5 shadow-card", className)}>
      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-4 w-14" />
      </div>
      <div className="mt-5 space-y-3">
        {Array.from({ length: rows }).map((_, index) => (
          <Skeleton key={index} className="h-3.5" style={{ width: `${88 - index * 12}%` }} />
        ))}
      </div>
    </div>
  );
}
