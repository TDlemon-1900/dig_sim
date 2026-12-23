import type { Metadata } from "next";

export const metadata: Metadata = { title: "角色工作台" };

export default function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
