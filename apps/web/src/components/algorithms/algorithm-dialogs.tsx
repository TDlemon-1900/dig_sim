"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Ban,
  CheckCircle2,
  CircleAlert,
  Info,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import {
  createAlgorithmVersionSchema,
  type AlgorithmVersionDTO,
  type CreateAlgorithmVersionInput,
} from "@lab/shared";
import { api, extractFieldErrors, getErrorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { algorithmStatusStyle } from "@/lib/status";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/* -------------------------------------------------------------------------- */
/* 共用                                                                        */
/* -------------------------------------------------------------------------- */

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft/70 px-3.5 py-2.5 text-xs leading-5 text-danger-strong"
    >
      <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function invalidateAlgorithmQueries(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ["algorithms"] });
  void queryClient.invalidateQueries({ queryKey: ["lookups"] });
  void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
}

/* -------------------------------------------------------------------------- */
/* 提交算法版本                                                                */
/* -------------------------------------------------------------------------- */

const CREATE_FIELDS = [
  "name",
  "version",
  "framework",
  "description",
  "evaluationBasis",
  "approvalScope",
] as const;

export function CreateAlgorithmDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors },
  } = useForm<CreateAlgorithmVersionInput>({
    resolver: zodResolver(createAlgorithmVersionSchema),
    defaultValues: {
      name: "",
      version: "",
      framework: "",
      description: "",
      evaluationBasis: "",
      approvalScope: "",
    },
    mode: "onTouched",
  });

  const descriptionValue = useWatch({ control, name: "description" });
  const evaluationValue = useWatch({ control, name: "evaluationBasis" });
  const busy = saving;

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    setSaving(true);
    try {
      const payload: CreateAlgorithmVersionInput = {
        name: values.name.trim(),
        version: values.version.trim(),
        framework: values.framework?.trim() || undefined,
        description: values.description?.trim() || undefined,
        evaluationBasis: values.evaluationBasis?.trim() || undefined,
        approvalScope: values.approvalScope?.trim() || undefined,
      };
      const created = await api.algorithms.create(payload);
      invalidateAlgorithmQueries(queryClient);
      toast.success("算法版本已提交，进入待审核", {
        description: `${created.name} ${created.version} 等待具备审批权限的审核人批准。`,
      });
      onOpenChange(false);
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      for (const [rawField, message] of Object.entries(fieldErrors)) {
        const key = rawField.split(".").pop() ?? rawField;
        if ((CREATE_FIELDS as readonly string[]).includes(key)) {
          setError(key as keyof CreateAlgorithmVersionInput, { type: "server", message });
        }
      }
      setServerError(getErrorMessage(error, "提交算法版本失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        title="提交算法版本"
        description="提交后进入待审核；由具备审批权限且非提交人的审核人批准后，方可用于实机实验与虚拟评测。"
        size="lg"
      >
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={serverError} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="算法名称"
              htmlFor="alg-name"
              required
              error={errors.name?.message}
              hint="2–60 个字符，用于实验申请与评测批次识别。"
            >
              <Input
                id="alg-name"
                placeholder="例如：抓取策略"
                autoComplete="off"
                maxLength={60}
                invalid={Boolean(errors.name)}
                {...register("name")}
              />
            </Field>

            <Field
              label="版本号"
              htmlFor="alg-version"
              required
              error={errors.version?.message}
              hint="仅支持字母、数字、点、下划线与连字符，如 v2.1。"
            >
              <Input
                id="alg-version"
                placeholder="例如：v2.1"
                autoComplete="off"
                maxLength={20}
                invalid={Boolean(errors.version)}
                {...register("version")}
              />
            </Field>
          </div>

          <Field
            label="框架 / 运行时"
            htmlFor="alg-framework"
            optional
            error={errors.framework?.message}
            hint="选填；如 PyTorch 2.x / ROS 2 / ONNX Runtime，便于现场与评测环境核对。"
          >
            <Input
              id="alg-framework"
              placeholder="例如：PyTorch 2.x"
              autoComplete="off"
              maxLength={40}
              invalid={Boolean(errors.framework)}
              {...register("framework")}
            />
          </Field>

          <Field
            label="算法说明"
            htmlFor="alg-description"
            optional
            error={errors.description?.message}
            hint={
              <span className="flex items-center justify-between gap-2">
                <span>选填；说明输入输出、适用任务与已知限制。</span>
                <span className="shrink-0 tabular-nums text-muted-soft">
                  {descriptionValue?.length ?? 0}/500
                </span>
              </span>
            }
          >
            <Textarea
              id="alg-description"
              rows={3}
              maxLength={500}
              placeholder="例如：基于视觉抓取策略，适用于实验区 A 的抓取/放置任务；对反光样件成功率下降。"
              invalid={Boolean(errors.description)}
              {...register("description")}
            />
          </Field>

          <Field
            label="评测依据"
            htmlFor="alg-evaluation"
            optional
            error={errors.evaluationBasis?.message}
            hint={
              <span className="flex items-center justify-between gap-2">
                <span>建议填写：关联虚拟评测批次编号、成功率指标或评测报告，供审核人核验。</span>
                <span className="shrink-0 tabular-nums text-muted-soft">
                  {evaluationValue?.length ?? 0}/500
                </span>
              </span>
            }
          >
            <Textarea
              id="alg-evaluation"
              rows={3}
              maxLength={500}
              placeholder="例如：BATCH-20261220-0001 虚拟评测 24 次运行，成功率 91.7%；报告 AST-20261220-0003。"
              invalid={Boolean(errors.evaluationBasis)}
              {...register("evaluationBasis")}
            />
          </Field>

          <Field
            label="申请适用范围"
            htmlFor="alg-scope"
            optional
            error={errors.approvalScope?.message}
            hint="选填；留空表示不限实验区 / 项目（最终以审批时填写的适用范围为准）。"
          >
            <Input
              id="alg-scope"
              placeholder="例如：实验区 A / 抓取任务 / 实机复核"
              autoComplete="off"
              maxLength={200}
              invalid={Boolean(errors.approvalScope)}
              {...register("approvalScope")}
            />
          </Field>

          <div className="flex items-start gap-2 rounded-xl border border-brand/15 bg-brand-tint px-3.5 py-2.5 text-[11px] leading-relaxed text-brand-strong">
            <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              提交人不能审批自己提交的版本（后端强制校验）；审批通过前，该版本不会出现在新建实验的算法版本选项中。
            </span>
          </div>

          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              取消
            </Button>
            <Button type="submit" loading={busy}>
              {!busy ? <Sparkles aria-hidden className="h-4 w-4" /> : null}
              {busy ? "正在提交…" : "提交审核"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 审批算法版本                                                                */
/* -------------------------------------------------------------------------- */

export type ReviewMode = "APPROVE" | "REJECT";

const reviewFormSchema = z.object({
  approvalScope: z.string().trim().max(200, "适用范围不超过 200 个字符").optional(),
  comment: z.string().trim().max(300, "审核意见不超过 300 个字符").optional(),
});
type ReviewFormValues = z.infer<typeof reviewFormSchema>;

export function ReviewAlgorithmDialog({
  algorithm,
  mode,
  open,
  onOpenChange,
}: {
  algorithm: AlgorithmVersionDTO;
  mode: ReviewMode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isApprove = mode === "APPROVE";

  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors },
  } = useForm<ReviewFormValues>({
    resolver: zodResolver(reviewFormSchema),
    defaultValues: {
      approvalScope: isApprove ? (algorithm.approvalScope ?? "") : "",
      comment: "",
    },
    mode: "onTouched",
  });

  const commentValue = useWatch({ control, name: "comment" });
  const busy = saving;

  const onSubmit = handleSubmit(async (values) => {
    const comment = values.comment?.trim() ?? "";
    if (!isApprove && !comment) {
      setError(
        "comment",
        { type: "manual", message: "驳回时请填写审核意见，便于提交人整改与审计追溯。" },
        { shouldFocus: true },
      );
      return;
    }

    setServerError(null);
    setSaving(true);
    try {
      const updated = await api.algorithms.review(algorithm.id, {
        decision: mode,
        approvalScope: isApprove ? values.approvalScope?.trim() || undefined : undefined,
        comment: comment || undefined,
      });
      invalidateAlgorithmQueries(queryClient);
      toast.success(isApprove ? "算法版本已批准" : "算法版本已驳回", {
        description: isApprove
          ? `${updated.name} ${updated.version} 已批准，可在审批范围内用于实机实验与虚拟评测。`
          : `${updated.name} ${updated.version} 已标记为“${algorithmStatusStyle(updated.status).label}”，不会用于实机。`,
      });
      onOpenChange(false);
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      for (const [rawField, message] of Object.entries(fieldErrors)) {
        const key = rawField.split(".").pop() ?? rawField;
        if (key === "approvalScope" || key === "comment") {
          setError(key, { type: "server", message });
        }
      }
      setServerError(getErrorMessage(error, "审批操作失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        title={
          <span className="flex items-center gap-2">
            <span
              className={
                isApprove
                  ? "flex h-6 w-6 items-center justify-center rounded-lg bg-success-soft text-success"
                  : "flex h-6 w-6 items-center justify-center rounded-lg bg-danger-soft text-danger"
              }
            >
              {isApprove ? (
                <CheckCircle2 aria-hidden className="h-3.5 w-3.5" />
              ) : (
                <Ban aria-hidden className="h-3.5 w-3.5" />
              )}
            </span>
            {isApprove ? "批准算法版本" : "驳回算法版本"}
          </span>
        }
        description={`${algorithm.name} ${algorithm.version}${algorithm.framework ? ` · ${algorithm.framework}` : ""} · 提交人 ${algorithm.submittedBy?.name ?? "—"} · 提交于 ${formatDateTime(algorithm.submittedAt, "short")}`}
        size="md"
      >
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={serverError} />

          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-2.5">
            <span className="text-[12px] font-medium text-ink">{algorithm.name}</span>
            <Badge tone="brand" className="font-mono">
              {algorithm.version}
            </Badge>
            <StatusBadge status={algorithmStatusStyle(algorithm.status)} />
            <span className="ml-auto text-[10.5px] text-muted-soft">
              {algorithm.approvedBy
                ? `当前批准人 ${algorithm.approvedBy.name}`
                : "尚未批准"}
            </span>
          </div>

          {isApprove ? (
            <>
              <Field
                label="批准适用范围"
                htmlFor="review-scope"
                optional
                error={errors.approvalScope?.message}
                hint={`留空表示保留创建时填写的范围（当前：${algorithm.approvalScope || "不限实验区 / 项目"}）；填写则覆盖。批准后该版本仅可在范围内用于实机。`}
              >
                <Input
                  id="review-scope"
                  placeholder="例如：实验区 A / 抓取任务 / 实机复核"
                  autoComplete="off"
                  maxLength={200}
                  invalid={Boolean(errors.approvalScope)}
                  {...register("approvalScope")}
                />
              </Field>

              <Field
                label="审核意见"
                htmlFor="review-comment"
                optional
                error={errors.comment?.message}
                hint={
                  <span className="flex items-center justify-between gap-2">
                    <span>选填；将写入审计摘要，便于追溯审批依据。</span>
                    <span className="shrink-0 tabular-nums text-muted-soft">
                      {commentValue?.length ?? 0}/300
                    </span>
                  </span>
                }
              >
                <Textarea
                  id="review-comment"
                  rows={3}
                  maxLength={300}
                  placeholder="例如：评测依据充分，适用范围与申请一致，同意转入实机复核。"
                  invalid={Boolean(errors.comment)}
                  {...register("comment")}
                />
              </Field>
            </>
          ) : (
            <Field
              label="驳回意见"
              htmlFor="review-comment"
              required
              error={errors.comment?.message}
              hint="驳回后版本状态变为“已停用”（不会用于实机）；请说明原因与整改建议。"
            >
              <Textarea
                id="review-comment"
                rows={4}
                maxLength={300}
                placeholder="例如：评测依据仅有离线指标，缺少虚拟评测批次；且申请范围与实验区不匹配，请补充后重新提交。"
                invalid={Boolean(errors.comment)}
                {...register("comment")}
              />
            </Field>
          )}

          <div
            className={
              isApprove
                ? "flex items-start gap-2 rounded-xl border border-success/20 bg-success-soft/40 px-3.5 py-2.5 text-[11px] leading-relaxed text-ink-soft"
                : "flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft/40 px-3.5 py-2.5 text-[11px] leading-relaxed text-danger-strong"
            }
          >
            {isApprove ? (
              <ShieldCheck aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
            ) : (
              <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>
              <span className="inline-flex items-center gap-1 font-medium">
                <Lock aria-hidden className="h-3 w-3" />
                提交人 ≠ 批准人
              </span>
              ：审批将记录当前账号与时间，提交人不可自审（后端强制校验）。
              {isApprove
                ? "批准后版本可用于实机实验申请与虚拟评测，且仅限在审批范围内使用。"
                : "驳回后版本不会出现在新建实验的算法版本选项中；提交人可调整后重新提交新版本。"}
            </span>
          </div>

          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              取消
            </Button>
            <Button type="submit" variant={isApprove ? "primary" : "danger"} loading={busy}>
              {!busy ? (
                isApprove ? (
                  <CheckCircle2 aria-hidden className="h-4 w-4" />
                ) : (
                  <Ban aria-hidden className="h-4 w-4" />
                )
              ) : null}
              {busy ? "正在提交…" : isApprove ? "确认批准" : "确认驳回"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
