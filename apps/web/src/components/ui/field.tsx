"use client";

import { createContext, useContext, useId, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/cn";

/** 由 Field 注入到 Input/Select/Textarea 的无障碍属性（错误/提示关联、必填、非法态）。 */
export interface FieldControlA11y {
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
}

const FieldControlContext = createContext<FieldControlA11y | null>(null);

/** 表单控件读取所在 Field 的无障碍上下文；不在 Field 内时返回 null。 */
export function useFieldControl(): FieldControlA11y | null {
  return useContext(FieldControlContext);
}

export interface FieldProps {
  label: ReactNode;
  htmlFor?: string;
  error?: string;
  hint?: ReactNode;
  /** 显示必填星号，并让控件自动带 required / aria-required */
  required?: boolean;
  /** 显示“选填”标记 */
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 表单字段容器：标签 + 控件 + 提示/错误信息。
 * 通过 useId 生成错误/提示 id，并由 FieldControlContext 自动关联到 Input/Select/Textarea
 * 的 aria-describedby / aria-invalid / required / aria-required（D8 CR-19）。
 */
export function Field({ label, htmlFor, error, hint, required, optional, className, children }: FieldProps) {
  const autoId = useId();
  const errorId = `${autoId}-error`;
  const hintId = `${autoId}-hint`;
  const describedBy = error ? errorId : hint ? hintId : undefined;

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
      <FieldControlContext.Provider
        value={{ describedBy, invalid: Boolean(error), required: Boolean(required) }}
      >
        {children}
      </FieldControlContext.Provider>
      {error ? (
        <p id={errorId} role="alert" className="flex items-start gap-1 text-xs leading-5 text-danger">
          <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs leading-5 text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
