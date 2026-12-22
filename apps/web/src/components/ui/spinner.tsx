import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

/** 行内加载指示器；按钮内 loading 请直接用 Button 的 loading 属性。 */
export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <span role="status" aria-live="polite" className="inline-flex items-center gap-2 text-xs text-muted">
      <Loader2 aria-hidden className={cn("h-4 w-4 animate-spin text-brand", className)} />
      {label ? <span>{label}</span> : <span className="sr-only">加载中</span>}
    </span>
  );
}
