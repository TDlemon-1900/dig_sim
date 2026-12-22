import type { Metadata } from "next";

export const metadata: Metadata = { title: "数字孪生" };

export default function TwinLayout({ children }: { children: React.ReactNode }) {
  return children;
}
