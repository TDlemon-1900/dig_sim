"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Clock,
  FileText,
  FlaskConical,
  Info,
  Layers,
  ListChecks,
  ShieldCheck,
  Sparkles,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import {
  EXPERIMENT_PRIORITIES,
  EXPERIMENT_PRIORITY_META,
  createExperimentApplicationSchema,
  type CreateExperimentApplicationInput,
  type ExperimentPriority,
  type ExperimentTemplateDTO,
  type FlowVersionDTO,
} from "@lab/shared";
import {
  api,
  extractFieldErrors,
  getErrorMessage,
  isApiError,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, localDateTimeToIso } from "@/lib/format";
import {
  algorithmStatusStyle,
  flowVersionStatusStyle,
  formatPriority,
  priorityStyle,
} from "@/lib/status";
import { useSession } from "@/components/session-provider";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { PermissionDenied } from "@/components/ui/permission-denied";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";

type FormInput = z.input<typeof createExperimentApplicationSchema>;
type FormOutput = z.output<typeof createExperimentApplicationSchema>;

const FORM_FIELDS: ReadonlyArray<keyof FormInput> = [
  "name",
  "templateId",
  "flowVersionId",
  "algorithmVersionId",
  "sampleId",
  "labAreaId",
  "priority",
  "plannedStartAt",
  "note",
];

function publishedFlowVersions(template: ExperimentTemplateDTO | undefined): FlowVersionDTO[] {
  if (!template) return [];
  return template.flowVersions.filter((version) => version.status === "PUBLISHED");
}

