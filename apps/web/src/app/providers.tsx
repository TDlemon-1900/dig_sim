"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";

/**
 * 全局客户端 Provider：
 * - TanStack Query：staleTime 30s、重试 1 次、窗口聚焦不自动刷新（数字孪生页自行轮询）
 * - Sonner Toaster：右上角、richColors
 */
export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
          mutations: {
            retry: 0,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster
        position="top-right"
        richColors
        closeButton
        duration={3600}
        toastOptions={{
          style: {
            borderRadius: "14px",
            fontFamily: "inherit",
          },
        }}
      />
    </QueryClientProvider>
  );
}
