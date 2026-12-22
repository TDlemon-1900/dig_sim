import { forwardRef, type TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { controlBaseClass } from "@/components/ui/input";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, invalid, "aria-invalid": ariaInvalid, rows = 4, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid ? true : ariaInvalid}
      className={cn(controlBaseClass, "min-h-[92px] resize-y px-3 py-2.5 leading-relaxed", className)}
      {...props}
    />
  );
});

Textarea.displayName = "Textarea";
