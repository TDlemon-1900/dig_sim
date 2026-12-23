import type { Metadata } from "next";

export const metadata: Metadata = { title: "数字孪生调度大屏" };

export default function TwinScreenLayout({ children }: { children: React.ReactNode }) {
  return children;
}
