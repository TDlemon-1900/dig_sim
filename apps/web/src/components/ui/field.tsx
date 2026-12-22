import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/cn";

export interface FieldProps {
  label: ReactNode;
  htmlFor?: string;
  error?: string;
  hint?: ReactNode;
  /** 显示必填星号 */
  required?: boolean;
  /** 显示“选填”标记 */
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

/** 表单字段容器：标签 + 控件 + 提示/错误信息。 */
export function Field({ label, htmlFor, error, hint, required, optional, className, children }: FieldProps) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className="text-[13px] font-medium leading-5 text-ink-soft">
          {label}
          {required ? (
            <span aria-hidden className="ml-0.5 text-danger">
              *
            </span>
          ) : null}
        </label>
        {optional ? <span className="text-[11px] leading-4 text-muted-soft">选填</span> : null}
      </div>
      {children}
      {error ? (
        <p role="alert" className="flex items-start gap-1 text-xs leading-5 text-danger">
          <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p className="text-xs leading-5 text-muted">{hint}</p>
      ) : null}
    </div>
  );
}
