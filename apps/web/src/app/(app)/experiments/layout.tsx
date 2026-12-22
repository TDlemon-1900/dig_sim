import type { Metadata } from "next";

export const metadata: Metadata = { title: "实验管理" };

export default function ExperimentsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
