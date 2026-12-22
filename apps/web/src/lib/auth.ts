/**
 * 服务端会话读取（仅可在 Server Component / Route Handler 中使用）。
 * 通过 httpOnly Cookie `lab_session` 经 Next rewrite / 内网地址向 API 校验当前用户。
 */
import { cookies } from "next/headers";
import { API_ROUTES, type UserDTO } from "@lab/shared";

const API_PREFIX = "/api/v1";

export function getApiInternalUrl(): string {
  return (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/$/, "");
}

function extractUser(payload: unknown): UserDTO | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const data = record.data;
  if (typeof data === "object" && data !== null) {
    const dataRecord = data as Record<string, unknown>;
    const nestedUser = dataRecord.user;
    if (typeof nestedUser === "object" && nestedUser !== null) {
      const user = nestedUser as Record<string, unknown>;
      if (typeof user.id === "string" && typeof user.username === "string") {
        return user as unknown as UserDTO;
      }
    }
    if (typeof dataRecord.id === "string" && typeof dataRecord.username === "string") {
      return dataRecord as unknown as UserDTO;
    }
  }
  return null;
}

/**
 * 读取当前登录用户；未登录、Cookie 缺失或后端不可达时返回 null。
 * 不抛错，便于页面在构建期 / 后端未启动时安全降级到登录页。
 */
export async function getSession(): Promise<UserDTO | null> {
  let cookieHeader = "";
  try {
    const store = await cookies();
    cookieHeader = store
      .getAll()
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
  } catch {
    return null;
  }

  if (!cookieHeader) return null;

  try {
    const response = await fetch(`${getApiInternalUrl()}${API_PREFIX}${API_ROUTES.me}`, {
      method: "GET",
      headers: {
        cookie: cookieHeader,
        accept: "application/json",
      },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const json: unknown = await response.json();
    return extractUser(json);
  } catch {
    return null;
  }
}
