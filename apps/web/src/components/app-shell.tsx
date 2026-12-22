"use client";

import {
  Fragment,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  LogOut,
  Menu,
  ShieldCheck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  APP_VERSION,
  ROLE_META,
  SAFETY_BOUNDARY_NOTICE,
  type UserDTO,
} from "@lab/shared";
import {
  UNAUTHORIZED_EVENT,
  acknowledgeUnauthorized,
  api,
  getErrorMessage,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateWithWeekday, getInitials } from "@/lib/format";
import {
  isNavActive,
  resolvePageMeta,
  visibleNavItems,
  type NavItem,
} from "@/lib/nav";
import { roleTone } from "@/lib/status";
import { BrandMark } from "@/components/brand-mark";
import { SessionProvider } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/* -------------------------------------------------------------------------- */
/* 顶栏日期：避免 SSR 在 UTC 容器里算成前一天（CR-20）                            */
/* -------------------------------------------------------------------------- */

const subscribeToday = () => () => {};
const getTodayClient = () => formatDateWithWeekday(new Date());
const getTodayServer = () => "";

/* -------------------------------------------------------------------------- */
/* Sidebar                                                                     */
/* -------------------------------------------------------------------------- */

interface SidebarContentProps {
  user: UserDTO;
  navItems: NavItem[];
  pathname: string;
  onNavigate?: () => void;
  onClose?: () => void;
  mobile?: boolean;
}

