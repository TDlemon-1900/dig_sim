import type { Metadata } from "next";

export const metadata: Metadata = { title: "调度中心" };

export default function SchedulingLayout({ children }: { children: React.ReactNode }) {
  return children;
}
