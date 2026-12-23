/**
 * 数字孪生调度实时仿真（纯函数，只读推演）。
 *
 * 设计边界：
 * - 使用平台最新的排期日（各申请 plannedStartAt 的本地日期）作为仿真窗口；
 * - 以虚拟时钟 at 推演申请状态、步骤进度、设备/工位/共享区占用、队列和事件时间线；
 * - 输入来自平台数据库的排期/预约/流程定义与布局；不读取现场遥测、不写回业务状态；
 * - SCHEDULED/RUNNING 申请在云时钟越过计划结束时间后按"计划完成"推演，明确不代表真实完成。
 */
import type {
  TwinSimulationAppState,
  TwinSimulationApplicationDTO,
  TwinSimulationDTO,
  TwinSimulationEventDTO,
  TwinSimulationEventKind,
  TwinSimulationMetricsDTO,
  TwinSimulationRuleDTO,
  TwinSimulationStepDTO,
} from '@lab/shared';
import { dateKeyOf } from '../lib/ids';

export interface SimulationFlowStepInput {
  order: number;
  code: string;
  name: string;
  requiredConfirmation?: boolean;
}

export interface SimulationApplicationInput {
  id: string;
  code: string;
  name: string;
  priority: string;
  status: string;
  plannedStartAt: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  waitReasonCode: string | null;
  waitReasonDetail: string | null;
  steps: SimulationFlowStepInput[];
  interruptionStartedAt: Date | null;
}

export interface SimulationReservationInput {
  id: string;
  applicationId: string | null;
  resourceType: string;
  resourceId: string;
  reservedFrom: Date;
  reservedTo: Date;
  status: string;
}

export interface SimulationDeviceInput {
  id: string;
  code: string;
  name: string;
  type: string;
  status: string;
  connectivity: string;
  x: number;
  y: number;
  capabilities: string[];
}

export interface SimulationResourceInput {
  id: string;
  code: string;
  name: string;
  status: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SimulationSource {
  labArea: { id: string; code: string; name: string };
  layout: { version: string; width: number; height: number; updatedAt: string };
  devices: SimulationDeviceInput[];
  stations: SimulationResourceInput[];
  sharedRegions: SimulationResourceInput[];
  applications: SimulationApplicationInput[];
  reservations: SimulationReservationInput[];
}

interface DerivedApplication {
  input: SimulationApplicationInput;
  startAt: Date | null;
  endAt: Date | null;
  interruptAt: Date | null;
  priorityRank: number;
  simulatedStatus: TwinSimulationAppState;
  progress: number;
  steps: TwinSimulationStepDTO[];
  currentStep: SimulationFlowStepInput | null;
}

const MINUTE = 60_000;
const DEFAULT_DURATION = 45 * MINUTE;
const WINDOW_PAD = 15 * MINUTE;
const PRIORITY_RANK: Record<string, number> = { P1: 0, P2: 1, P3: 2 };

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);
const round1 = (value: number): number => Math.round(value * 10) / 10;

function progressAt(atMs: number, startMs: number | null, endMs: number | null): number {
  if (startMs === null || endMs === null || endMs <= startMs) return 0;
  return clamp01((atMs - startMs) / (endMs - startMs));
}

function simulatedState(
  sourceStatus: string,
  atMs: number,
  startMs: number | null,
  endMs: number | null,
  interruptMs: number | null,
): TwinSimulationAppState {
  if (sourceStatus === 'PENDING') return 'WAITING';
  if (sourceStatus === 'CANCELLED') return 'CANCELLED';
  if (startMs === null) return 'WAITING';
  if (sourceStatus === 'INTERRUPTED') {
    if (atMs < startMs) return 'SCHEDULED';
    const stop = interruptMs ?? startMs;
    return atMs < stop ? 'RUNNING' : 'INTERRUPTED';
  }
  if (atMs < startMs) return 'SCHEDULED';
  if (endMs !== null && atMs >= endMs) {
    if (sourceStatus === 'FAILED') return 'FAILED';
    if (sourceStatus === 'CANCELLING') return 'CANCELLED';
    return 'COMPLETED';
  }
  if (sourceStatus === 'CANCELLING') return 'CANCELLING';
  return 'RUNNING';
}

