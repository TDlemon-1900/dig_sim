import type { Metadata } from "next";

export const metadata: Metadata = { title: "概览" };

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return children;
}
