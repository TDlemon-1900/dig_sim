import { cn } from "@/lib/cn";

export interface BrandMarkProps {
  className?: string;
  size?: number;
}

/**
 * 品牌图形 mark：六边形“孪生体” + 三节点拓扑 + 中心枢纽。
 * 纯内联 SVG，无外部资源依赖。
 */
export function BrandMark({ className, size = 40 }: BrandMarkProps) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[12px] bg-gradient-to-br from-[#1c7d71] via-[#0f766e] to-[#0a4e48] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_10px_22px_-12px_rgba(15,118,110,0.9)] ring-1 ring-inset ring-white/10",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 40 40" width={Math.round(size * 0.7)} height={Math.round(size * 0.7)} fill="none" aria-hidden>
        <path
          d="M20 4.8 33.4 12.6v15.6L20 36 6.6 28.2V12.6L20 4.8Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          opacity="0.5"
        />
        <path
          d="M20 10.6v8.6M20 19.2l7.4 4.3M20 19.2l-7.4 4.3"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <circle cx="20" cy="10.6" r="2.7" fill="currentColor" />
        <circle cx="27.4" cy="23.5" r="2.3" fill="currentColor" />
        <circle cx="12.6" cy="23.5" r="2.3" fill="currentColor" />
        <circle cx="20" cy="19.2" r="2.2" fill="#0d1a17" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </span>
  );
}
