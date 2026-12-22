import type { Metadata } from "next";

export const metadata: Metadata = { title: "虚拟评测" };

export default function VirtualLayout({ children }: { children: React.ReactNode }) {
  return children;
}