function SidebarContent({ navItems, pathname, onNavigate, onClose, mobile = false }: SidebarContentProps) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Brand */}
      <div className="flex items-center justify-between gap-2 px-5 pb-4 pt-5">
        <Link
          href="/dashboard"
          onClick={onNavigate}
          className="group flex min-w-0 items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4fd1c0]/60"
        >
          <BrandMark size={38} className="transition-transform duration-200 group-hover:scale-[1.04]" />
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold tracking-[0.02em] text-white">
              具身智能实验室
            </span>
            <span className="mt-0.5 block truncate text-[10px] font-medium uppercase tracking-[0.18em] text-white/55">
              数字孪生调度平台
            </span>
          </span>
        </Link>
        {mobile ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导航菜单"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/60 transition hover:bg-white/10 hover:text-white"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <div className="mx-5 mb-3 h-px bg-white/[0.07]" />

      {/* Nav */}
      <nav aria-label="主导航" className="dark-scroll flex-1 overflow-y-auto px-3 pb-4">
        <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-white/45">
          工作台
        </p>
        <ul className="space-y-1">
          {navItems.map((item) => {
            const active = isNavActive(item, pathname);
            const Icon = item.icon;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4fd1c0]/60",
                    active
                      ? "bg-white/[0.085] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      : "text-white/70 hover:bg-white/[0.045] hover:text-white",
                  )}
                >
                  {active ? (
                    <span
                      aria-hidden
                      className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[#4fd1c0]"
                    />
                  ) : null}
                  <Icon
                    aria-hidden
                    strokeWidth={active ? 2 : 1.8}
                    className={cn(
                      "h-[18px] w-[18px] shrink-0 transition-colors",
                      active ? "text-[#63dbc9]" : "text-white/55 group-hover:text-white/85",
                    )}
                  />
                  <span className="flex-1 truncate">{item.label}</span>
                  {active ? (
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#4fd1c0]/80" />
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>

        {/* Safety boundary */}
        <div className="mt-6 rounded-xl border border-white/[0.07] bg-white/[0.035] p-3.5">
          <div className="flex items-center gap-2 text-white/75">
            <ShieldCheck aria-hidden className="h-3.5 w-3.5 text-[#6fd7c8]" />
            <span className="text-[11px] font-semibold tracking-wide">安全边界</span>
          </div>
          <p className="mt-1.5 text-[10.5px] leading-[1.75] text-white/55">{SAFETY_BOUNDARY_NOTICE}</p>
        </div>
      </nav>

      {/* Footer */}
      <div className="border-t border-white/[0.06] px-5 py-4">
        <div className="flex items-center justify-between text-[10.5px] text-white/50">
          <span className="font-mono tracking-wide">v{APP_VERSION} · 一期脚手架</span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#4fd1c0]/80" />
            内部演示
          </span>
        </div>
        <p className="mt-2 text-[10px] leading-4 text-white/40">
          仅用于本地演示与联调，不连接真实现场控制系统。
        </p>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* AppShell                                                                    */
/* -------------------------------------------------------------------------- */

export function AppShell({ user, children }: { user: UserDTO; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const navItems = visibleNavItems(user.permissions ?? []);
  const pageMeta = resolvePageMeta(pathname ?? "/dashboard");
  const roleMeta = ROLE_META[user.role.code];
  // 服务端快照返回空串，客户端水合后按浏览器本地时区显示当天日期/星期
  const todayText = useSyncExternalStore(subscribeToday, getTodayClient, getTodayServer);

  // 会话过期（客户端请求返回 401）时由 API 层派发事件，这里统一跳转登录页
  useEffect(() => {
    function handleUnauthorized() {
      acknowledgeUnauthorized();
      router.replace("/login?expired=1");
      router.refresh();
    }
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
  }, [router]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api.auth.logout();
      toast.success("已安全退出登录");
      router.replace("/login");
      router.refresh();
    } catch (error) {
      toast.error(getErrorMessage(error, "退出登录失败，请重试"));
      setLoggingOut(false);
    }
  }

  return (
    <SessionProvider user={user}>
      <div className="relative min-h-screen bg-canvas lg:pl-[250px]">
        {/* Desktop sidebar */}
        <aside className="fixed inset-y-0 left-0 z-40 hidden w-[250px] flex-col overflow-hidden bg-sidebar lg:flex">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-lab-grid-dark opacity-40" />
          <div
            aria-hidden
            className="pointer-events-none absolute -left-16 top-1/3 h-56 w-56 rounded-full bg-[#0f766e]/20 blur-3xl"
          />
          <div className="relative flex h-full min-h-0 flex-col">
            <SidebarContent user={user} navItems={navItems} pathname={pathname ?? "/dashboard"} />
          </div>
        </aside>

        {/* Mobile drawer */}
        <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="drawer-overlay fixed inset-0 z-50 bg-[#07110e]/60 backdrop-blur-[3px] lg:hidden" />
            <DialogPrimitive.Content className="drawer-content fixed inset-y-0 left-0 z-50 w-[284px] max-w-[86vw] overflow-hidden border-r border-white/[0.06] bg-sidebar shadow-pop focus:outline-none lg:hidden">
              <DialogPrimitive.Title className="sr-only">导航菜单</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">
                平台主导航与账号信息
              </DialogPrimitive.Description>
              <div aria-hidden className="pointer-events-none absolute inset-0 bg-lab-grid-dark opacity-40" />
              <div className="relative h-full min-h-0">
                <SidebarContent
                  user={user}
                  navItems={navItems}
                  pathname={pathname ?? "/dashboard"}
                  mobile
                  onNavigate={() => setMobileOpen(false)}
                  onClose={() => setMobileOpen(false)}
                />
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>

        {/* Main column */}
        <div className="flex min-h-screen flex-col">
          <header className="sticky top-0 z-30 border-b border-line/70 bg-canvas/85 backdrop-blur-md">
            <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6 xl:px-8">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileOpen(true)}
                  aria-label="打开导航菜单"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-ink-soft shadow-[0_1px_2px_rgba(16,32,27,0.04)] transition hover:bg-surface-soft lg:hidden"
                >
                  <Menu aria-hidden className="h-[18px] w-[18px]" />
                </button>
                <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1.5 text-[13px]">
                  <span className="hidden items-center gap-1.5 text-muted sm:inline-flex">
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand/70" />
                    工作台
                  </span>
                  {pageMeta.crumbs.map((crumb, index) => {
                    const isLast = index === pageMeta.crumbs.length - 1;
                    return (
                      <Fragment key={`${crumb}-${index}`}>
                        {index > 0 || pageMeta.crumbs.length > 0 ? (
                          <ChevronRight
                            aria-hidden
                            className={cn("h-3.5 w-3.5 shrink-0 text-line-strong", index === 0 && "hidden sm:block")}
                          />
                        ) : null}
                        <span
                          className={cn(
                            "truncate",
                            isLast ? "font-semibold text-ink" : "text-muted",
                          )}
                        >
                          {crumb}
                        </span>
                      </Fragment>
                    );
                  })}
                </nav>
              </div>

              <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                <span className="hidden items-center gap-1.5 text-xs tabular-nums text-muted xl:inline-flex">
                  <CalendarDays aria-hidden className="h-3.5 w-3.5" />
                  {todayText ? (
                    <span>{todayText}</span>
                  ) : (
                    <span aria-hidden className="skeleton-shimmer inline-block h-3 w-24 rounded" />
                  )}
                </span>
                <span aria-hidden className="hidden h-5 w-px bg-line xl:block" />
                <Badge tone={roleTone(user.role.code)} dot className="hidden md:inline-flex">
                  {user.role.name}
                </Badge>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label="账号菜单"
                      className="group flex items-center gap-2 rounded-xl border border-transparent py-1 pl-1 pr-1.5 text-left transition hover:border-line hover:bg-surface sm:pr-2"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#1d4a43] to-[#0f766e] text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]">
                        {getInitials(user.displayName)}
                      </span>
                      <span className="hidden min-w-0 sm:block">
                        <span className="block max-w-[112px] truncate text-[13px] font-medium leading-4 text-ink">
                          {user.displayName}
                        </span>
                        <span className="block max-w-[112px] truncate text-[10.5px] leading-4 text-muted">
                          @{user.username}
                        </span>
                      </span>
                      <ChevronDown
                        aria-hidden
                        className="h-3.5 w-3.5 shrink-0 text-muted-soft transition group-data-[state=open]:rotate-180"
                      />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-[252px]">
                    <div className="flex items-center gap-3 px-2.5 pb-2 pt-1.5">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#1d4a43] to-[#0f766e] text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]">
                        {getInitials(user.displayName)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-semibold text-ink">{user.displayName}</p>
                        <p className="truncate text-[11px] text-muted">
                          @{user.username} · {user.role.name}
                        </p>
                      </div>
                    </div>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>
                      角色范围
                      {roleMeta ? <span className="ml-1 text-muted-soft">· {roleMeta.docRole}</span> : null}
                    </DropdownMenuLabel>
                    <p className="px-2.5 pb-2 text-[11px] leading-relaxed text-muted">
                      {roleMeta?.description ?? "按平台分配的权限访问功能。"}
                    </p>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      icon={LogOut}
                      danger
                      disabled={loggingOut}
                      onSelect={(event) => {
                        event.preventDefault();
                        void handleLogout();
                      }}
                    >
                      {loggingOut ? "正在退出…" : "退出登录"}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </header>

          <main className="relative flex-1">
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-[radial-gradient(900px_260px_at_60%_-10%,rgba(15,118,110,0.075),transparent)]"
            />
            <div className="relative mx-auto w-full max-w-[1480px] px-4 pb-14 pt-6 sm:px-6 lg:px-8 lg:pt-8">
              {children}
            </div>
          </main>

          <footer className="mx-auto w-full max-w-[1480px] px-4 pb-8 sm:px-6 lg:px-8">
            <div className="flex flex-col items-center justify-between gap-2 border-t border-line/70 pt-5 text-[11px] text-muted-soft sm:flex-row">
              <span>© 2026 具身智能实验室 · 数字孪生调度平台（一期脚手架）</span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck aria-hidden className="h-3 w-3" />
                平台不替代现场急停与安全联锁
              </span>
            </div>
          </footer>
        </div>
      </div>
    </SessionProvider>
  );
}
