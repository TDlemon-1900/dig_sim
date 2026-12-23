/**
 * T2-15 单元：Scheduler 候选排序口径（优先级 → 计划开始[空=最早] → 入队时间 → id）。
 */
import { describe, expect, it } from 'vitest';
import { compareSchedulerCandidates, type SchedulerSortKey } from '../../src/services/scheduler';

const at = (iso: string): Date => new Date(iso);

describe('T2-15 Scheduler 排序口径', () => {
  it('优先级 P1 > P2 > P3（优先级优先于计划时间）', () => {
    const rows: SchedulerSortKey[] = [
      { priority: 'P3', plannedStartAt: at('2026-12-22T08:00:00Z'), enqueuedAt: at('2026-12-22T07:00:00Z'), id: 'a' },
      { priority: 'P1', plannedStartAt: at('2026-12-23T08:00:00Z'), enqueuedAt: at('2026-12-22T09:00:00Z'), id: 'b' },
      { priority: 'P2', plannedStartAt: at('2026-12-22T10:00:00Z'), enqueuedAt: at('2026-12-22T06:00:00Z'), id: 'c' },
    ];
    expect([...rows].sort(compareSchedulerCandidates).map((row) => row.id)).toEqual(['b', 'c', 'a']);
  });

  it('同优先级：plannedStartAt 升序；空(null) 视为最早', () => {
    const rows: SchedulerSortKey[] = [
      { priority: 'P2', plannedStartAt: at('2026-12-22T10:00:00Z'), enqueuedAt: at('2026-12-22T06:00:00Z'), id: 'later' },
      { priority: 'P2', plannedStartAt: null, enqueuedAt: at('2026-12-22T09:00:00Z'), id: 'none' },
      { priority: 'P2', plannedStartAt: at('2026-12-22T08:00:00Z'), enqueuedAt: at('2026-12-22T08:00:00Z'), id: 'early' },
    ];
    expect([...rows].sort(compareSchedulerCandidates).map((row) => row.id)).toEqual(['none', 'early', 'later']);
  });

  it('同优先级同计划时间：入队早者先；仍相同按 id 稳定', () => {
    const t = at('2026-12-22T10:00:00Z');
    const rows: SchedulerSortKey[] = [
      { priority: 'P2', plannedStartAt: t, enqueuedAt: at('2026-12-22T09:00:00Z'), id: 'z' },
      { priority: 'P2', plannedStartAt: t, enqueuedAt: at('2026-12-22T07:30:00Z'), id: 'b' },
      { priority: 'P2', plannedStartAt: t, enqueuedAt: at('2026-12-22T07:30:00Z'), id: 'a' },
    ];
    expect([...rows].sort(compareSchedulerCandidates).map((row) => row.id)).toEqual(['a', 'b', 'z']);
  });

  it('未知优先级排最后，不抛错', () => {
    const rows: SchedulerSortKey[] = [
      { priority: 'P9', plannedStartAt: null, enqueuedAt: null, id: 'x' },
      { priority: 'P3', plannedStartAt: null, enqueuedAt: null, id: 'y' },
    ];
    expect([...rows].sort(compareSchedulerCandidates).map((row) => row.id)).toEqual(['y', 'x']);
  });
});
