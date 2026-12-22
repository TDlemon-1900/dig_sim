"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  ArrowRight,
  CircleAlert,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  MapPinned,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import {
  APP_VERSION,
  ROLE_META,
  SAFETY_BOUNDARY_NOTICE,
  loginSchema,
  type LoginInput,
  type RoleCode,
} from "@lab/shared";
import { ApiError, api, extractFieldErrors } from "@/lib/api";
import { cn } from "@/lib/cn";
import { TONE_DOT, roleTone } from "@/lib/status";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

interface DemoAccount {
  username: string;
  password: string;
  roleCode: RoleCode;
  hint: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  { username: "admin", password: "Admin@12345", roleCode: "ADMIN", hint: "运营 / 账号 / 告警 / 审计\n（不替代现场操作）" },
  { username: "operator", password: "Operator@12345", roleCode: "OPERATOR", hint: "排期 / 完成 / 驳回\n算法审批 / 告警处理" },
  { username: "field", password: "Field@12345", roleCode: "FIELD", hint: "现场中断 / 恢复 / 异常结束\n确认取消 / 设备维护（所辖实验区）" },
  { username: "researcher", password: "Researcher@12345", roleCode: "RESEARCHER", hint: "实验申请 / 算法提交 / 虚拟评测" },
  { username: "experimenter", password: "Experimenter@12345", roleCode: "EXPERIMENTER", hint: "提交实验 / 查看本人进度 / 申请取消" },
  { username: "manager", password: "Manager@12345", roleCode: "MANAGER", hint: "只读：实验 / 设备 / 用户 / 审计" },
];

const FEATURES = [
  {
    icon: Workflow,
    title: "全流程留痕",
    description: "申请、排期、开工、中断核实到归档，状态机与审计记录完整可追溯。",
  },
  {
    icon: MapPinned,
    title: "实验区数字孪生",
    description: "设备、工位与共享区域状态在 2D 地图中实时呈现，异常一眼可见。",
  },
  {
    icon: ShieldCheck,
    title: "安全边界清晰",
    description: "平台负责调度与记录，现场急停、防护与安全联锁始终由现场控制系统执行。",
  },
];

