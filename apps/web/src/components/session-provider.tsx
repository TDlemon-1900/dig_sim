"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { PermissionCode, UserDTO } from "@lab/shared";

interface SessionContextValue {
  user: UserDTO;
  permissions: PermissionCode[];
  hasPermission: (permission: PermissionCode) => boolean;
  hasAnyPermission: (...permissions: PermissionCode[]) => boolean;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** 由 AppShell 注入当前登录用户与权限，供客户端页面做入口显隐。 */
export function SessionProvider({ user, children }: { user: UserDTO; children: ReactNode }) {
  const value = useMemo<SessionContextValue>(() => {
    const permissions = Array.isArray(user.permissions) ? user.permissions : [];
    return {
      user,
      permissions,
      hasPermission: (permission) => permissions.includes(permission),
      hasAnyPermission: (...list) => list.some((permission) => permissions.includes(permission)),
    };
  }, [user]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error("useSession 必须在 SessionProvider 内使用");
  }
  return context;
}
