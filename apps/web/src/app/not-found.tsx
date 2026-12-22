import Link from "next/link";
import type { Metadata } from "next";
import { Compass } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { BrandMark } from "@/components/brand-mark";

export const metadata: Metadata = {
  title: "页面未找到",
};

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-6 py-16">
      <div className="w-full max-w-md text-center">
        <div className="flex justify-center">
          <BrandMark size={48} />
        </div>
        <p className="mt-6 font-mono text-[11px] font-medium uppercase tracking-[0.24em] text-brand">
          404 · Signal Lost
        </p>
        <h1 className="mt-2 text-[26px] font-semibold tracking-tight text-ink">页面未找到</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          该地址不存在、已被移动，或当前账号无可见入口。请返回工作台继续操作。
        </p>
        <div className="mt-7 flex items-center justify-center gap-2">
          <Link href="/dashboard" className={buttonVariants({ variant: "primary" })}>
            <Compass aria-hidden className="h-4 w-4" />
            返回概览
          </Link>
          <Link href="/login" className={buttonVariants({ variant: "secondary" })}>
            前往登录
          </Link>
        </div>
        <p className="mt-10 text-[11px] text-muted-soft">具身智能实验室数字孪生调度平台 · 一期脚手架</p>
      </div>
    </div>
  );
}
