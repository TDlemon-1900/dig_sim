"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Activity,
  ArrowUpRight,
  CircleAlert,
  Info,
  Pencil,
  Plus,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import {
  DEVICE_AVAILABILITY_META,
  DEVICE_AVAILABILITY_STATUSES,
  DEVICE_CONNECTIVITY_META,
  DEVICE_TYPE_META,
  DEVICE_TYPES,
  createDeviceSchema,
  type CreateDeviceInput,
  type DeviceAvailability,
  type DeviceDTO,
  type LabAreaDTO,
  type UpdateDeviceInput,
} from "@lab/shared";
import {
  api,
  extractFieldErrors,
  getErrorMessage,
  isApiError,
} from "@/lib/api";
import { formatDateTime, formatRelative } from "@/lib/format";
import {
  capabilityLabel,
  deviceAvailabilityStyle,
  deviceConnectivityStyle,
  deviceTypeMeta,
} from "@/lib/status";
import { DeviceTypeGlyph } from "@/lib/device-icons";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

/* -------------------------------------------------------------------------- */
/* 共用                                                                        */
/* -------------------------------------------------------------------------- */

function invalidateDeviceQueries(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ["devices"] });
  void queryClient.invalidateQueries({ queryKey: ["twin"] });
  void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  void queryClient.invalidateQueries({ queryKey: ["lookups"] });
}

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

/* -------------------------------------------------------------------------- */
/* 新增设备                                                                    */
/* -------------------------------------------------------------------------- */

const CREATE_FIELDS = ["name", "type", "labAreaId", "model", "maintenanceOwner"] as const;

