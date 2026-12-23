import type { ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { PERMISSION_META, type PermissionCode } from "@lab/shared";
import { cn } from "@/lib/cn";

export interface PermissionDeniedProps {
  title?: string;
  description?: ReactNode;
  /** 所需权限（中文说明或权限码） */
  required?: string[];
  action?: ReactNode;
  className?: string;
}

/** 无权限占位面板。 */
export function PermissionDenied({
  title = "当前账号无权访问",
  description = "该功能受角色权限控制。如需使用，请联系平台管理员或实验运营负责人调整账号权限。",
  required,
  action,
  className,
}: PermissionDeniedProps) {
  return (
    <div
      className={cn(
        "flex min-h-[380px] flex-col items-center justify-center rounded-card border border-dashed border-line-strong bg-surface px-6 py-14 text-center shadow-card",
        className,
      )}
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-soft text-amber-strong ring-1 ring-inset ring-amber/15">
        <ShieldAlert aria-hidden className="h-5 w-5" />
      </span>
      <h2 className="mt-4 text-base font-semibold text-ink">{title}</h2>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">{description}</p>
      {required && required.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
          <span className="text-[11px] text-muted-soft">需要以下权限</span>
          {required.map((item) => (
            <span
              key={item}
              className="rounded-md border border-line bg-surface-soft px-2 py-0.5 text-[10.5px] text-ink-soft"
            >
              {PERMISSION_META[item as PermissionCode] ?? item}
            </span>
          ))}
        </div>
      ) : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}
