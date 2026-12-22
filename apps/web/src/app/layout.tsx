import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "./providers";

const APP_TITLE = "具身智能实验室数字孪生调度平台";

export const metadata: Metadata = {
  title: {
    default: APP_TITLE,
    template: `%s · ${APP_TITLE}`,
  },
  description:
    "面向具身智能实验室的实验申请、排期、现场执行、数字孪生与虚拟评测一体化调度平台。",
  applicationName: APP_TITLE,
  keywords: ["具身智能", "实验室", "数字孪生", "实验调度", "虚拟评测"],
};

export const viewport: Viewport = {
  themeColor: "#0d1a17",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
