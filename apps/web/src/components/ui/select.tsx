import { forwardRef, type SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { controlBaseClass } from "@/components/ui/input";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

/** 原生 select（键盘/移动端友好），包一层自定义箭头。 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, invalid, "aria-invalid": ariaInvalid, children, ...props },
  ref,
) {
  return (
    <div className="relative">
      <select
        ref={ref}
        aria-invalid={invalid ? true : ariaInvalid}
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
