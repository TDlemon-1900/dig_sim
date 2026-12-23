import {
  Activity,
  Boxes,
  BrainCircuit,
  ClipboardList,
  Cpu,
  FlaskConical,
  LayoutDashboard,
  ListOrdered,
  Map as MapIcon,
  type LucideIcon,
} from "lucide-react";
import type { PermissionCode } from "@lab/shared";

export interface NavItem {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** 需要同时具备的权限（为空表示登录即可见） */
  permissions?: PermissionCode[];
  /** 具备任一权限即可见 */
  anyOf?: PermissionCode[];
}

export const NAV_ITEMS: NavItem[] = [
  {
    href: "/dashboard",
    label: "概览",
    description: "运行总览与待办",
    icon: LayoutDashboard,
  },
  {
    href: "/workbench",
    label: "我的工作台",
    description: "按角色查看待办与下一步",
    icon: ClipboardList,
    permissions: ["experiment:read"],
  },
  {
    href: "/experiments",
    label: "实验管理",
    description: "申请、排期与执行记录",
    icon: FlaskConical,
    permissions: ["experiment:read"],
  },
  {
    href: "/devices",
    label: "设备与工位",
    description: "设备台账与维护状态",
    icon: Cpu,
    permissions: ["device:read"],
  },
  {
    href: "/scheduling",
    label: "调度中心",
    description: "队列、优先级、预约与维护",
    icon: ListOrdered,
    permissions: ["experiment:read"],
  },
  {
    href: "/twin/screen",
    label: "调度仿真大屏",
    description: "数字孪生 · 实时调度推演",
    icon: MapIcon,
    permissions: ["device:read"],
  },
  {
    href: "/virtual",
    label: "虚拟评测",
    description: "批量评测与失败分析",
    icon: Boxes,
    permissions: ["virtual:read"],
  },
  {
    href: "/algorithms",
    label: "算法与资料",
    description: "算法版本与审批",
    icon: BrainCircuit,
    permissions: ["algorithm:read"],
  },
  {
    href: "/operations",
    label: "运营管理",
    description: "用户、告警与审计台账",
    icon: Activity,
    anyOf: ["ops:read", "user:read", "alerts:read", "audit:read"],
  },
];

export function canAccessNavItem(item: NavItem, permissions: readonly string[]): boolean {
  if (item.anyOf && item.anyOf.length > 0) {
    return item.anyOf.some((permission) => permissions.includes(permission));
  }
  if (item.permissions && item.permissions.length > 0) {
    return item.permissions.every((permission) => permissions.includes(permission));
  }
  return true;
}

export function visibleNavItems(permissions: readonly string[]): NavItem[] {
  return NAV_ITEMS.filter((item) => canAccessNavItem(item, permissions));
}

export function isNavActive(item: NavItem, pathname: string): boolean {
  if (item.href === "/dashboard") {
    return pathname === "/dashboard" || pathname === "/";
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export interface PageMeta {
  crumbs: string[];
  nav?: NavItem;
}

/** 由路径推导顶栏面包屑；未匹配时回退到“工作台”。 */
export function resolvePageMeta(pathname: string): PageMeta {
  const nav = NAV_ITEMS.find((item) => isNavActive(item, pathname));

  if (pathname === "/dashboard" || pathname === "/") {
    return { crumbs: ["概览"], nav };
  }
  if (pathname === "/workbench") {
    return { crumbs: ["我的工作台"], nav };
  }
  if (pathname === "/experiments") {
    return { crumbs: ["实验管理"], nav };
  }
  if (pathname === "/experiments/new") {
    return { crumbs: ["实验管理", "新建实验"], nav };
  }
  if (pathname.startsWith("/experiments/")) {
    return { crumbs: ["实验管理", "实验详情"], nav };
  }
  if (pathname === "/devices") {
    return { crumbs: ["设备与工位"], nav };
  }
  if (pathname === "/scheduling") {
    return { crumbs: ["调度中心"], nav };
  }
  if (pathname === "/twin") {
    return { crumbs: ["数字孪生", "资源实况地图"], nav };
  }
  if (pathname === "/twin/screen") {
    return { crumbs: ["数字孪生", "调度仿真大屏"], nav };
  }
  if (pathname === "/virtual") {
    return { crumbs: ["虚拟评测"], nav };
  }
  if (pathname === "/algorithms") {
    return { crumbs: ["算法与资料"], nav };
  }
  if (pathname === "/operations") {
    return { crumbs: ["运营管理"], nav };
  }
  return { crumbs: ["工作台"], nav };
}