export function CreateDeviceDialog({
  open,
  onOpenChange,
  labAreas,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  labAreas: LabAreaDTO[];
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
  } = useForm<CreateDeviceInput>({
    resolver: zodResolver(createDeviceSchema),
    defaultValues: {
      name: "",
      type: "MOBILE_ROBOT",
      labAreaId: labAreas[0]?.id ?? "",
      model: "",
      maintenanceOwner: "",
    },
    mode: "onTouched",
  });

  const selectedType = useWatch({ control, name: "type" });
  const typeMeta = deviceTypeMeta(selectedType);
  const busy = saving;

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    setSaving(true);
    try {
      const payload: CreateDeviceInput = {
        name: values.name.trim(),
        type: values.type,
        labAreaId: values.labAreaId,
        model: values.model?.trim() || undefined,
        maintenanceOwner: values.maintenanceOwner?.trim() || undefined,
      };
      const created = await api.devices.create(payload);
      invalidateDeviceQueries(queryClient);
      toast.success("设备已新增", {
        description: `${created.name}（${created.code}）已登记到 ${created.labAreaName}。`,
      });
      onOpenChange(false);
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      for (const [rawField, message] of Object.entries(fieldErrors)) {
        const key = rawField.split(".").pop() ?? rawField;
        if ((CREATE_FIELDS as readonly string[]).includes(key)) {
          setError(key as keyof CreateDeviceInput, { type: "server", message });
        }
      }
      const base = getErrorMessage(error, "新增设备失败，请稍后重试。");
      const labeled = /[。；;.!?！？]$/.test(base) ? base : `${base}。`;
      setServerError(
        isApiError(error) && error.status === 403
          ? `${labeled} 当前账号仅可登记所辖实验区的设备，请确认所选实验区；如需跨区登记请联系平台管理员。`
          : base,
      );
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
        title="新增设备"
        description="登记新设备到实验区台账；新增后可在设备卡片中查看状态、编辑维护责任人与可用状态。"
        size="md"
      >
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={serverError} />

          <Field label="设备名称" htmlFor="device-name" required error={errors.name?.message}>
            <Input
              id="device-name"
              placeholder="例如：实验区 A · 移动机器人 02"
              autoComplete="off"
              maxLength={60}
              invalid={Boolean(errors.name)}
              {...register("name")}
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="设备类型"
              htmlFor="device-type"
              required
              error={errors.type?.message}
              hint={typeMeta.description || "选择设备类型，系统会关联默认能力项。"}
            >
              <Select id="device-type" invalid={Boolean(errors.type)} {...register("type")}>
                {DEVICE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {DEVICE_TYPE_META[type].label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="所属实验区" htmlFor="device-area" required error={errors.labAreaId?.message}>
              <Select id="device-area" invalid={Boolean(errors.labAreaId)} {...register("labAreaId")}>
                <option value="">请选择实验区</option>
                {labAreas.map((area) => (
                  <option key={area.id} value={area.id}>
                    {area.name}（{area.code}）
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="flex items-center gap-2.5 rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-tint text-brand">
              <DeviceTypeGlyph type={selectedType} className="h-4 w-4" />
            </span>
            <div className="min-w-0 text-[11.5px] leading-5 text-muted">
              <span className="font-medium text-ink-soft">{typeMeta.label}</span>
              <span className="mx-1.5 text-line-strong">·</span>
              默认能力：
              {typeMeta.defaultCapabilities.length > 0
                ? typeMeta.defaultCapabilities.map((cap) => cap.name).join(" / ")
                : "—"}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="型号"
              htmlFor="device-model"
              optional
              error={errors.model?.message}
              hint="选填；用于台账识别，如 AMR-X1。"
            >
              <Input
                id="device-model"
                placeholder="如 AMR-X1 / Arm-6DoF"
                autoComplete="off"
                maxLength={60}
                invalid={Boolean(errors.model)}
                {...register("model")}
              />
            </Field>

            <Field
              label="维护责任人"
              htmlFor="device-owner"
              optional
              error={errors.maintenanceOwner?.message}
              hint="选填；现场设备维护与核实联系人。"
            >
              <Input
                id="device-owner"
                placeholder="如：李工"
                autoComplete="off"
                maxLength={40}
                invalid={Boolean(errors.maintenanceOwner)}
                {...register("maintenanceOwner")}
              />
            </Field>
          </div>

          <div className="flex items-start gap-2 rounded-xl bg-surface-soft px-3.5 py-2.5 text-[11px] leading-relaxed text-muted">
            <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-soft" />
            <span>
              新设备登记后默认可被调度（具体可用/连接状态以服务端登记结果为准）；位置坐标由孪生地图布局与设备位置决定。
            </span>
          </div>

          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              取消
            </Button>
            <Button type="submit" loading={busy}>
              {!busy ? <Plus aria-hidden className="h-4 w-4" /> : null}
              {busy ? "正在登记…" : "新增设备"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 编辑设备                                                                    */
/* -------------------------------------------------------------------------- */

const editDeviceFormSchema = createDeviceSchema
  .pick({ name: true, model: true, maintenanceOwner: true })
  .extend({ status: z.enum(DEVICE_AVAILABILITY_STATUSES) });
type EditDeviceFormValues = z.infer<typeof editDeviceFormSchema>;
const EDIT_FIELDS = ["name", "model", "maintenanceOwner", "status"] as const;

/** 可手动设置的可用状态；OCCUPIED 只能由调度系统产生，禁止手动选择。 */
const MANUAL_STATUSES: DeviceAvailability[] = ["AVAILABLE", "MAINTENANCE", "DISABLED"];

/** 活跃占用设备禁止手动改可用状态时的统一提示。 */
const ACTIVE_OCCUPANCY_HINT =
  "设备存在活跃占用（当前实验），请先在实验中完成 / 中断 / 结束 / 取消，释放后再维护可用状态。";

type DeviceOccupancyFields = {
  currentApplicationId?: string | null;
  currentApplicationCode?: string | null;
};

/**
 * 判断设备是否存在活跃占用：
 *  - 后端 DTO 以 status=OCCUPIED 表达系统占用；
 *  - 兼容后续可能下发的 currentApplicationId/currentApplicationCode（shared 暂未包含，做可选读取）。
 */
function getDeviceOccupancy(device: DeviceDTO): {
  occupied: boolean;
  applicationId: string | null;
  applicationCode: string | null;
} {
  const extra = device as DeviceDTO & DeviceOccupancyFields;
  const applicationId = extra.currentApplicationId ?? null;
  const applicationCode = extra.currentApplicationCode ?? null;
  return {
    occupied: device.status === "OCCUPIED" || Boolean(applicationId),
    applicationId,
    applicationCode,
  };
}

export function EditDeviceDialog({
  device,
  open,
  onOpenChange,
}: {
  device: DeviceDTO;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const occupancy = getDeviceOccupancy(device);
  const statusLocked = occupancy.occupied;

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<EditDeviceFormValues>({
    resolver: zodResolver(editDeviceFormSchema),
    defaultValues: {
      name: device.name,
      model: device.model ?? "",
      maintenanceOwner: device.maintenanceOwner ?? "",
      status: device.status,
    },
    mode: "onTouched",
  });

  const typeMeta = deviceTypeMeta(device.type);
  const busy = saving;

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    const nameNext = values.name.trim();
    const modelNext = values.model?.trim() || null;
    const ownerNext = values.maintenanceOwner?.trim() || null;
    // 禁用状态的 Select 不参与原生提交；RHF 通常保留 defaultValues，这里再做兜底
    const statusNext = values.status ?? device.status;

    // 活跃占用设备：即使前端控件被绕过，也不允许提交可用状态变更
    if (statusLocked && statusNext !== device.status) {
      setServerError(ACTIVE_OCCUPANCY_HINT);
      return;
    }

    const payload: UpdateDeviceInput = {};
    if (nameNext !== device.name) payload.name = nameNext;
    if (modelNext !== (device.model ?? null)) payload.model = modelNext;
    if (ownerNext !== (device.maintenanceOwner ?? null)) payload.maintenanceOwner = ownerNext;
    if (!statusLocked && statusNext !== device.status) payload.status = statusNext;

    if (Object.keys(payload).length === 0) {
      toast.info("未检测到修改", {
        description: statusLocked
          ? "可调整名称、型号或维护责任人；可用状态需先释放活跃占用后再维护。"
          : "调整名称、型号、维护责任人或可用状态后再保存。",
      });
      return;
    }

    setSaving(true);
    try {
      const updated = await api.devices.update(device.id, payload);
      invalidateDeviceQueries(queryClient);
      toast.success("设备信息已更新", {
        description: `${updated.name}（${updated.code}）· ${DEVICE_AVAILABILITY_META[updated.status].label}`,
      });
      onOpenChange(false);
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      for (const [rawField, message] of Object.entries(fieldErrors)) {
        const key = rawField.split(".").pop() ?? rawField;
        if ((EDIT_FIELDS as readonly string[]).includes(key)) {
          setError(key as keyof EditDeviceFormValues, { type: "server", message });
        }
      }
      const httpStatus = isApiError(error) ? error.status : 0;
      // 409 状态冲突 / 403 范围受限：刷新设备与孪生/概览，保证列表与后端一致
      if (httpStatus === 409 || httpStatus === 403) {
        invalidateDeviceQueries(queryClient);
      }
      const base = getErrorMessage(error, "更新设备失败，请稍后重试。");
      const labeled = /[。；;.!?！？]$/.test(base) ? base : `${base}。`;
      setServerError(
        httpStatus === 409
          ? `${labeled} 设备状态可能已发生变化（如已被调度占用）；已刷新设备列表，请关闭弹窗后按最新状态重试。`
          : httpStatus === 403
            ? `${labeled} 已刷新设备列表；请确认该设备位于你所辖实验区。`
            : base,
      );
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
        title="编辑设备"
        description={`更新 ${device.name}（${device.code}）的名称、型号、维护责任人或可用状态；存在活跃占用时不可手动修改可用状态，连接状态与心跳由现场上报，不在此修改。`}
        size="md"
      >
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <FormError message={serverError} />

          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-tint text-brand">
              <DeviceTypeGlyph type={device.type} className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                {typeMeta.label}
                <span className="font-mono text-[10.5px] font-normal text-muted">{device.code}</span>
              </p>
              <p className="mt-0.5 text-[11px] text-muted">
                当前：{DEVICE_AVAILABILITY_META[device.status].label} ·{" "}
                {device.connectivity
                  ? DEVICE_CONNECTIVITY_META[device.connectivity]?.label
                  : "未知"}
                {" · "}
                {device.labAreaName}
              </p>
            </div>
            <StatusBadge status={deviceAvailabilityStyle(device.status)} />
          </div>

          <Field label="设备名称" htmlFor="edit-device-name" required error={errors.name?.message}>
            <Input
              id="edit-device-name"
              autoComplete="off"
              maxLength={60}
              invalid={Boolean(errors.name)}
              {...register("name")}
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="型号"
              htmlFor="edit-device-model"
              optional
              error={errors.model?.message}
              hint="选填；如 AMR-X1 / Arm-6DoF。留空表示清除型号。"
            >
              <Input
                id="edit-device-model"
                placeholder="如 AMR-X1 / Arm-6DoF"
                autoComplete="off"
                maxLength={60}
                invalid={Boolean(errors.model)}
                {...register("model")}
              />
            </Field>

            <Field
              label="维护责任人"
              htmlFor="edit-device-owner"
              optional
              error={errors.maintenanceOwner?.message}
              hint="留空表示暂不指定责任人。"
            >
              <Input
                id="edit-device-owner"
                placeholder="如：李工"
                autoComplete="off"
                maxLength={40}
                invalid={Boolean(errors.maintenanceOwner)}
                {...register("maintenanceOwner")}
              />
            </Field>
          </div>

          <Field
            label="可用状态"
            htmlFor="edit-device-status"
            required
            error={errors.status?.message}
            hint={
              statusLocked
                ? "存在活跃占用的设备不可手动修改可用状态；请先在实验中完成 / 中断 / 结束 / 取消，释放后再维护。"
                : "仅可手动设置 可用 / 维护 / 停用；占用（OCCUPIED）由调度系统自动维护，不可手动选择。"
            }
          >
            <Select
              id="edit-device-status"
              disabled={statusLocked}
              invalid={Boolean(errors.status)}
              {...register("status")}
            >
              {statusLocked ? (
                <option value={device.status}>
                  {DEVICE_AVAILABILITY_META[device.status].label}（存在活跃占用，不可手动修改）
                </option>
              ) : (
                MANUAL_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {DEVICE_AVAILABILITY_META[status].label}
                  </option>
                ))
              )}
            </Select>
          </Field>

          {statusLocked ? (
            <div className="flex items-start gap-2 rounded-xl border border-amber/25 bg-amber-soft/60 px-3.5 py-3 text-[11.5px] leading-relaxed text-amber-strong">
              <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <p className="font-medium">设备存在活跃占用（当前实验），暂不可修改可用状态</p>
                <p className="mt-0.5">
                  {ACTIVE_OCCUPANCY_HINT} 名称、型号与维护责任人仍可修改；状态冲突以服务端 409 为准。
                </p>
                {occupancy.applicationId ? (
                  <Link
                    href={`/experiments/${occupancy.applicationId}`}
                    className="mt-1 inline-flex items-center gap-1 font-medium underline underline-offset-2"
                  >
                    前往当前实验处理
                    <ArrowUpRight aria-hidden className="h-3 w-3" />
                  </Link>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex items-start gap-2 rounded-xl bg-surface-soft px-3.5 py-2.5 text-[11px] leading-relaxed text-muted">
            <Wrench aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-soft" />
            <span>
              将设备设为“维护”或“停用”后，调度不会为其安排新任务；如设备正在执行实验，请先在实验中完成 / 中断 / 结束 / 取消，释放占用后再调整可用状态。可用状态仅可手动设为 可用 / 维护 / 停用，占用（OCCUPIED）由系统自动维护。
            </span>
          </div>

          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              取消
            </Button>
            <Button type="submit" loading={busy}>
              {!busy ? <Pencil aria-hidden className="h-4 w-4" /> : null}
              {busy ? "正在保存…" : "保存修改"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 设备详情                                                                    */
/* -------------------------------------------------------------------------- */

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-[12.5px]">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right font-medium leading-5 text-ink-soft">{children}</dd>
    </div>
  );
}

export function DeviceDetailDialog({
  device,
  open,
  onOpenChange,
  canWrite,
  onEdit,
}: {
  device: DeviceDTO;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canWrite: boolean;
  onEdit: (device: DeviceDTO) => void;
}) {
  const typeMeta = deviceTypeMeta(device.type);
  const occupancy = getDeviceOccupancy(device);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={
          <span className="flex flex-wrap items-center gap-2">
            {device.name}
            <span className="font-mono text-[11px] font-normal text-muted">{device.code}</span>
          </span>
        }
        description={`${typeMeta.label} · ${device.labAreaName}${device.model ? ` · 型号 ${device.model}` : ""}`}
        size="lg"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-tint text-brand ring-1 ring-inset ring-brand/10">
              <DeviceTypeGlyph type={device.type} className="h-[18px] w-[18px]" />
            </span>
            <StatusBadge status={deviceAvailabilityStyle(device.status)} />
            <StatusBadge
              status={deviceConnectivityStyle(device.connectivity)}
              pulse={device.connectivity === "LOST"}
            />
            {device.maintenanceOwner ? (
              <Badge tone="neutral" dot>
                维护责任人：{device.maintenanceOwner}
              </Badge>
            ) : null}
            <span className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-muted-soft">
              <Activity aria-hidden className="h-3 w-3" />
              最后心跳{" "}
              {device.lastHeartbeatAt
                ? `${formatRelative(device.lastHeartbeatAt)}`
                : "暂无记录"}
            </span>
          </div>

          <div className="grid gap-x-6 gap-y-0 sm:grid-cols-2">
            <dl className="divide-y divide-line/60">
              <DetailRow label="设备编号">
                <span className="font-mono text-[11.5px]">{device.code}</span>
              </DetailRow>
              <DetailRow label="设备类型">{typeMeta.label}</DetailRow>
              <DetailRow label="型号">{device.model || "—"}</DetailRow>
              <DetailRow label="所属实验区">{device.labAreaName}</DetailRow>
            </dl>
            <dl className="divide-y divide-line/60">
              <DetailRow label="可用状态">
                {DEVICE_AVAILABILITY_META[device.status]?.label ?? device.status}
              </DetailRow>
              <DetailRow label="连接状态">
                {DEVICE_CONNECTIVITY_META[device.connectivity]?.label ?? device.connectivity}
              </DetailRow>
              <DetailRow label="最后心跳">
                {device.lastHeartbeatAt ? formatDateTime(device.lastHeartbeatAt, "full") : "—"}
              </DetailRow>
              <DetailRow label="位置坐标">
                {device.positionX !== null && device.positionY !== null
                  ? `X ${device.positionX} · Y ${device.positionY}`
                  : "未配置（按默认布局展示）"}
              </DetailRow>
            </dl>
          </div>

          <div className="rounded-xl border border-line/80 bg-surface-soft/70 px-3.5 py-3">
            <p className="text-[11px] font-medium text-muted">能力项</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {device.capabilities.length > 0 ? (
                device.capabilities.map((capability) => (
                  <span
                    key={capability.code}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1 text-[11px] text-ink-soft"
                  >
                    <span
                      aria-hidden
                      className="h-1.5 w-1.5 rounded-full bg-brand/70"
                    />
                    {capability.name || capabilityLabel(capability.code)}
                  </span>
                ))
              ) : (
                <span className="text-[11.5px] text-muted-soft">未配置能力项</span>
              )}
            </div>
            <p className="mt-2 text-[10.5px] leading-relaxed text-muted-soft">
              {typeMeta.description || "设备类型说明暂缺。"}
            </p>
          </div>

          {occupancy.occupied ? (
            <div className="flex items-start gap-2 rounded-xl border border-amber/25 bg-amber-soft/60 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-strong">
              <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {ACTIVE_OCCUPANCY_HINT} 名称、型号与维护责任人仍可修改；占用状态（OCCUPIED）由调度系统自动维护。
                {occupancy.applicationId ? (
                  <Link
                    href={`/experiments/${occupancy.applicationId}`}
                    className="ml-1 inline-flex items-center gap-0.5 font-medium underline underline-offset-2"
                  >
                    前往当前实验
                    <ArrowUpRight aria-hidden className="h-3 w-3" />
                  </Link>
                ) : null}
              </span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-muted-soft">
            <span className="inline-flex items-center gap-1">
              <Info aria-hidden className="h-3 w-3" />
              连接状态与心跳由现场控制系统上报；可用状态可由有权限账号维护，占用（OCCUPIED）由调度系统自动维护。
            </span>
            <span title={formatDateTime(device.updatedAt, "full")}>
              更新于 {formatDateTime(device.updatedAt, "short")}
            </span>
          </div>

          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
            {canWrite ? (
              <Button
                onClick={() => {
                  onEdit(device);
                }}
              >
                <Pencil aria-hidden className="h-4 w-4" />
                编辑设备
              </Button>
            ) : null}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