function buildSteps(
  steps: SimulationFlowStepInput[],
  state: TwinSimulationAppState,
  progress: number,
  atMs: number,
  startMs: number | null,
  endMs: number | null,
): { steps: TwinSimulationStepDTO[]; currentStep: SimulationFlowStepInput | null } {
  const ordered = [...steps].sort((a, b) => a.order - b.order);
  if (ordered.length === 0) return { steps: [], currentStep: null };
  const count = ordered.length;
  const activeIndex = progress >= 1 ? count : Math.min(count - 1, Math.floor(progress * count));
  const started =
    startMs !== null &&
    ['RUNNING', 'INTERRUPTED', 'CANCELLING', 'COMPLETED', 'FAILED', 'CANCELLED'].includes(state) &&
    atMs >= startMs;
  const duration = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : 0;
  const out = ordered.map((step, index): TwinSimulationStepDTO => {
    const stepStartMs = started && startMs !== null ? startMs + (duration * index) / count : null;
    const stepEndMs = started && startMs !== null ? startMs + (duration * (index + 1)) / count : null;
    let status: TwinSimulationStepDTO['status'] = 'PENDING';
    if (state === 'COMPLETED' && progress >= 1) status = 'DONE';
    else if (index < activeIndex) status = 'DONE';
    else if (index === activeIndex && started) status = 'RUNNING';
    if (state === 'CANCELLED' || state === 'WAITING' || state === 'SCHEDULED') {
      status = index < activeIndex && started ? 'DONE' : 'PENDING';
    }
    const reachedStart = stepStartMs !== null && atMs >= stepStartMs;
    const reachedEnd = stepEndMs !== null && atMs >= stepEndMs;
    return {
      order: step.order,
      code: step.code,
      name: step.name,
      status,
      startedAt: reachedStart ? new Date(stepStartMs!).toISOString() : null,
      endedAt: reachedEnd && status === 'DONE' ? new Date(stepEndMs!).toISOString() : null,
    };
  });
  const currentStep =
    state === 'COMPLETED' || state === 'FAILED' || state === 'CANCELLED' || state === 'WAITING' || state === 'SCHEDULED'
      ? null
      : (ordered[activeIndex] ?? null);
  return { steps: out, currentStep };
}

function windowFor(source: SimulationSource, now: Date) {
  const candidates = source.applications.filter(
    (app) => app.plannedStartAt !== null && app.status !== 'DRAFT' && app.status !== 'CANCELLED',
  );
  if (candidates.length === 0) {
    const start = now;
    const end = new Date(now.getTime() + 60 * MINUTE);
    return { dayKey: dateKeyOf(now), startAt: start, endAt: end, apps: [] as SimulationApplicationInput[] };
  }
  const latestMs = Math.max(...candidates.map((app) => app.plannedStartAt!.getTime()));
  const dayKey = dateKeyOf(new Date(latestMs));
  const apps = candidates.filter((app) => dateKeyOf(app.plannedStartAt!) === dayKey);
  let minStart = Infinity;
  let maxEnd = -Infinity;
  for (const app of apps) {
    const planned = app.plannedStartAt!;
    minStart = Math.min(minStart, planned.getTime());
    const reservations = source.reservations.filter((reservation) => reservation.applicationId === app.id);
    const maxReservationTo = Math.max(
      0,
      ...reservations.map((reservation) => reservation.reservedTo.getTime()),
    );
    const end =
      app.endedAt?.getTime() ??
      (maxReservationTo > 0 ? maxReservationTo : null) ??
      (app.startedAt?.getTime() ?? planned.getTime()) + DEFAULT_DURATION;
    maxEnd = Math.max(maxEnd, planned.getTime() + DEFAULT_DURATION, end);
  }
  return {
    dayKey,
    startAt: new Date(minStart - WINDOW_PAD),
    endAt: new Date(Math.max(maxEnd, minStart) + WINDOW_PAD),
    apps,
  };
}

const RULES: TwinSimulationRuleDTO[] = [
  { code: 'PRIORITY', title: '排序规则', detail: '优先级 P1 高 > P2 中 > P3 普通；同优先级按计划开始时间、入队时间升序。' },
  { code: 'EXCLUSIVE', title: '资源排他', detail: '同一设备 / 工位 / 共享区同一时间只允许一个有效预约；改期先释放旧预约再重新排队。' },
  { code: 'MAINTENANCE', title: '维护阻断', detail: '维护或停用资源的申请不进入排期；等待中的申请必须展示等待原因。' },
  { code: 'CONFIRM', title: '步骤确认', detail: '需交接确认的步骤在人工确认前保持待确认，不自动派发下一步。' },
  { code: 'BOUNDARY', title: '仿真边界', detail: '本大屏由虚拟时钟按平台排期/预约/流程推演，不读取现场遥测、不写回业务状态；不是现场实况。' },
];