export function LoginView({ expired = false }: { expired?: boolean }) {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    control,
    clearErrors,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: "", password: "" },
    mode: "onTouched",
  });

  const usernameValue = useWatch({ control, name: "username" });
  const activeDemo = DEMO_ACCOUNTS.find((account) => account.username === usernameValue);

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      const { user } = await api.auth.login(values);
      toast.success(`欢迎回来，${user.displayName}`);
      router.replace("/dashboard");
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldErrors = extractFieldErrors(error);
        let hasFieldError = false;
        for (const field of ["username", "password"] as const) {
          if (fieldErrors[field]) {
            setError(field, { type: "server", message: fieldErrors[field] });
            hasFieldError = true;
          }
        }
        if (error.isUnauthorized) {
          setServerError("用户名或密码错误，请检查后重试。");
        } else if (!hasFieldError || error.status === 0 || error.status >= 500) {
          setServerError(error.message || "登录失败，请稍后重试。");
        }
      } else {
        setServerError("登录失败，请稍后重试。");
      }
    }
  });

  function fillDemo(account: DemoAccount) {
    setValue("username", account.username, { shouldValidate: true, shouldDirty: true });
    setValue("password", account.password, { shouldValidate: true, shouldDirty: true });
    clearErrors(["username", "password"]);
    setServerError(null);
  }

  return (
    <div className="flex min-h-screen flex-col bg-canvas lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.06fr)]">
      {/* ----------------------------- 左侧品牌区 ----------------------------- */}
      <aside className="relative hidden overflow-hidden bg-sidebar text-white lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
        <div aria-hidden className="absolute inset-0 bg-lab-grid-dark opacity-60" />
        <div aria-hidden className="absolute inset-0 bg-hero-glow" />
        <svg
          aria-hidden
          viewBox="0 0 560 560"
          className="pointer-events-none absolute -bottom-24 -right-28 h-[560px] w-[560px] opacity-[0.55]"
        >
          <defs>
            <radialGradient id="login-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="280" cy="280" r="230" fill="url(#login-glow)" />
          <circle cx="280" cy="280" r="228" fill="none" stroke="rgba(255,255,255,0.10)" strokeDasharray="3 8" />
          <circle cx="280" cy="280" r="176" fill="none" stroke="rgba(255,255,255,0.10)" />
          <circle cx="280" cy="280" r="122" fill="none" stroke="rgba(255,255,255,0.09)" strokeDasharray="2 6" />
          <path d="M40 280h480M280 40v480" stroke="rgba(255,255,255,0.06)" />
          <g stroke="rgba(95,214,197,0.5)" strokeWidth="1.3">
            <path d="M280 280 388 168M280 280 160 388M280 280 428 366M280 280 210 150" />
          </g>
          <g fill="#5fd6c5">
            <circle cx="388" cy="168" r="5" />
            <circle cx="160" cy="388" r="4" />
            <circle cx="428" cy="366" r="3.5" />
            <circle cx="210" cy="150" r="3.5" />
          </g>
          <circle cx="280" cy="280" r="9" fill="#0d1a17" stroke="#6fe0cf" strokeWidth="2" />
          <text x="404" y="152" fill="rgba(255,255,255,0.38)" fontSize="11" fontFamily="monospace" letterSpacing="1.5">
            AREA-A / LIVE
          </text>
          <text x="132" y="414" fill="rgba(255,255,255,0.3)" fontSize="11" fontFamily="monospace" letterSpacing="1.5">
            ST-A1 / READY
          </text>
          <text x="404" y="392" fill="rgba(255,255,255,0.3)" fontSize="11" fontFamily="monospace" letterSpacing="1.5">
            SYNC · 15s
          </text>
        </svg>

        <div className="relative z-10 flex h-full flex-col justify-between p-10 xl:p-14">
          {/* Brand */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <BrandMark size={42} />
              <div>
                <p className="text-[15px] font-semibold tracking-[0.02em]">具身智能实验室</p>
                <p className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.2em] text-white/55">
                  数字孪生调度平台
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-medium tracking-wide text-white/55">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#4fd1c0]" />
              一期脚手架 · 本地演示
            </span>
          </div>

          {/* Value proposition */}
          <div className="max-w-[480px] py-10">
            <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#7ee7d8]">
              <span aria-hidden className="h-1 w-5 rounded-full bg-[#4fd1c0]" />
              Embodied AI Lab · Digital Twin
            </p>
            <h1 className="mt-5 text-[34px] font-semibold leading-[1.25] tracking-tight text-white xl:text-[40px]">
              让每一次实验运行，
              <br />
              在<span className="text-[#7ee7d8]">数字孪生</span>中清晰可见。
            </h1>
            <p className="mt-5 max-w-[420px] text-[14px] leading-[1.9] text-white/55">
              从实验申请、排期开工到现场反馈与虚拟评测，一屏掌握实验室的设备、工位与实验运行状态。
            </p>

            <ul className="mt-9 space-y-4">
              {FEATURES.map((feature) => (
                <li key={feature.title} className="flex items-start gap-3.5">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#6fd7c8] ring-1 ring-inset ring-white/[0.08]">
                    <feature.icon aria-hidden className="h-4 w-4" />
                  </span>
                  <div>
                    <p className="text-[13px] font-medium text-white/90">{feature.title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-white/55">{feature.description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {/* Safety boundary + version */}
          <div>
            <div className="max-w-[480px] rounded-2xl border border-white/[0.08] bg-white/[0.035] p-4 backdrop-blur-sm">
              <div className="flex items-center gap-2 text-white/70">
                <ShieldCheck aria-hidden className="h-4 w-4 text-[#6fd7c8]" />
                <span className="text-[11px] font-semibold tracking-wide">安全边界说明</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-[1.8] text-white/55">{SAFETY_BOUNDARY_NOTICE}</p>
            </div>
            <div className="mt-5 flex items-center justify-between text-[10.5px] text-white/45">
              <span className="font-mono tracking-wide">v{APP_VERSION} · 一期脚手架</span>
              <span>仅用于本地演示与联调</span>
            </div>
          </div>
        </div>
      </aside>

      {/* ----------------------------- 右侧登录区 ----------------------------- */}
      <main className="relative flex min-h-screen flex-1 flex-col">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(760px_380px_at_85%_-5%,rgba(15,118,110,0.08),transparent)]"
        />

        {/* 移动端品牌条 */}
        <div className="relative overflow-hidden bg-sidebar px-6 pb-7 pt-6 text-white lg:hidden">
          <div aria-hidden className="absolute inset-0 bg-lab-grid-dark opacity-50" />
          <div aria-hidden className="absolute -right-10 -top-16 h-44 w-44 rounded-full bg-[#0f766e]/30 blur-3xl" />
          <div className="relative flex items-center gap-3">
            <BrandMark size={38} />
            <div>
              <p className="text-[15px] font-semibold tracking-[0.02em]">具身智能实验室</p>
              <p className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.2em] text-white/55">
                数字孪生调度平台
              </p>
            </div>
          </div>
          <p className="relative mt-4 text-[13px] leading-relaxed text-white/55">
            从实验申请到虚拟评测，一屏掌握实验室运行状态。
          </p>
        </div>

        <div className="relative flex flex-1 flex-col justify-center px-5 py-9 sm:px-10 sm:py-12 lg:px-14 xl:px-20">
          <div className="mx-auto w-full max-w-[480px]">
            <div className="mb-7">
              <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-brand">
                <span aria-hidden className="h-1 w-4 rounded-full bg-brand" />
                Sign In
              </p>
              <h2 className="mt-2.5 text-[27px] font-semibold tracking-tight text-ink sm:text-[30px]">
                登录工作台
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                使用平台分配的账号进入调度工作台，查看实验、设备与孪生地图。
              </p>
            </div>

            <div className="rounded-2xl border border-line bg-surface p-6 shadow-card sm:p-7">
              <form onSubmit={onSubmit} noValidate className="space-y-4.5">
                {expired && !serverError ? (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-xl border border-amber/20 bg-amber-soft/70 px-3.5 py-2.5 text-xs leading-5 text-amber-strong"
                  >
                    <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>登录状态已过期，请重新登录后继续操作。</span>
                  </div>
                ) : null}

                {serverError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft/70 px-3.5 py-2.5 text-xs leading-5 text-danger-strong"
                  >
                    <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{serverError}</span>
                  </div>
                ) : null}

                <Field label="用户名" htmlFor="username" error={errors.username?.message} required>
                  <Input
                    id="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="请输入用户名，如 admin"
                    invalid={Boolean(errors.username)}
                    {...register("username")}
                  />
                </Field>

                <Field label="密码" htmlFor="password" error={errors.password?.message} required>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      placeholder="请输入密码"
                      className="pr-11"
                      invalid={Boolean(errors.password)}
                      {...register("password")}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((value) => !value)}
                      aria-label={showPassword ? "隐藏密码" : "显示密码"}
                      aria-pressed={showPassword}
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-soft transition hover:bg-surface-soft hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                    >
                      {showPassword ? (
                        <EyeOff aria-hidden className="h-4 w-4" />
                      ) : (
                        <Eye aria-hidden className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </Field>

                <Button type="submit" size="lg" className="mt-1 w-full" loading={isSubmitting}>
                  {!isSubmitting ? <LogIn aria-hidden className="h-4 w-4" /> : null}
                  {isSubmitting ? "正在登录…" : "进入工作台"}
                  {!isSubmitting ? <ArrowRight aria-hidden className="h-4 w-4 opacity-70" /> : null}
                </Button>

                <p className="text-center text-[11px] leading-5 text-muted-soft">
                  登录即表示你已了解：演示环境仅用于本地脚手架验证。
                </p>
              </form>
            </div>

            {/* Demo accounts */}
            <section className="mt-7" aria-labelledby="demo-accounts-title">
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h3 id="demo-accounts-title" className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                    <KeyRound aria-hidden className="h-3.5 w-3.5 text-brand" />
                    演示账号
                  </h3>
                  <p className="mt-0.5 text-[11px] text-muted">
                    点击下方卡片自动填充用户名与密码，再点击“进入工作台”。
                  </p>
                </div>
                <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] text-muted-soft">
                  点击填充
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((account) => {
                  const roleName = ROLE_META[account.roleCode].name;
                  const active = activeDemo?.username === account.username;
                  return (
                    <button
                      key={account.username}
                      type="button"
                      onClick={() => fillDemo(account)}
                      aria-pressed={active}
                      title={`填充 ${roleName} 演示账号`}
                      className={cn(
                        "group flex items-start gap-2.5 rounded-xl border bg-surface px-3 py-2.5 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                        active
                          ? "border-brand/50 bg-brand-tint shadow-[0_8px_20px_-14px_rgba(15,118,110,0.55)]"
                          : "border-line hover:border-brand/35 hover:bg-surface-soft",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "mt-1.5 h-2 w-2 shrink-0 rounded-full ring-2 ring-white",
                          TONE_DOT[roleTone(account.roleCode)],
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-[12.5px] font-medium text-ink">{roleName}</span>
                          <span className="shrink-0 font-mono text-[10px] text-muted-soft group-hover:text-brand">
                            {account.username}
                          </span>
                        </span>
                        <span
                          className="mt-0.5 line-clamp-2 block whitespace-pre-line text-[10.5px] leading-4 text-muted"
                          title={account.hint.replace(/\n/g, " ")}
                        >
                          {account.hint}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-muted-soft">
                <ShieldCheck aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand/60" />
                演示环境账号，仅用于本地脚手架；请勿用于生产环境，也不要将账号密码写入日志或截图。
              </p>
            </section>

            <p className="mt-8 text-center text-[10.5px] text-muted-soft lg:hidden">
              具身智能实验室数字孪生调度平台 · 一期脚手架 v{APP_VERSION}
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