function NewExperimentSkeleton() {
  return (
    <div className="grid gap-5 lg:grid-cols-12">
      <div className="space-y-5 lg:col-span-8">
        <div className="rounded-card border border-line bg-surface p-5 shadow-card">
          <Skeleton className="h-4 w-32" />
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className={index === 0 ? "sm:col-span-2" : undefined}>
                <Skeleton className="h-3 w-20" />
                <Skeleton className="mt-2 h-10 w-full" />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="lg:col-span-4">
        <div className="rounded-card border border-line bg-surface p-5 shadow-card">
          <Skeleton className="h-4 w-28" />
          <div className="mt-5 space-y-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-4" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function NewExperimentPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { hasPermission } = useSession();
  const canCreate = hasPermission("experiment:create");

  const [serverError, setServerError] = useState<string | null>(null);

  const lookupsQuery = useQuery({
    queryKey: ["lookups"],
    queryFn: () => api.lookups.get(),
    staleTime: 5 * 60_000,
  });

  const {
    register,
    handleSubmit,
    control,
    setValue,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(createExperimentApplicationSchema),
    defaultValues: {
      name: "",
      templateId: "",
      flowVersionId: "",
      algorithmVersionId: "",
      sampleId: "",
      labAreaId: "",
      priority: "P2",
      plannedStartAt: "",
      note: "",
    },
    mode: "onTouched",
  });

  const nameValue = useWatch({ control, name: "name" });
  const templateId = useWatch({ control, name: "templateId" });
  const flowVersionId = useWatch({ control, name: "flowVersionId" });
  const algorithmVersionId = useWatch({ control, name: "algorithmVersionId" });
  const sampleId = useWatch({ control, name: "sampleId" });
  const labAreaId = useWatch({ control, name: "labAreaId" });
  const priority = useWatch({ control, name: "priority" });
  const plannedStartAt = useWatch({ control, name: "plannedStartAt" });
  const note = useWatch({ control, name: "note" });

  const lookups = lookupsQuery.data;
  const templates = lookups?.templates ?? [];
  const approvedAlgorithms = (lookups?.algorithms ?? []).filter((item) => item.status === "APPROVED");
  const samples = lookups?.samples ?? [];
  const labAreas = lookups?.labAreas ?? [];

  const selectedTemplate = templates.find((item) => item.id === templateId);
  const availableFlowVersions = publishedFlowVersions(selectedTemplate);
  const selectedFlowVersion = availableFlowVersions.find((item) => item.id === flowVersionId);
  const selectedAlgorithm = approvedAlgorithms.find((item) => item.id === algorithmVersionId);
  const selectedSample = samples.find((item) => item.id === sampleId);
  const selectedArea = labAreas.find((item) => item.id === labAreaId);
  const selectedPriority: ExperimentPriority = priority ?? "P2";

  const canSubmit = Boolean(templates.length > 0 && approvedAlgorithms.length > 0);

  function handleTemplateChange(nextId: string) {
    const template = templates.find((item) => item.id === nextId);
    const published = publishedFlowVersions(template);
    const preferred =
      published.find((version) => version.id === template?.currentFlowVersionId) ?? published[0];
    setValue("templateId", nextId, { shouldValidate: true, shouldDirty: true });
    setValue("flowVersionId", preferred?.id ?? "", { shouldValidate: true, shouldDirty: true });
    clearErrors(["templateId", "flowVersionId"]);
  }

  function handleCancel() {
    router.push("/experiments");
  }

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      const payload: CreateExperimentApplicationInput = {
        name: values.name.trim(),
        templateId: values.templateId,
        flowVersionId: values.flowVersionId,
        algorithmVersionId: values.algorithmVersionId,
        sampleId: values.sampleId,
        labAreaId: values.labAreaId,
        priority: values.priority,
        plannedStartAt: localDateTimeToIso(values.plannedStartAt),
        note: values.note?.trim() || undefined,
      };
      const created = await api.experiments.create(payload);
      void queryClient.invalidateQueries({ queryKey: ["experiments"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("实验申请已提交，进入待排期", {
        description: "排期与开工将由实验运营负责人安排，可在详情页跟踪进度。",
      });
      router.push(`/experiments/${created.id}`);
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      let mapped = false;
      for (const [rawField, message] of Object.entries(fieldErrors)) {
        const key = rawField.split(".").pop() ?? rawField;
        if ((FORM_FIELDS as readonly string[]).includes(key)) {
          setError(key as keyof FormInput, { type: "server", message });
          mapped = true;
        }
      }
      const message = getErrorMessage(error, "提交实验申请失败，请稍后重试。");
      setServerError(message);
      if (!mapped || !isApiError(error) || error.status !== 400) {
        toast.error(message);
      }
    }
  });

  if (!canCreate) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Experiments"
          title="新建实验申请"
          description="提交新的实机实验申请，提交后进入待排期状态。"
        />
        <PermissionDenied
          title="当前账号无创建实验权限"
          description="创建实验申请需要 experiment:create 权限。可联系实验运营负责人或平台管理员开通，或返回实验列表查看已有申请。"
          required={["experiment:create"]}
          action={
            <Link href="/experiments" className={buttonVariants({ variant: "secondary", size: "md" })}>
              <ArrowLeft aria-hidden className="h-4 w-4" />
              返回实验列表
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Link
        href="/experiments"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition hover:text-brand"
      >
        <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
        返回实验列表
      </Link>

      <PageHeader
        eyebrow="New Application"
        title="新建实验申请"
        icon={<FlaskConical aria-hidden className="h-5 w-5" />}
        description="选择实验模板、已发布流程版本与已批准算法版本，填写样件与实验区信息。提交后进入待排期，排期与开工由实验运营负责人操作。"
      />

      <div className="flex items-start gap-2.5 rounded-xl border border-brand/15 bg-brand-tint px-4 py-3 text-[12.5px] leading-relaxed text-brand-strong">
        <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <p className="font-medium">提交前请确认</p>
          <p className="mt-0.5 text-[12px] text-brand-strong/80">
            流程版本仅可使用“已发布”版本；算法版本仅可使用“已批准”版本。提交后进入
            <span className="mx-0.5 font-semibold">待排期</span>
            状态，排期、开工、驳回由实验运营负责人处理；取消申请需按状态机流转。
          </p>
        </div>
      </div>

      {lookupsQuery.isLoading ? (
        <NewExperimentSkeleton />
      ) : lookupsQuery.isError ? (
        <ErrorState
          title="表单选项加载失败"
          message={getErrorMessage(lookupsQuery.error, "暂时无法获取实验模板、算法版本等选项，请稍后重试。")}
          onRetry={() => void lookupsQuery.refetch()}
          retrying={lookupsQuery.isFetching}
        />
      ) : !lookups ? (
          <EmptyState title="暂无可用选项" description="当前没有可选的模板、算法版本与样件，请稍后重试或联系管理员。" />
      ) : (
        <form onSubmit={onSubmit} noValidate>
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Form */}
            <div className="space-y-5 lg:col-span-8">
              {serverError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-danger/15 bg-danger-soft/70 px-4 py-3 text-[12.5px] leading-relaxed text-danger-strong"
                >
                  <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-medium">提交失败</p>
                    <p className="mt-0.5">{serverError}</p>
                  </div>
                </div>
              ) : null}

              {templates.length === 0 || approvedAlgorithms.length === 0 ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber/20 bg-amber-soft/70 px-4 py-3 text-[12.5px] leading-relaxed text-amber-strong">
                  <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-medium">暂不满足提交条件</p>
                    <ul className="mt-1 list-inside list-disc space-y-0.5 text-[12px]">
                      {templates.length === 0 ? <li>当前没有可用的实验模板，请联系研发人员维护模板。</li> : null}
                      {approvedAlgorithms.length === 0 ? (
                        <li>当前没有已批准的算法版本，请联系实验运营负责人完成算法审批。</li>
                      ) : null}
                    </ul>
                  </div>
                </div>
              ) : null}

              {/* Basic info */}
              <Card>
                <CardHeader
                  title="实验基本信息"
                  subtitle="名称、模板与流程版本"
                  icon={<FileText aria-hidden className="h-4 w-4" />}
                />
                <CardContent className="space-y-5">
                  <Field
                    label="实验名称"
                    htmlFor="exp-name"
                    required
                    error={errors.name?.message}
                    hint="建议包含实验目标与样件，便于运营排期识别（2–80 个字符）。"
                  >
                    <Input
                      id="exp-name"
                      placeholder="例如：实验区 A · 抓取策略 v2 实机复核"
                      autoComplete="off"
                      maxLength={80}
                      invalid={Boolean(errors.name)}
                      {...register("name")}
                    />
                  </Field>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field
                      label="实验模板"
                      htmlFor="exp-template"
                      required
                      error={errors.templateId?.message}
                      hint="模板决定可选流程版本与步骤构成。"
                    >
                      <Select
                        id="exp-template"
                        value={templateId ?? ""}
                        onChange={(event) => handleTemplateChange(event.target.value)}
                        invalid={Boolean(errors.templateId)}
                        aria-label="选择实验模板"
                      >
                        <option value="">请选择实验模板</option>
                        {templates.map((template) => (
                          <option key={template.id} value={template.id}>
                            {template.name}
                          </option>
                        ))}
                      </Select>
                    </Field>

                    <Field
                      label="流程版本"
                      htmlFor="exp-flow"
                      required
                      error={errors.flowVersionId?.message}
                      hint={
                        selectedTemplate
                          ? availableFlowVersions.length > 0
                            ? "仅展示已发布版本；默认使用当前生效版本。"
                            : "该模板暂无已发布流程版本，暂不可提交。"
                          : "请先选择实验模板，再选择已发布的流程版本。"
                      }
                    >
                      <Select
                        id="exp-flow"
                        value={flowVersionId ?? ""}
                        onChange={(event) => {
                          setValue("flowVersionId", event.target.value, {
                            shouldValidate: true,
                            shouldDirty: true,
                          });
                        }}
                        disabled={!selectedTemplate || availableFlowVersions.length === 0}
                        invalid={Boolean(errors.flowVersionId)}
                        aria-label="选择流程版本"
                      >
                        <option value="">
                          {availableFlowVersions.length === 0 && selectedTemplate
                            ? "无已发布流程版本"
                            : "请选择流程版本"}
                        </option>
                        {availableFlowVersions.map((version) => (
                          <option key={version.id} value={version.id}>
                            {version.version} · {version.name}
                            {version.id === selectedTemplate?.currentFlowVersionId ? "（当前生效）" : ""}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  {selectedTemplate ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-2.5 text-[11.5px] text-muted">
                      <Badge tone={flowVersionStatusStyle(selectedFlowVersion?.status ?? "DRAFT").tone} dot>
                        {selectedFlowVersion
                          ? `流程 ${selectedFlowVersion.version} · ${flowVersionStatusStyle(selectedFlowVersion.status).label}`
                          : "未选择流程版本"}
                      </Badge>
                      {selectedFlowVersion ? (
                        <span className="inline-flex items-center gap-1">
                          <ListChecks aria-hidden className="h-3.5 w-3.5" />
                          共 {selectedFlowVersion.steps.length} 个步骤
                        </span>
                      ) : null}
                      {selectedTemplate.category ? (
                        <span className="inline-flex items-center gap-1">
                          <Layers aria-hidden className="h-3.5 w-3.5" />
                          {selectedTemplate.category}
                        </span>
                      ) : null}
                      {selectedTemplate.description ? (
                        <span className="w-full text-[11.5px] leading-relaxed text-muted sm:w-auto">
                          {selectedTemplate.description}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </CardContent>
              </Card>

              {/* Algorithm / sample / lab area */}
              <Card>
                <CardHeader
                  title="算法与资源"
                  subtitle="算法版本、样件与实验区"
                  icon={<Sparkles aria-hidden className="h-4 w-4" />}
                />
                <CardContent className="space-y-5">
                  <Field
                    label="算法版本"
                    htmlFor="exp-algo"
                    required
                    error={errors.algorithmVersionId?.message}
                    hint={
                      approvedAlgorithms.length > 0
                        ? "仅展示已批准（APPROVED）的算法版本；实机实验必须使用已批准版本。"
                        : "暂无已批准算法版本，请联系实验运营负责人完成审批。"
                    }
                  >
                    <Select
                      id="exp-algo"
                      disabled={approvedAlgorithms.length === 0}
                      invalid={Boolean(errors.algorithmVersionId)}
                      {...register("algorithmVersionId")}
                    >
                      <option value="">
                        {approvedAlgorithms.length === 0 ? "暂无已批准算法版本" : "请选择已批准的算法版本"}
                      </option>
                      {approvedAlgorithms.map((algorithm) => (
                        <option key={algorithm.id} value={algorithm.id}>
                          {algorithm.name} · {algorithm.version}
                          {algorithm.framework ? `（${algorithm.framework}）` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>

                  {selectedAlgorithm ? (
                    <div className="rounded-xl border border-success/15 bg-success-soft/40 px-4 py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-ink">
                          {selectedAlgorithm.name}
                        </span>
                        <Badge tone="brand" className="font-mono">
                          {selectedAlgorithm.version}
                        </Badge>
                        <StatusBadge status={algorithmStatusStyle(selectedAlgorithm.status)} />
                        {selectedAlgorithm.framework ? (
                          <span className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                            {selectedAlgorithm.framework}
                          </span>
                        ) : null}
                      </div>
                      <dl className="mt-3 grid gap-x-5 gap-y-2 text-[11.5px] leading-relaxed sm:grid-cols-2">
                        <div>
                          <dt className="text-muted-soft">审批范围</dt>
                          <dd className="mt-0.5 text-ink-soft">
                            {selectedAlgorithm.approvalScope || "不限实验区 / 项目（以审批记录为准）"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-soft">评测依据</dt>
                          <dd className="mt-0.5 text-ink-soft">
                            {selectedAlgorithm.evaluationBasis || "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-soft">批准人 / 时间</dt>
                          <dd className="mt-0.5 text-ink-soft">
                            {selectedAlgorithm.approvedBy?.name ?? "—"}
                            {selectedAlgorithm.approvedAt
                              ? ` · ${formatDateTime(selectedAlgorithm.approvedAt, "short")}`
                              : ""}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-soft">提交人</dt>
                          <dd className="mt-0.5 text-ink-soft">
                            {selectedAlgorithm.submittedBy?.name ?? "—"}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  ) : null}

                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field
                      label="样件"
                      htmlFor="exp-sample"
                      required
                      error={errors.sampleId?.message}
                      hint={selectedSample?.description || "选择本次实验使用的样件。"}
                    >
                      <Select
                        id="exp-sample"
                        invalid={Boolean(errors.sampleId)}
                        {...register("sampleId")}
                      >
                        <option value="">请选择样件</option>
                        {samples.map((sample) => (
                          <option key={sample.id} value={sample.id}>
                            {sample.code} · {sample.name}
                          </option>
                        ))}
                      </Select>
                    </Field>

                    <Field
                      label="实验区"
                      htmlFor="exp-area"
                      required
                      error={errors.labAreaId?.message}
                      hint={
                        selectedArea
                          ? `所属项目：${selectedArea.projectName}${selectedArea.description ? ` · ${selectedArea.description}` : ""}`
                          : "选择实验所在实验区，用于资源排期与孪生地图展示。"
                      }
                    >
                      <Select
                        id="exp-area"
                        invalid={Boolean(errors.labAreaId)}
                        {...register("labAreaId")}
                      >
                        <option value="">请选择实验区</option>
                        {labAreas.map((area) => (
                          <option key={area.id} value={area.id}>
                            {area.name}（{area.code}）
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                </CardContent>
              </Card>

              {/* Priority / schedule / note */}
              <Card>
                <CardHeader
                  title="优先级与计划"
                  subtitle="优先级由实验运营负责人最终排期确认"
                  icon={<Clock aria-hidden className="h-4 w-4" />}
                />
                <CardContent className="space-y-5">
                  <div>
                    <p className="text-[13px] font-medium leading-5 text-ink-soft">
                      优先级
                      <span aria-hidden className="ml-0.5 text-danger">
                        *
                      </span>
                    </p>
                    <div
                      role="radiogroup"
                      aria-label="实验优先级"
                      className="mt-2 grid gap-2.5 sm:grid-cols-3"
                    >
                      {EXPERIMENT_PRIORITIES.map((item) => {
                        const meta = EXPERIMENT_PRIORITY_META[item];
                        const pStyle = priorityStyle(item);
                        const active = selectedPriority === item;
                        return (
                          <button
                            key={item}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() =>
                              setValue("priority", item, { shouldValidate: true, shouldDirty: true })
                            }
                            className={cn(
                              "flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                              active
                                ? "border-brand/50 bg-brand-tint shadow-[0_10px_24px_-18px_rgba(15,118,110,0.7)]"
                                : "border-line bg-surface hover:border-line-strong hover:bg-surface-soft",
                            )}
                          >
                            <span
                              aria-hidden
                              className={cn(
                                "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                                active ? "border-brand bg-brand" : "border-line-strong bg-surface",
                              )}
                            >
                              {active ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
                            </span>
                            <span className="min-w-0">
                              <span className="flex items-center gap-1.5">
                                <span className="font-mono text-[13px] font-semibold text-ink">{item}</span>
                                <Badge tone={pStyle.tone} className="ml-0.5 px-1.5 py-0 text-[10px]">
                                  {meta.label}
                                </Badge>
                              </span>
                              <span className="mt-1 block text-[11px] leading-4 text-muted">{meta.description}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-[11px] leading-5 text-muted">
                      当前：<span className="font-medium text-ink-soft">{formatPriority(selectedPriority)}</span>
                      ；最终排期顺序由实验运营负责人根据资源与优先级确认。
                    </p>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field
                      label="计划开始时间"
                      htmlFor="exp-start"
                      optional
                      error={errors.plannedStartAt?.message}
                      hint="选填；仅作为期望时间，实际排期以运营确认为准。"
                    >
                      <Input
                        id="exp-start"
                        type="datetime-local"
                        invalid={Boolean(errors.plannedStartAt)}
                        {...register("plannedStartAt")}
                      />
                    </Field>
                    <div className="hidden sm:block" aria-hidden />
                  </div>

                  <Field
                    label="备注"
                    htmlFor="exp-note"
                    optional
                    error={errors.note?.message}
                    hint={
                      <span className="flex items-center justify-between gap-2">
                        <span>可填写实验目标、交接要求或需要运营关注的说明（最多 500 字）。</span>
                        <span
                          className={cn(
                            "shrink-0 tabular-nums",
                            (note?.length ?? 0) > 500 ? "text-danger" : "text-muted-soft",
                          )}
                        >
                          {note?.length ?? 0}/500
                        </span>
                      </span>
                    }
                  >
                    <Textarea
                      id="exp-note"
                      rows={4}
                      maxLength={500}
                      placeholder="例如：需在上午时段使用实验区 A；样件为易碎件，交接时请确认防护；实验完成后需保留现场视频资料。"
                      invalid={Boolean(errors.note)}
                      {...register("note")}
                    />
                  </Field>
                </CardContent>
              </Card>

              <div className="flex flex-col-reverse items-stretch gap-2.5 sm:flex-row sm:items-center sm:justify-end">
                <Button variant="secondary" size="md" onClick={handleCancel} disabled={isSubmitting}>
                  取消
                </Button>
                <Button type="submit" size="md" loading={isSubmitting} disabled={!canSubmit}>
                  {!isSubmitting ? <ArrowRight aria-hidden className="h-4 w-4" /> : null}
                  {isSubmitting ? "正在提交…" : "提交实验申请"}
                </Button>
              </div>
            </div>

            {/* Side summary */}
            <div className="space-y-5 lg:col-span-4">
              <Card className="lg:sticky lg:top-24">
                <CardHeader
                  title="提交前检查"
                  subtitle="核对所选模板、流程版本与算法范围"
                  icon={<CheckCircle2 aria-hidden className="h-4 w-4" />}
                />
                <CardContent className="space-y-4">
                  <dl className="space-y-2.5">
                    <SummaryRow
                      icon={FlaskConical}
                      label="实验名称"
                      value={nameValue?.trim() || undefined}
                      fallback="待填写实验名称"
                    />
                    <SummaryRow
                      icon={FileText}
                      label="实验模板"
                      value={selectedTemplate?.name}
                      fallback="尚未选择模板"
                    />
                    <SummaryRow
                      icon={Workflow}
                      label="流程版本"
                      value={
                        selectedFlowVersion
                          ? `${selectedFlowVersion.version} · ${selectedFlowVersion.name}`
                          : undefined
                      }
                      fallback="尚未选择流程版本"
                    />
                    <SummaryRow
                      icon={Sparkles}
                      label="算法版本"
                      value={
                        selectedAlgorithm
                          ? `${selectedAlgorithm.name} · ${selectedAlgorithm.version}`
                          : undefined
                      }
                      fallback="尚未选择算法版本"
                    />
                    <SummaryRow
                      icon={Layers}
                      label="样件"
                      value={selectedSample ? `${selectedSample.name}（${selectedSample.code}）` : undefined}
                      fallback="尚未选择样件"
                    />
                    <SummaryRow
                      icon={Layers}
                      label="实验区"
                      value={selectedArea ? `${selectedArea.name} · ${selectedArea.projectName}` : undefined}
                      fallback="尚未选择实验区"
                    />
                    <SummaryRow
                      icon={Clock}
                      label="计划开始"
                      value={plannedStartAt ? formatDateTime(plannedStartAt, "full") : undefined}
                      fallback="未填写（选填）"
                    />
                  </dl>

                  <div className="rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ink-soft">
                        <ListChecks aria-hidden className="h-3.5 w-3.5 text-brand" />
                        流程步骤预览
                      </p>
                      {selectedFlowVersion ? (
                        <span className="text-[10.5px] text-muted-soft">
                          {selectedFlowVersion.steps.length} 步
                        </span>
                      ) : null}
                    </div>
                    {selectedFlowVersion && selectedFlowVersion.steps.length > 0 ? (
                      <ol className="mt-2.5 space-y-2">
                        {selectedFlowVersion.steps.map((step) => (
                          <li key={`${step.order}-${step.code}`} className="flex items-start gap-2 text-[11.5px]">
                            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-surface font-mono text-[9.5px] font-semibold text-muted ring-1 ring-inset ring-line">
                              {step.order}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-1.5">
                                <span className="text-ink-soft">{step.name}</span>
                                {step.requiredConfirmation ? (
                                  <span className="rounded-full bg-amber-soft px-1.5 py-px text-[9.5px] font-medium text-amber-strong">
                                    需人工确认
                                  </span>
                                ) : null}
                              </span>
                              {step.description ? (
                                <span className="mt-0.5 block text-[10.5px] leading-4 text-muted">
                                  {step.description}
                                </span>
                              ) : null}
                            </span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
                        选择已发布的流程版本后，这里会展示执行步骤与需人工确认的节点。
                      </p>
                    )}
                  </div>

                  <div className="flex items-start gap-2 rounded-xl border border-brand/15 bg-brand-tint px-3.5 py-3 text-[11.5px] leading-relaxed text-brand-strong">
                    <ShieldCheck aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      提交后进入待排期；排期 / 开工由实验运营负责人操作。现场急停与安全联锁由现场控制系统执行，平台仅记录与提示。
                    </span>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Summary row                                                                 */
/* -------------------------------------------------------------------------- */

function SummaryRow({
  icon: Icon,
  label,
  value,
  fallback,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value?: string;
  fallback: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 text-[12px]">
      <dt className="flex shrink-0 items-center gap-1.5 text-muted">
        <Icon aria-hidden className="h-3.5 w-3.5 text-muted-soft" />
        {label}
      </dt>
      <dd
        className={cn(
          "min-w-0 break-words text-right leading-5",
          value ? "font-medium text-ink" : "text-muted-soft",
        )}
      >
        {value || fallback}
      </dd>
    </div>
  );
}
