"use client";

import { forwardRef, type TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { controlBaseClass } from "@/components/ui/input";
import { useFieldControl } from "@/components/ui/field";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    className,
    invalid,
    required,
    rows = 4,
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
    <textarea
      ref={ref}
      rows={rows}
      required={isRequired || undefined}
      aria-required={isRequired || ariaRequired || undefined}
      aria-invalid={isInvalid ? true : ariaInvalid}
      aria-describedby={describedBy}
      className={cn(controlBaseClass, "min-h-[92px] resize-y px-3 py-2.5 leading-relaxed", className)}
      {...props}
    />
  );
});

Textarea.displayName = "Textarea";
