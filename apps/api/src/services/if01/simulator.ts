/**
 * Phase 2 / T2-20：IF-01 Port 的确定性模拟器实现（内存态）。
 *
 * 仅用于模拟器契约/故障注入/本地 E2E；不代表真实现场协议。生产必须显式切换真实 Adapter。
 * 语义（与 D5 IF-01 / 02-architecture §6 对齐）：
 *  - M04 task_dispatch：同 dispatchKey 重复发送不重复执行（幂等返回 accepted 状态）；
 *  - M05 task_accept：默认自动受理；可注入拒绝；
 *  - M06 step_feedback：仅接受已受理任务的 STARTED/PROGRESS/COMPLETED/FAILED；
 *  - M09 task_stop：同 stopKey 幂等；可注入"未确认"（不返回 stop_ack）；
 *  - M01/M02/M12：心跳/设备状态/链路状态事件（供入站处理器消费）；
 *  - 迟到/未知 dispatchKey 的反馈只记录为拒绝，不改变任务终态。
 */
import { createHash } from 'node:crypto';

/** M11 state_snapshot 校验和口径：对 snapshot 对象 JSON.stringify 后 SHA-256（十六进制小写） */
export function if01SnapshotChecksum(snapshot: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

export type If01DeviceState = 'ONLINE' | 'OFFLINE' | 'LOST';

export interface If01DeviceSeed {
  deviceId: string;
  linkId?: string;
  state?: If01DeviceState;
}

export interface If01DispatchCommand {
  dispatchKey: string;
  runNo: string;
  stepKey: string;
  action: string;
  target: { deviceId: string; stationId?: string; regionId?: string };
  params?: Record<string, unknown>;
  deadline?: string;
}

export interface If01StopCommand {
  stopKey: string;
  dispatchKey: string;
  reason?: string;
}

export type If01TaskStatus =
  | 'DISPATCHED'
  | 'ACCEPTED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'STOPPED';

export interface If01Task {
  dispatchKey: string;
  runNo: string;
  stepKey: string;
  action: string;
  deviceId: string;
  status: If01TaskStatus;
  stopKey?: string;
  updatedAt: string;
}

export interface If01TaskAcceptEvent {
  messageType: 'M05';
  messageId: string;
  dispatchKey: string;
  accepted: boolean;
  rejectCode?: string;
}

export interface If01StepFeedbackEvent {
  messageType: 'M06';
  eventId: string;
  dispatchKey: string;
  phase: 'STARTED' | 'PROGRESS' | 'COMPLETED' | 'FAILED';
  result?: Record<string, unknown>;
  occurredAt: string;
}

export interface If01StopAckEvent {
  messageType: 'M09';
  messageId: string;
  stopKey: string;
  dispatchKey: string;
  confirmed: boolean;
}

export interface If01HandoverConfirmEvent {
  messageType: 'M07';
  eventId: string;
  dispatchKey: string;
  confirmed: boolean;
  confirmedBy?: string;
  occurredAt: string;
}

export interface If01ManualTakeoverEvent {
  messageType: 'M08';
  eventId: string;
  deviceId: string;
  takeoverState: 'STARTED' | 'ENDED';
  operator: string;
  controlMode: 'MANUAL' | 'AUTO' | 'SAFE';
  verification?: Record<string, unknown>;
  occurredAt: string;
}

export interface If01SafetyInterlockEvent {
  messageType: 'M10';
  messageId: string;
  /** 设备 ID 或实验区 ID */
  scopeId: string;
  interlockCode: string;
  interlockState: 'TRIGGERED' | 'RESET';
  severity: 'HIGH' | 'CRITICAL';
  occurredAt: string;
}

export interface If01StateSnapshotEvent {
  messageType: 'M11';
  messageId: string;
  snapshotId: string;
  snapshotSeq: number;
  deviceId?: string;
  capturedAt: string;
  snapshot: Record<string, unknown>;
  checksum: string;
}

export interface If01HeartbeatEvent {
  messageType: 'M01';
  messageId: string;
  deviceId: string;
  linkState: 'ONLINE' | 'DEGRADED';
  occurredAt: string;
}

export interface If01DeviceStatusEvent {
  messageType: 'M02';
  messageId: string;
  deviceId: string;
  state: { availability: string; connectivity: string; operatingMode?: string };
  occurredAt: string;
}

export interface If01LinkStatusEvent {
  messageType: 'M12';
  messageId: string;
  linkId: string;
  state: 'UP' | 'DOWN';
  occurredAt: string;
}

export type If01InboundEvent =
  | If01TaskAcceptEvent
  | If01StepFeedbackEvent
  | If01StopAckEvent
  | If01HandoverConfirmEvent
  | If01ManualTakeoverEvent
  | If01SafetyInterlockEvent
  | If01StateSnapshotEvent
  | If01HeartbeatEvent
  | If01DeviceStatusEvent
  | If01LinkStatusEvent;

export interface SimulatorOptions {
  devices?: If01DeviceSeed[];
  /** 自动受理 M04（默认 true）；false 时不返回 M05，用于受理超时故障注入 */
  autoAccept?: boolean;
  /** 停机回执模式；UNCONFIRMED 时不返回 stop_ack，用于停止未确认故障注入 */
  stopAckMode?: 'CONFIRMED' | 'UNCONFIRMED';
  /** 可选时钟（测试确定性）；默认真实时间 */
  now?: () => Date;
}

/**
 * IF-01 模拟器。所有状态都在内存中；Adapter 不直接写业务表（由后续入站处理器经领域命令落库）。
 */
export class SimulatorIf01Adapter {
  private readonly autoAccept: boolean;
  private readonly stopAckMode: 'CONFIRMED' | 'UNCONFIRMED';
  private readonly now: () => Date;
  private readonly devices = new Map<string, { state: If01DeviceState; linkId?: string }>();
  private readonly tasks = new Map<string, If01Task>();
  private readonly acceptedStops = new Set<string>();
  private readonly seenMessages = new Set<string>();
  private inbound: If01InboundEvent[] = [];
  private seq = 0;

  constructor(options: SimulatorOptions = {}) {
    this.autoAccept = options.autoAccept ?? true;
    this.stopAckMode = options.stopAckMode ?? 'CONFIRMED';
    this.now = options.now ?? (() => new Date());
    for (const device of options.devices ?? []) {
      this.devices.set(device.deviceId, { state: device.state ?? 'ONLINE', linkId: device.linkId });
    }
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `SIM-${prefix}-${String(this.seq).padStart(4, '0')}`;
  }

  private at(): string {
    return this.now().toISOString();
  }

  /** M04：平台 → 模拟现场；返回是否首次派发（重复 dispatchKey 不重复执行） */
  sendDispatch(command: If01DispatchCommand): { ok: boolean; duplicated: boolean; accepted: boolean; reason?: string } {
    const existing = this.tasks.get(command.dispatchKey);
    if (existing) {
      // 幂等：重复 dispatchKey 不重复动作；若首次被受理，重发仍回 accepted=true 的受理回执
      if (existing.status === 'ACCEPTED' || existing.status === 'RUNNING') {
        this.pushInbound({
          messageType: 'M05',
          messageId: this.nextId('M05'),
          dispatchKey: command.dispatchKey,
          accepted: true,
        });
        return { ok: true, duplicated: true, accepted: true };
      }
      return { ok: true, duplicated: true, accepted: false, reason: 'DUPLICATE_TERMINAL_TASK' };
    }
    const device = this.devices.get(command.target.deviceId);
    if (!device || device.state !== 'ONLINE') {
      this.tasks.set(command.dispatchKey, {
        dispatchKey: command.dispatchKey,
        runNo: command.runNo,
        stepKey: command.stepKey,
        action: command.action,
        deviceId: command.target.deviceId,
        status: 'FAILED',
        updatedAt: this.at(),
      });
      this.pushInbound({
        messageType: 'M05',
        messageId: this.nextId('M05'),
        dispatchKey: command.dispatchKey,
        accepted: false,
        rejectCode: !device ? 'INVALID_TARGET' : 'DEVICE_OFFLINE',
      });
      return { ok: false, duplicated: false, accepted: false, reason: !device ? 'INVALID_TARGET' : 'DEVICE_OFFLINE' };
    }
    this.tasks.set(command.dispatchKey, {
      dispatchKey: command.dispatchKey,
      runNo: command.runNo,
      stepKey: command.stepKey,
      action: command.action,
      deviceId: command.target.deviceId,
      status: 'DISPATCHED',
      updatedAt: this.at(),
    });
    if (!this.autoAccept) return { ok: true, duplicated: false, accepted: false, reason: 'AUTO_ACCEPT_DISABLED' };
    this.tasks.get(command.dispatchKey)!.status = 'ACCEPTED';
    this.tasks.get(command.dispatchKey)!.updatedAt = this.at();
    this.pushInbound({
      messageType: 'M05',
      messageId: this.nextId('M05'),
      dispatchKey: command.dispatchKey,
      accepted: true,
    });
    return { ok: true, duplicated: false, accepted: true };
  }

  /** 测试/模拟器内部：注入步骤反馈（M06）→ 入站事件队列 */
  emitStepFeedback(
    dispatchKey: string,
    phase: If01StepFeedbackEvent['phase'],
    result?: Record<string, unknown>,
  ): If01StepFeedbackEvent | null {
    const task = this.tasks.get(dispatchKey);
    if (!task || (task.status !== 'ACCEPTED' && task.status !== 'RUNNING')) return null;
    if (phase === 'STARTED' || phase === 'PROGRESS') task.status = 'RUNNING';
    if (phase === 'COMPLETED') task.status = 'COMPLETED';
    if (phase === 'FAILED') task.status = 'FAILED';
    task.updatedAt = this.at();
    const event: If01StepFeedbackEvent = {
      messageType: 'M06',
      eventId: this.nextId('M06'),
      dispatchKey,
      phase,
      ...(result ? { result } : {}),
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 测试/模拟器内部：现场终端交接确认（M07 入站事件） */
  emitHandoverConfirm(dispatchKey: string, confirmedBy = 'SIMULATOR-FIELD'): If01HandoverConfirmEvent | null {
    const task = this.tasks.get(dispatchKey);
    if (!task || (task.status !== 'ACCEPTED' && task.status !== 'RUNNING')) return null;
    const event: If01HandoverConfirmEvent = {
      messageType: 'M07',
      eventId: this.nextId('M07'),
      dispatchKey,
      confirmed: true,
      confirmedBy,
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 测试/模拟器内部：人工接管开始/结束（M08 入站事件；ENDED 可带恢复确认 verification） */
  emitManualTakeover(
    deviceId: string,
    takeoverState: If01ManualTakeoverEvent['takeoverState'],
    options: { operator?: string; controlMode?: If01ManualTakeoverEvent['controlMode']; verification?: Record<string, unknown> } = {},
  ): If01ManualTakeoverEvent | null {
    if (!this.devices.has(deviceId)) return null;
    const event: If01ManualTakeoverEvent = {
      messageType: 'M08',
      eventId: this.nextId('M08'),
      deviceId,
      takeoverState,
      operator: options.operator ?? 'SIMULATOR-OPERATOR',
      controlMode: options.controlMode ?? (takeoverState === 'STARTED' ? 'MANUAL' : 'AUTO'),
      ...(options.verification ? { verification: options.verification } : {}),
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 测试/模拟器内部：急停/防护/联锁触发或复位（M10 入站事件；scope 可为设备或实验区） */
  emitSafetyInterlock(
    scopeId: string,
    options: {
      interlockState?: If01SafetyInterlockEvent['interlockState'];
      interlockCode?: string;
      severity?: If01SafetyInterlockEvent['severity'];
    } = {},
  ): If01SafetyInterlockEvent {
    const event: If01SafetyInterlockEvent = {
      messageType: 'M10',
      messageId: this.nextId('M10'),
      scopeId,
      interlockCode: options.interlockCode ?? 'E-STOP',
      interlockState: options.interlockState ?? 'TRIGGERED',
      severity: options.severity ?? 'CRITICAL',
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 测试/模拟器内部：state_snapshot（M11 入站事件；checksum 对 snapshot JSON 做 SHA-256） */
  emitStateSnapshot(
    snapshot: Record<string, unknown>,
    options: { deviceId?: string; snapshotSeq?: number; snapshotId?: string; timestamp?: string } = {},
  ): If01StateSnapshotEvent {
    const event: If01StateSnapshotEvent = {
      messageType: 'M11',
      messageId: this.nextId('M11'),
      snapshotId: options.snapshotId ?? `SNAP-${this.seq}`,
      snapshotSeq: options.snapshotSeq ?? this.seq,
      ...(options.deviceId ? { deviceId: options.deviceId } : {}),
      capturedAt: options.timestamp ?? this.at(),
      snapshot,
      checksum: if01SnapshotChecksum(snapshot),
    };
    this.pushInbound(event);
    return event;
  }

  /** M09：平台 → 模拟现场；同 stopKey 幂等，UNCONFIRMED 模式不返回 stop_ack */
  sendStop(command: If01StopCommand): { ok: boolean; duplicated: boolean; confirmed: boolean } {
    if (this.acceptedStops.has(command.stopKey)) {
      return { ok: true, duplicated: true, confirmed: false };
    }
    this.acceptedStops.add(command.stopKey);
    const task = this.tasks.get(command.dispatchKey);
    if (task) {
      task.status = 'STOPPED';
      task.stopKey = command.stopKey;
      task.updatedAt = this.at();
    }
    if (this.stopAckMode === 'UNCONFIRMED') return { ok: true, duplicated: false, confirmed: false };
    this.pushInbound({
      messageType: 'M09',
      messageId: this.nextId('M09'),
      stopKey: command.stopKey,
      dispatchKey: command.dispatchKey,
      confirmed: true,
    });
    return { ok: true, duplicated: false, confirmed: true };
  }

  /** 模拟器产生 M01 heartbeat（入站） */
  heartbeat(deviceId: string, linkState: If01HeartbeatEvent['linkState'] = 'ONLINE'): If01HeartbeatEvent | null {
    const device = this.devices.get(deviceId);
    if (!device) return null;
    const event: If01HeartbeatEvent = {
      messageType: 'M01',
      messageId: this.nextId('M01'),
      deviceId,
      linkState,
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 模拟器产生 M02 device_status（入站） */
  deviceStatus(deviceId: string, state: If01DeviceStatusEvent['state']): If01DeviceStatusEvent | null {
    if (!this.devices.has(deviceId)) return null;
    const event: If01DeviceStatusEvent = {
      messageType: 'M02',
      messageId: this.nextId('M02'),
      deviceId,
      state,
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 模拟器产生 M12 link_status（入站） */
  linkStatus(linkId: string, state: If01LinkStatusEvent['state']): If01LinkStatusEvent {
    const event: If01LinkStatusEvent = {
      messageType: 'M12',
      messageId: this.nextId('M12'),
      linkId,
      state,
      occurredAt: this.at(),
    };
    this.pushInbound(event);
    return event;
  }

  /** 故障注入：将设备置为指定连接状态（之后派发会被拒绝） */
  setDeviceState(deviceId: string, state: If01DeviceState): void {
    const device = this.devices.get(deviceId);
    if (device) device.state = state;
  }

  getTask(dispatchKey: string): If01Task | undefined {
    return this.tasks.get(dispatchKey);
  }

  /** 平台/Worker 拉取入站事件（拉走后清空） */
  drainInbound(): If01InboundEvent[] {
    const events = this.inbound;
    this.inbound = [];
    return events;
  }

  private pushInbound(event: If01InboundEvent): void {
    // 幂等保护：同一 messageId/eventId 不重复入队
    const id = 'messageId' in event ? event.messageId : event.eventId;
    const key = `${event.messageType}:${id}`;
    if (this.seenMessages.has(key)) return;
    this.seenMessages.add(key);
    this.inbound.push(event);
  }
}

/** 兼容别名：架构文档中的 Port 命名为 If01Port；模拟器实现该语义 */
export type If01Port = SimulatorIf01Adapter;