/**
 * 构建某实验区在虚拟时刻 at 的仿真快照。
 */
export function buildTwinSimulation(
  source: SimulationSource,
  requestedAt: Date | null,
  now: Date = new Date(),
): TwinSimulationDTO {
  const windowData = windowFor(source, now);
  const windowStartMs = windowData.startAt.getTime();
  const windowEndMs = windowData.endAt.getTime();
  const atDate = requestedAt
    ? new Date(Math.min(windowEndMs, Math.max(windowStartMs, requestedAt.getTime())))
    : new Date(windowStartMs);
  const atMs = atDate.getTime();
  const reservationsByApp = new Map<string, SimulationReservationInput[]>();
  for (const reservation of source.reservations) {
    if (!reservation.applicationId) continue;
    const list = reservationsByApp.get(reservation.applicationId) ?? [];
    list.push(reservation);
    reservationsByApp.set(reservation.applicationId, list);
  }

  const derived: DerivedApplication[] = windowData.apps.map((app) => {
    const planned = app.plannedStartAt?.getTime() ?? null;
    const startMs = app.startedAt?.getTime() ?? planned;
    const reservations = reservationsByApp.get(app.id) ?? [];
    const maxReservationTo = Math.max(0, ...reservations.map((r) => r.reservedTo.getTime()));
    const endMs =
      app.endedAt?.getTime() ??
      (maxReservationTo > 0 ? maxReservationTo : null) ??
      (startMs !== null ? startMs + DEFAULT_DURATION : null);
    const interruptMs =
      app.status === 'INTERRUPTED' && startMs !== null
        ? Math.max(startMs, app.interruptionStartedAt?.getTime() ?? startMs + 10 * MINUTE)
        : null;
    const state = simulatedState(app.status, atMs, startMs, endMs, interruptMs);
    let progress = 0;
    if (state !== 'WAITING' && state !== 'SCHEDULED') {
      progress = progressAt(atMs, startMs, endMs);
      if (state === 'INTERRUPTED' && interruptMs !== null) {
        progress = progressAt(interruptMs, startMs, endMs);
      }
      if (state === 'COMPLETED' && endMs !== null && atMs >= endMs) progress = 1;
    }
    const { steps, currentStep } = buildSteps(app.steps, state, progress, atMs, startMs, endMs);
    return {
      input: app,
      startAt: startMs !== null ? new Date(startMs) : null,
      endAt: endMs !== null ? new Date(endMs) : null,
      interruptAt: interruptMs !== null ? new Date(interruptMs) : null,
      priorityRank: PRIORITY_RANK[app.priority] ?? 9,
      simulatedStatus: state,
      progress: clamp01(progress),
      steps,
      currentStep,
    };
  });

  /* 资源占用：排他；中断后保持 HELD（不自动释放）。 */
  const resourceAppAt = (resourceType: string, resourceId: string): DerivedApplication | null => {
    let best: DerivedApplication | null = null;
    for (const row of derived) {
      const resources = reservationsByApp.get(row.input.id) ?? [];
      for (const reservation of resources) {
        if (reservation.resourceType !== resourceType || reservation.resourceId !== resourceId) continue;
        const fromMs = reservation.reservedFrom.getTime();
        const toMs = reservation.reservedTo.getTime();
        if (atMs < fromMs) continue;
        const activeDuring = atMs >= fromMs && atMs < toMs;
        const heldAfterInterrupt =
          row.simulatedStatus === 'INTERRUPTED' && atMs >= fromMs && atMs >= (row.interruptAt?.getTime() ?? 0);
        if (!activeDuring && !heldAfterInterrupt) continue;
        if (!best || row.priorityRank < best.priorityRank) best = row;
      }
    }
    return best;
  };

  const resourceState = (
    resourceType: string,
    resourceId: string,
    originalStatus: string,
  ): { status: string; app: DerivedApplication | null } => {
    if (originalStatus === 'MAINTENANCE' || originalStatus === 'DISABLED') return { status: originalStatus, app: null };
    const app = resourceAppAt(resourceType, resourceId);
    if (!app) return { status: 'FREE', app: null };
    switch (app.simulatedStatus) {
      case 'INTERRUPTED':
      case 'CANCELLING':
        return { status: 'HELD', app };
      case 'SCHEDULED':
        return { status: 'RESERVED', app };
      case 'RUNNING':
        return { status: 'OCCUPIED', app };
      default:
        return { status: 'FREE', app: null };
    }
  };

  const resourceCenter = (app: DerivedApplication): { x: number; y: number } | null => {
    const reservations = reservationsByApp.get(app.input.id) ?? [];
    for (const reservation of reservations) {
      if (reservation.resourceType === 'STATION') {
        const station = source.stations.find((row) => row.id === reservation.resourceId);
        if (station) return { x: station.x + station.width / 2, y: station.y + station.height / 2 };
      }
      if (reservation.resourceType === 'SHARED_REGION') {
        const region = source.sharedRegions.find((row) => row.id === reservation.resourceId);
        if (region) return { x: region.x + region.width / 2, y: region.y + region.height / 2 };
      }
    }
    return null;
  };

  const devices = source.devices.map((device, index) => {
    const { status, app } = resourceState('DEVICE', device.id, device.status);
    let x = device.x;
    let y = device.y;
    if (app && app.simulatedStatus === 'RUNNING') {
      const target = resourceCenter(app);
      if (target) {
        // 前 15% 移向目标资源，中间在资源处工作，最后 15% 回到原位
        const p = app.progress;
        const factor = p < 0.15 ? p / 0.15 : p > 0.85 ? (1 - p) / 0.15 : 1;
        x = device.x + (target.x - device.x) * clamp01(factor);
        y = device.y + (target.y - device.y) * clamp01(factor);
        const wiggle = Math.sin(atMs / 900 + index);
        x += wiggle * 4;
        y += Math.cos(atMs / 1100 + index) * 3;
      }
    }
    const availability =
      status === 'MAINTENANCE' || status === 'DISABLED'
        ? status
        : status === 'OCCUPIED' || status === 'HELD' || status === 'RESERVED'
          ? 'OCCUPIED'
          : 'AVAILABLE';
    return {
      id: device.id,
      code: device.code,
      name: device.name,
      type: device.type,
      status: availability,
      connectivity: device.connectivity,
      x: round1(x),
      y: round1(y),
      capabilities: device.capabilities,
      currentApplicationCode: app?.input.code ?? null,
      currentApplicationId: app?.input.id ?? null,
    };
  });

  const stations = source.stations.map((station) => {
    const { status, app } = resourceState('STATION', station.id, station.status);
    return {
      id: station.id,
      code: station.code,
      name: station.name,
      status,
      x: station.x,
      y: station.y,
      width: station.width,
      height: station.height,
      currentApplicationCode: app?.input.code ?? null,
    };
  });

  const sharedRegions = source.sharedRegions.map((region) => {
    const { status, app } = resourceState('SHARED_REGION', region.id, region.status);
    return {
      id: region.id,
      code: region.code,
      name: region.name,
      status,
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
      currentApplicationCode: app?.input.code ?? null,
    };
  });

  const applications: TwinSimulationApplicationDTO[] = derived.map((row) => ({
    id: row.input.id,
    code: row.input.code,
    name: row.input.name,
    priority: row.input.priority as TwinSimulationApplicationDTO['priority'],
    sourceStatus: row.input.status as TwinSimulationApplicationDTO['sourceStatus'],
    simulatedStatus: row.simulatedStatus,
    plannedStartAt: iso(row.input.plannedStartAt),
    startAt: iso(row.startAt),
    endAt: iso(row.endAt),
    progress: round1(row.progress * 100),
    waitReasonCode: row.input.waitReasonCode,
    waitReasonDetail: row.input.waitReasonDetail,
    currentStepCode: row.currentStep?.code ?? null,
    currentStepName: row.currentStep?.name ?? null,
    steps: row.steps,
  }));

  const waiting = derived
    .filter((row) => row.simulatedStatus === 'WAITING')
    .sort((a, b) => {
      if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
      const aPlan = a.input.plannedStartAt?.getTime() ?? 0;
      const bPlan = b.input.plannedStartAt?.getTime() ?? 0;
      if (aPlan !== bPlan) return aPlan - bPlan;
      return a.input.createdAt.getTime() - b.input.createdAt.getTime();
    });
  const queue = waiting.map((row, index) => ({
    applicationId: row.input.id,
    code: row.input.code,
    name: row.input.name,
    priority: row.input.priority as TwinSimulationApplicationDTO['priority'],
    position: index + 1,
    plannedStartAt: iso(row.input.plannedStartAt),
    waitReasonCode: row.input.waitReasonCode,
    waitReasonDetail: row.input.waitReasonDetail,
  }));

  /* 事件时间线：计划 / 开始 / 中断 / 完成 / 失败 / 取消 */
  const events: TwinSimulationEventDTO[] = [];
  const addEvent = (at: Date | null, kind: TwinSimulationEventKind, app: string | null, message: string, suffix: string) => {
    if (!at) return;
    if (at.getTime() < windowStartMs || at.getTime() > windowEndMs) return;
    events.push({ id: `${app ?? 'area'}:${suffix}:${at.getTime()}`, at: at.toISOString(), kind, applicationCode: app, message });
  };
  for (const row of derived) {
    const { input, startAt, endAt, interruptAt } = row;
    addEvent(input.plannedStartAt, 'PLAN', input.code, `进入排期计划：${input.code}`, 'plan');
    if (input.status === 'PENDING') {
      addEvent(windowData.startAt, 'WAIT', input.code, `等待中：${input.code} — ${input.waitReasonCode ?? '资源未就绪'}`, 'wait');
    } else if (input.status !== 'CANCELLED') {
      addEvent(startAt, 'START', input.code, `开始执行：${input.code}`, 'start');
    }
    if (input.status === 'INTERRUPTED') {
      addEvent(interruptAt, 'INTERRUPT', input.code, `异常中断，资源保留待核实：${input.code}`, 'interrupt');
    }
    const finishKind: TwinSimulationEventKind =
      input.status === 'FAILED' ? 'FAIL' : input.status === 'CANCELLING' ? 'CANCEL' : 'COMPLETE';
    const finishText =
      input.status === 'FAILED'
        ? `执行失败：${input.code}`
        : input.status === 'CANCELLING'
          ? `取消已生效（仿真）：${input.code}`
          : `执行完成（仿真）：${input.code}`;
    if (input.status !== 'PENDING' && input.status !== 'CANCELLED' && input.status !== 'INTERRUPTED') {
      addEvent(endAt, finishKind, input.code, finishText, 'finish');
    }
  }
  events.sort((a, b) => a.at.localeCompare(b.at));

  const count = (state: TwinSimulationAppState) => derived.filter((row) => row.simulatedStatus === state).length;
  const availableDevices = devices.filter((device) => device.status === 'AVAILABLE').length;
  const occupiedDevices = devices.filter((device) => device.status === 'OCCUPIED').length;
  const maintenanceDevices = devices.filter((device) => device.status === 'MAINTENANCE').length;
  const disabledDevices = devices.filter((device) => device.status === 'DISABLED').length;
  const usable = availableDevices + occupiedDevices;
  const metrics: TwinSimulationMetricsDTO = {
    total: derived.length,
    waiting: count('WAITING'),
    scheduled: count('SCHEDULED'),
    running: count('RUNNING'),
    interrupted: count('INTERRUPTED'),
    cancelling: count('CANCELLING'),
    completed: count('COMPLETED'),
    failed: count('FAILED'),
    cancelled: count('CANCELLED'),
    availableDevices,
    occupiedDevices,
    maintenanceDevices,
    disabledDevices,
    deviceUtilizationPct: usable > 0 ? Math.round((occupiedDevices / usable) * 100) : 0,
  };

  return {
    labArea: source.labArea,
    layout: source.layout,
    devices: devices as TwinSimulationDTO['devices'],
    stations: stations as TwinSimulationDTO['stations'],
    sharedRegions: sharedRegions as TwinSimulationDTO['sharedRegions'],
    serverTime: now.toISOString(),
    simulation: {
      virtualAt: atDate.toISOString(),
      tickMs: 1000,
      boundary: '虚拟时钟调度推演（非现场实况，不写回业务状态）',
      speedOptions: [60, 300, 900],
      window: {
        startAt: windowData.startAt.toISOString(),
        endAt: windowData.endAt.toISOString(),
        dayKey: windowData.dayKey,
        defaultAt: windowData.startAt.toISOString(),
      },
    },
    applications,
    queue,
    events,
    metrics,
    rules: RULES,
  };
}

export function windowMsOf(snapshot: Pick<TwinSimulationDTO, 'simulation'>): number {
  return new Date(snapshot.simulation.window.endAt).getTime() - new Date(snapshot.simulation.window.startAt).getTime();
}
