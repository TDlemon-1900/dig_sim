import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    "bg-brand text-white shadow-[0_1px_0_rgba(255,255,255,0.16)_inset,0_10px_22px_-12px_rgba(15,118,110,0.8)] hover:bg-brand-strong active:bg-brand-strong",
  secondary:
    "border border-line-strong bg-surface text-ink shadow-[0_1px_2px_rgba(16,32,27,0.04)] hover:border-[#b7c4bd] hover:bg-surface-soft",
  outline:
    "border border-line-strong bg-transparent text-ink-soft hover:border-[#b7c4bd] hover:bg-surface hover:text-ink",
  ghost: "bg-transparent text-ink-soft hover:bg-black/[0.045] hover:text-ink",
  danger:
    "bg-danger text-white shadow-[0_1px_0_rgba(255,255,255,0.14)_inset,0_10px_22px_-12px_rgba(184,58,46,0.75)] hover:bg-danger-strong active:bg-danger-strong",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
  md: "h-10 gap-2 rounded-xl px-4 text-sm",
  lg: "h-11 gap-2 rounded-xl px-5 text-sm",
  icon: "h-9 w-9 rounded-xl p-0",
};

export function buttonVariants(options: { variant?: ButtonVariant; size?: ButtonSize } = {}): string {
  const { variant = "primary", size = "md" } = options;
  return cn(
    "inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:pointer-events-none disabled:opacity-50",
    VARIANT_CLASS[variant],
    SIZE_CLASS[size],
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "primary", size = "md", loading = false, disabled, children, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
      {children}
    </button>
  );
});

Button.displayName = "Button";
