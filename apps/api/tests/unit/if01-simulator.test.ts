/**
 * T2-20 单元：IF-01 模拟器（Port 语义）——派发幂等、受理/拒绝、步骤反馈、停止回执、入站事件。
 */
import { describe, expect, it } from 'vitest';
import {
  SimulatorIf01Adapter,
  type If01DispatchCommand,
} from '../../src/services/if01/simulator';

const fixedClock = () => new Date('2026-12-23T02:00:00.000Z');

function dispatch(overrides: Partial<If01DispatchCommand> = {}): If01DispatchCommand {
  return {
    dispatchKey: 'DSP-TEST-0001-a1',
    runNo: 'RUN-TEST-0001',
    stepKey: 'STEP-1',
    action: 'FEED',
    target: { deviceId: 'DEV-TEST-1' },
    ...overrides,
  };
}

describe('T2-20 IF-01 SimulatorIf01Adapter', () => {
  it('M04 正常派发 → 自动受理 M05(accepted=true)，任务进入 ACCEPTED', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    const result = sim.sendDispatch(dispatch());
    expect(result).toMatchObject({ ok: true, duplicated: false, accepted: true });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('ACCEPTED');
    const events = sim.drainInbound();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ messageType: 'M05', dispatchKey: 'DSP-TEST-0001-a1', accepted: true });
  });

  it('同 dispatchKey 重复发送不重复执行（幂等回执）', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    sim.sendDispatch(dispatch());
    sim.drainInbound();
    const duplicate = sim.sendDispatch(dispatch());
    expect(duplicate).toMatchObject({ ok: true, duplicated: true, accepted: true });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('ACCEPTED');
    expect(sim.drainInbound()).toHaveLength(1);
  });

  it('离线/未知设备 → M05(accepted=false, rejectCode)；不会进入执行态', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1', state: 'OFFLINE' }], now: fixedClock });
    const offline = sim.sendDispatch(dispatch());
    expect(offline).toMatchObject({ ok: false, accepted: false, reason: 'DEVICE_OFFLINE' });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('FAILED');
    expect(sim.drainInbound()[0]).toMatchObject({ messageType: 'M05', accepted: false, rejectCode: 'DEVICE_OFFLINE' });

    const unknown = sim.sendDispatch(dispatch({ dispatchKey: 'DSP-UNKNOWN-a1', target: { deviceId: 'NOPE' } }));
    expect(unknown.reason).toBe('INVALID_TARGET');
  });

  it('autoAccept=false 模拟受理超时：任务停在 DISPATCHED 且无 M05', () => {
    const sim = new SimulatorIf01Adapter({
      devices: [{ deviceId: 'DEV-TEST-1' }],
      autoAccept: false,
      now: fixedClock,
    });
    const result = sim.sendDispatch(dispatch());
    expect(result).toMatchObject({ ok: true, duplicated: false, accepted: false, reason: 'AUTO_ACCEPT_DISABLED' });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('DISPATCHED');
    expect(sim.drainInbound()).toHaveLength(0);
  });

  it('M06 步骤反馈：STARTED→RUNNING→COMPLETED；终态后不再接受反馈，未知键返回 null', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    sim.sendDispatch(dispatch());
    sim.drainInbound();
    expect(sim.emitStepFeedback('DSP-TEST-0001-a1', 'STARTED')).toMatchObject({ messageType: 'M06', phase: 'STARTED' });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('RUNNING');
    expect(sim.emitStepFeedback('DSP-TEST-0001-a1', 'COMPLETED', { ok: true })).toMatchObject({
      messageType: 'M06',
      phase: 'COMPLETED',
      result: { ok: true },
    });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('COMPLETED');
    expect(sim.emitStepFeedback('DSP-TEST-0001-a1', 'FAILED')).toBeNull();
    expect(sim.emitStepFeedback('NOT-EXIST', 'STARTED')).toBeNull();
    expect(sim.drainInbound().map((event) => event.messageType)).toEqual(['M06', 'M06']);
  });

  it('M09 停止：同 stopKey 幂等；UNCONFIRMED 模式不产生 stop_ack', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    sim.sendDispatch(dispatch());
    sim.drainInbound();
    const stop = sim.sendStop({ stopKey: 'STP-DSP-TEST-0001-a1', dispatchKey: 'DSP-TEST-0001-a1' });
    expect(stop).toMatchObject({ ok: true, duplicated: false, confirmed: true });
    expect(sim.getTask('DSP-TEST-0001-a1')?.status).toBe('STOPPED');
    expect(sim.sendStop({ stopKey: 'STP-DSP-TEST-0001-a1', dispatchKey: 'DSP-TEST-0001-a1' })).toMatchObject({
      duplicated: true,
      confirmed: false,
    });
    expect(sim.drainInbound()).toHaveLength(1);

    const silent = new SimulatorIf01Adapter({
      devices: [{ deviceId: 'DEV-TEST-1' }],
      stopAckMode: 'UNCONFIRMED',
      now: fixedClock,
    });
    silent.sendDispatch(dispatch());
    silent.drainInbound();
    expect(silent.sendStop({ stopKey: 'STP-X', dispatchKey: 'DSP-TEST-0001-a1' })).toMatchObject({
      confirmed: false,
      duplicated: false,
    });
    expect(silent.drainInbound()).toHaveLength(0);
  });

  it('M01/M02/M12 事件可生成并拉取；未知设备心跳返回 null', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1', linkId: 'LINK-A' }], now: fixedClock });
    expect(sim.heartbeat('DEV-TEST-1')).toMatchObject({ messageType: 'M01', deviceId: 'DEV-TEST-1', linkState: 'ONLINE' });
    expect(sim.heartbeat('NOPE')).toBeNull();
    expect(sim.deviceStatus('DEV-TEST-1', { availability: 'OCCUPIED', connectivity: 'ONLINE' })).toMatchObject({
      messageType: 'M02',
      deviceId: 'DEV-TEST-1',
    });
    expect(sim.linkStatus('LINK-A', 'DOWN')).toMatchObject({ messageType: 'M12', linkId: 'LINK-A', state: 'DOWN' });
    const events = sim.drainInbound();
    expect(events.map((event) => event.messageType)).toEqual(['M01', 'M02', 'M12']);
    expect(sim.drainInbound()).toEqual([]);
  });

  it('M07 handover_confirm：仅活动任务可生成现场交接确认事件，未知键返回 null', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    expect(sim.emitHandoverConfirm('DSP-TEST-0001-a1')).toBeNull();
    sim.sendDispatch(dispatch());
    sim.drainInbound();
    const handover = sim.emitHandoverConfirm('DSP-TEST-0001-a1', '现场终端-1');
    expect(handover).toMatchObject({
      messageType: 'M07',
      dispatchKey: 'DSP-TEST-0001-a1',
      confirmed: true,
      confirmedBy: '现场终端-1',
    });
    expect(sim.emitHandoverConfirm('NO-SUCH')).toBeNull();
    expect(sim.drainInbound().map((event) => event.messageType)).toEqual(['M07']);
  });

  it('M08 manual_takeover：设备存在才生成；STARTED 默认 MANUAL，ENDED 可带 verification', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    expect(sim.emitManualTakeover('NOPE', 'STARTED')).toBeNull();
    const started = sim.emitManualTakeover('DEV-TEST-1', 'STARTED', { operator: '现场张工' });
    expect(started).toMatchObject({
      messageType: 'M08',
      deviceId: 'DEV-TEST-1',
      takeoverState: 'STARTED',
      operator: '现场张工',
      controlMode: 'MANUAL',
    });
    const ended = sim.emitManualTakeover('DEV-TEST-1', 'ENDED', {
      verification: { canContinue: true },
    });
    expect(ended).toMatchObject({ messageType: 'M08', takeoverState: 'ENDED', controlMode: 'AUTO' });
    expect(ended?.verification).toEqual({ canContinue: true });
    expect(sim.drainInbound().map((event) => event.messageType)).toEqual(['M08', 'M08']);
  });

  it('M10 safety_interlock：TRIGGERED/RESET 与 severity/code 可注入，事件入队', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    const triggered = sim.emitSafetyInterlock('DEV-TEST-1', {
      interlockCode: 'DOOR-01',
      severity: 'HIGH',
    });
    expect(triggered).toMatchObject({
      messageType: 'M10',
      scopeId: 'DEV-TEST-1',
      interlockCode: 'DOOR-01',
      interlockState: 'TRIGGERED',
      severity: 'HIGH',
    });
    const reset = sim.emitSafetyInterlock('AREA-ANY', { interlockState: 'RESET' });
    expect(reset).toMatchObject({ interlockState: 'RESET', interlockCode: 'E-STOP', severity: 'CRITICAL' });
    expect(sim.drainInbound().map((event) => event.messageType)).toEqual(['M10', 'M10']);
  });

  it('M11 state_snapshot：生成带 SHA-256 checksum 的快照事件并入队', () => {
    const sim = new SimulatorIf01Adapter({ devices: [{ deviceId: 'DEV-TEST-1' }], now: fixedClock });
    const snapshot = { device: { id: 'DEV-TEST-1', mode: 'IDLE' }, seq: 5 };
    const event = sim.emitStateSnapshot(snapshot, {
      deviceId: 'DEV-TEST-1',
      snapshotSeq: 5,
      snapshotId: 'SNAP-TEST-1',
    });
    expect(event).toMatchObject({
      messageType: 'M11',
      snapshotId: 'SNAP-TEST-1',
      snapshotSeq: 5,
      deviceId: 'DEV-TEST-1',
      capturedAt: '2026-12-23T02:00:00.000Z',
      snapshot,
    });
    expect(event.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(sim.drainInbound().map((item) => item.messageType)).toEqual(['M11']);
  });
});
