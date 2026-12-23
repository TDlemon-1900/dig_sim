/**
 * 数字孪生虚拟时钟推演：队列排序、SCHEDULED→RUNNING→COMPLETED、INTERRUPTED→HELD。
 */
import { describe, expect, it } from 'vitest';
import {
  buildTwinSimulation,
  type SimulationApplicationInput,
  type SimulationReservationInput,
  type SimulationSource,
} from '../../src/services/twin-simulation';

const at = (value: string) => new Date(value);
const steps = [
  { order: 1, code: 'S1', name: '样件上料' },
  { order: 2, code: 'S2', name: '抓取' },
];

function baseSource(applications: SimulationApplicationInput[], reservations: SimulationReservationInput[] = []): SimulationSource {
  return {
    labArea: { id: 'area-1', code: 'AREA-T', name: '测试实验区' },
    layout: { version: 'v-test', width: 1000, height: 620, updatedAt: '2026-12-22T00:00:00.000Z' },
    devices: [
      {
        id: 'dev-1',
        code: 'AMR-T1',
        name: '测试机器人',
        type: 'MOBILE_ROBOT',
        status: 'AVAILABLE',
        connectivity: 'ONLINE',
        x: 100,
        y: 200,
        capabilities: ['TRANSFER'],
      },
    ],
    stations: [
      { id: 'st-1', code: 'ST-T1', name: '测试工位', status: 'FREE', x: 500, y: 200, width: 120, height: 80 },
    ],
    sharedRegions: [
      { id: 'sr-1', code: 'SR-T1', name: '测试共享区', status: 'FREE', x: 650, y: 300, width: 100, height: 80 },
    ],
    applications,
    reservations,
  };
}

function app(partial: Partial<SimulationApplicationInput> & Pick<SimulationApplicationInput, 'id' | 'code' | 'name' | 'status' | 'plannedStartAt'>): SimulationApplicationInput {
  return {
    priority: 'P2',
    startedAt: null,
    endedAt: null,
    createdAt: partial.plannedStartAt ?? at('2026-12-22T00:00:00.000Z'),
    waitReasonCode: null,
    waitReasonDetail: null,
    steps,
    interruptionStartedAt: null,
    ...partial,
  };
}

