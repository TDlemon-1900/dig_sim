import type { Metadata } from "next";

export const metadata: Metadata = { title: "运营管理" };

export default function OperationsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
