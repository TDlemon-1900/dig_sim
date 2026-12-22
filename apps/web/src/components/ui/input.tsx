"use client";

import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { useFieldControl } from "@/components/ui/field";

/** 表单控件基础样式（Input / Select / Textarea 共用）。 */
export const controlBaseClass =
  "w-full rounded-xl border border-line-strong bg-surface text-sm text-ink placeholder:text-muted-soft shadow-[inset_0_1px_2px_rgba(16,32,27,0.03)] transition-[border-color,box-shadow] duration-150 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 aria-[invalid=true]:border-danger aria-[invalid=true]:focus:border-danger aria-[invalid=true]:focus:ring-danger/15 disabled:cursor-not-allowed disabled:bg-surface-soft disabled:text-muted";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    className,
    invalid,
    required,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
    "aria-required": ariaRequired,
    ...props
  },
  ref,
) {
  const field = useFieldControl();
  const isInvalid = invalid ?? field?.invalid ?? false;
  const isRequired = required ?? field?.required ?? false;
  const describedBy = [field?.describedBy, ariaDescribedBy].filter(Boolean).join(" ") || undefined;

  return (
    <input
      ref={ref}
      required={isRequired || undefined}
      aria-required={isRequired || ariaRequired || undefined}
      aria-invalid={isInvalid ? true : ariaInvalid}
      aria-describedby={describedBy}
      className={cn(controlBaseClass, "h-10 px-3", className)}
      {...props}
    />
  );
});

Input.displayName = "Input";
