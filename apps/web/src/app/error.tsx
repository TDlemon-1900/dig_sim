"use client";

import { useEffect } from "react";
import Link from "next/link";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

/** 全局错误边界：渲染异常时提供重试与返回入口。 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[web] 页面渲染异常:", error);
  }, [error]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-6 py-16">
      <div className="w-full max-w-md text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-danger-soft text-danger ring-1 ring-inset ring-danger/10">
          <TriangleAlert aria-hidden className="h-6 w-6" />
        </span>
        <p className="mt-5 font-mono text-[11px] font-medium uppercase tracking-[0.24em] text-danger">
          Runtime Error
        </p>
        <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-ink">页面出现异常</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          工作台在渲染时遇到意外错误。你可以重试当前页面，或返回概览重新进入。
        </p>
        {error.digest ? (
          <p className="mt-2 font-mono text-[11px] text-muted-soft">错误标识：{error.digest}</p>
        ) : null}
        <div className="mt-7 flex items-center justify-center gap-2">
          <button type="button" onClick={reset} className={buttonVariants({ variant: "primary" })}>
            <RefreshCw aria-hidden className="h-4 w-4" />
            重试
          </button>
          <Link href="/dashboard" className={buttonVariants({ variant: "secondary" })}>
            返回概览
          </Link>
        </div>
      </div>
    </div>
  );
}
