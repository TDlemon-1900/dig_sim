"use client";

import { forwardRef, type SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { controlBaseClass } from "@/components/ui/input";
import { useFieldControl } from "@/components/ui/field";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

/** 原生 select（键盘/移动端友好），包一层自定义箭头；自动关联 Field 的错误/提示与必填语义。 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  {
    className,
    invalid,
    required,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
    "aria-required": ariaRequired,
    children,
    ...props
  },
  ref,
) {
  const field = useFieldControl();
  const isInvalid = invalid ?? field?.invalid ?? false;
  const isRequired = required ?? field?.required ?? false;
  const describedBy = [field?.describedBy, ariaDescribedBy].filter(Boolean).join(" ") || undefined;

  return (
    <div className="relative">
      <select
        ref={ref}
        required={isRequired || undefined}
        aria-required={isRequired || ariaRequired || undefined}
        aria-invalid={isInvalid ? true : ariaInvalid}
        aria-describedby={describedBy}
        className={cn(controlBaseClass, "h-10 cursor-pointer appearance-none truncate pl-3 pr-9", className)}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft"
      />
    </div>
  );
});

Select.displayName = "Select";
