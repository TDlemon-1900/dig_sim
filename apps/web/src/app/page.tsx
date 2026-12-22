import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** 根路径：已登录 → /dashboard；未登录 → /login。 */
export default async function RootPage() {
  const user = await getSession();
  redirect(user ? "/dashboard" : "/login");
}
