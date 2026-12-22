import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { LoginView } from "./login-view";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "登录",
  description: "登录具身智能实验室数字孪生调度平台工作台。",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getSession();
  if (user) redirect("/dashboard");

  const params = await searchParams;
  const expiredRaw = params.expired;
  const expired = Array.isArray(expiredRaw) ? expiredRaw.includes("1") : expiredRaw === "1";

  return <LoginView expired={expired} />;
}