describe('数字孪生虚拟时钟推演', () => {
  it('等待队列按 优先级→计划开始时间→创建时间 排序；等待原因与指标可见', () => {
    const source = baseSource([
      app({ id: 'b', code: 'EXP-B', name: 'P2 先计划', status: 'PENDING', priority: 'P2', plannedStartAt: at('2026-12-22T00:10:00.000Z') }),
      app({ id: 'c', code: 'EXP-C', name: 'P1 后计划', status: 'PENDING', priority: 'P1', plannedStartAt: at('2026-12-22T00:30:00.000Z') }),
      app({ id: 'a', code: 'EXP-A', name: 'P1 先计划', status: 'PENDING', priority: 'P1', plannedStartAt: at('2026-12-22T00:20:00.000Z'), waitReasonCode: 'RESOURCE_OCCUPIED', waitReasonDetail: '设备被占用' }),
      app({ id: 'd', code: 'EXP-D', name: 'P3', status: 'PENDING', priority: 'P3', plannedStartAt: at('2026-12-22T00:00:00.000Z') }),
    ]);
    const result = buildTwinSimulation(source, null, at('2026-12-22T12:00:00.000Z'));
    expect(result.queue.map((item) => item.code)).toEqual(['EXP-A', 'EXP-C', 'EXP-B', 'EXP-D']);
    expect(result.queue[0]).toMatchObject({ position: 1, waitReasonCode: 'RESOURCE_OCCUPIED', waitReasonDetail: '设备被占用' });
    expect(result.metrics.waiting).toBe(4);
    expect(result.metrics.running).toBe(0);
    expect(result.applications.find((row) => row.code === 'EXP-A')?.simulatedStatus).toBe('WAITING');
  });

  it('SCHEDULED 按计划推演：开始前 SCHEDULED、期间 RUNNING、计划结束 COMPLETED；设备/工位占用同步', () => {
    const source = baseSource(
      [
        app({
          id: 's1',
          code: 'EXP-S',
          name: '计划执行申请',
          status: 'SCHEDULED',
          priority: 'P1',
          plannedStartAt: at('2026-12-22T00:00:00.000Z'),
        }),
      ],
      [
        { id: 'r1', applicationId: 's1', resourceType: 'DEVICE', resourceId: 'dev-1', reservedFrom: at('2026-12-22T00:00:00.000Z'), reservedTo: at('2026-12-22T01:00:00.000Z'), status: 'RESERVED' },
        { id: 'r2', applicationId: 's1', resourceType: 'STATION', resourceId: 'st-1', reservedFrom: at('2026-12-22T00:00:00.000Z'), reservedTo: at('2026-12-22T01:00:00.000Z'), status: 'RESERVED' },
      ],
    );
    const before = buildTwinSimulation(source, at('2026-12-21T23:55:00.000Z'), at('2026-12-22T12:00:00.000Z'));
    expect(before.applications[0]?.simulatedStatus).toBe('SCHEDULED');
    expect(before.stations[0]?.status).toBe('FREE');

    const during = buildTwinSimulation(source, at('2026-12-22T00:30:00.000Z'), at('2026-12-22T12:00:00.000Z'));
    const row = during.applications[0]!;
    expect(row.simulatedStatus).toBe('RUNNING');
    expect(row.progress).toBe(50);
    expect(row.steps.map((step) => step.status)).toEqual(['DONE', 'RUNNING']);
    expect(row.currentStepCode).toBe('S2');
    expect(during.devices[0]).toMatchObject({ status: 'OCCUPIED', currentApplicationCode: 'EXP-S' });
    expect(during.stations[0]).toMatchObject({ status: 'OCCUPIED', currentApplicationCode: 'EXP-S' });
    expect(during.metrics).toMatchObject({ running: 1, occupiedDevices: 1, deviceUtilizationPct: 100 });
    expect(during.events.map((event) => event.kind)).toContain('START');
    // 运行中设备位置向目标资源移动（不是静态点位）
    expect(during.devices[0]!.x).toBeGreaterThan(100);

    const after = buildTwinSimulation(source, at('2026-12-22T01:01:00.000Z'), at('2026-12-22T12:00:00.000Z'));
    expect(after.applications[0]?.simulatedStatus).toBe('COMPLETED');
    expect(after.applications[0]?.progress).toBe(100);
    expect(after.stations[0]?.status).toBe('FREE');
    expect(after.devices[0]?.status).toBe('AVAILABLE');
    expect(after.events.map((event) => event.kind)).toContain('COMPLETE');
  });

  it('INTERRUPTED 在中断时刻后保持 HELD 且进度冻结，不自动释放资源', () => {
    const source = baseSource(
      [
        app({
          id: 'i1',
          code: 'EXP-I',
          name: '中断申请',
          status: 'INTERRUPTED',
          plannedStartAt: at('2026-12-22T00:00:00.000Z'),
          startedAt: at('2026-12-22T00:00:00.000Z'),
          interruptionStartedAt: at('2026-12-22T00:20:00.000Z'),
        }),
      ],
      [
        { id: 'r3', applicationId: 'i1', resourceType: 'DEVICE', resourceId: 'dev-1', reservedFrom: at('2026-12-22T00:00:00.000Z'), reservedTo: at('2026-12-22T01:00:00.000Z'), status: 'HELD' },
        { id: 'r4', applicationId: 'i1', resourceType: 'SHARED_REGION', resourceId: 'sr-1', reservedFrom: at('2026-12-22T00:00:00.000Z'), reservedTo: at('2026-12-22T01:00:00.000Z'), status: 'HELD' },
      ],
    );
    const running = buildTwinSimulation(source, at('2026-12-22T00:10:00.000Z'), at('2026-12-22T12:00:00.000Z'));
    expect(running.applications[0]?.simulatedStatus).toBe('RUNNING');
    const held = buildTwinSimulation(source, at('2026-12-22T00:30:00.000Z'), at('2026-12-22T12:00:00.000Z'));
    expect(held.applications[0]?.simulatedStatus).toBe('INTERRUPTED');
    expect(held.applications[0]?.progress).toBe(33.3);
    expect(held.sharedRegions[0]?.status).toBe('HELD');
    expect(held.events.map((event) => event.kind)).toContain('INTERRUPT');
    // 预约窗口结束之后仍 HELD，不会自动释放
    const later = buildTwinSimulation(source, at('2026-12-22T01:30:00.000Z'), at('2026-12-22T12:00:00.000Z'));
    expect(later.applications[0]?.simulatedStatus).toBe('INTERRUPTED');
    expect(later.applications[0]?.progress).toBe(33.3);
    expect(later.devices[0]?.status).toBe('OCCUPIED');
    expect(later.sharedRegions[0]?.status).toBe('HELD');
  });
});
