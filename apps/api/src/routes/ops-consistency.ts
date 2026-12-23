/**
 * B-06 单一事实来源对账（只读）。
 * 不自动修复数据；以权威来源为基线列出漂移项，作为后续清理/迁移的前置巡检。
 * 权威矩阵见 docs/10-单一事实来源与数据一致性.md。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  type ConsistencyRuleStatus,
  type ConsistencySeverity,
  type DataConsistencyDTO,
  type DataConsistencyFindingDTO,
  type DataConsistencyRuleDTO,
} from '@lab/shared';
import { requireActor } from '../lib/auth';
import { AUTH_SECURITY } from '../lib/openapi';

type RuleKey =
  | 'APPLICATION_QUEUE'
  | 'WAIT_REASON'
  | 'RESOURCE_POINTER'
  | 'SHARED_REGION_DERIVED'
  | 'RUN_RESERVATION_LIFECYCLE';

type RawFinding = Omit<DataConsistencyFindingDTO, 'id'>;

const RULE_META: Array<{
  key: RuleKey;
  title: string;
  description: string;
  authority: string;
}> = [
  {
    key: 'APPLICATION_QUEUE',
    title: '申请状态 ↔ 队列状态',
    description: 'PENDING 应有 WAITING 队列项，SCHEDULED 应有 SCHEDULED 队列项；运行/终态不应残留活动队列项。',
    authority: 'ExperimentApplication.status 是生命周期权威；QueueEntry 仅为待排期/排期阶段读模型',
  },
  {
    key: 'WAIT_REASON',
    title: '等待原因镜像一致',
    description: '活动队列项的 waitReasonCode/waitReasonDetail 应与申请上的等待原因镜像一致（供工作台直接读取）。',
    authority: 'QueueEntry.waitReason* 为调度评估写入源；ExperimentApplication.waitReason* 为当前状态读缓存，二者同事务写入',
  },
  {
    key: 'RESOURCE_POINTER',
    title: '资源占用指针 ↔ 活动预约',
    description: '设备/工位/共享区的 currentApplicationId（及工位 currentRunId）应等于 ACTIVE/HELD 预约的申请（run）；状态应为占用/保留。',
    authority: 'ResourceReservation（ACTIVE/HELD）为占用权威；资源上的 current* 字段是兼容投影',
  },
  {
    key: 'SHARED_REGION_DERIVED',
    title: '共享区派生字段 ↔ 活动预约',
    description: '共享区 occupantCount、currentRunIds 应与活动预约数量/runId 一致，且不超过 capacity。',
    authority: 'ResourceReservation 为占用权威；capacity 为配置容量，occupantCount/currentRunIds 为派生缓存',
  },
  {
    key: 'RUN_RESERVATION_LIFECYCLE',
    title: '申请/运行/预约生命周期',
    description: 'RUNNING/INTERRUPTED/CANCELLING 应有活动预约；活动预约必须关联占用阶段申请；Run 状态与申请一致；预约 runId 与申请 Run 一致。',
    authority: 'ExperimentApplication.status + ExperimentRun 为生命周期权威；活动预约必须落在占用阶段',
  },
];

function liveStatus(status: string): boolean {
  return status === 'ACTIVE' || status === 'HELD';
}

export const opsConsistencyRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.opsDataConsistency,
    {
      preHandler: [app.authenticate, app.requirePermission('ops:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '单一事实来源只读对账（B-06）',
        description:
          '只读巡检，不修改数据：对比申请状态/队列/等待原因、资源占用指针/活动预约、共享区 occupantCount/currentRunIds/capacity、申请/运行/预约生命周期。返回规则汇总与漂移明细（ERROR/WARN/INFO）。权限 ops:read。权威矩阵见 docs/10。',
      },
    },
    async (request) => {
      requireActor(request);
      // 单事务批量读取，避免 6 组查询之间出现写入导致“假漂移”。
      const [apps, queues, liveReservations, devices, stations, regions] = await app.prisma.$transaction([
        app.prisma.experimentApplication.findMany({
          select: {
            id: true,
            code: true,
            name: true,
            status: true,
            waitReasonCode: true,
            waitReasonDetail: true,
            run: { select: { id: true, status: true } },
          },
        }),
        app.prisma.queueEntry.findMany({
          select: { id: true, applicationId: true, status: true, waitReasonCode: true, waitReasonDetail: true },
        }),
        app.prisma.resourceReservation.findMany({
          where: { status: { in: ['ACTIVE', 'HELD'] } },
          select: {
            id: true,
            code: true,
            applicationId: true,
            runId: true,
            resourceType: true,
            resourceId: true,
            status: true,
          },
        }),
        app.prisma.device.findMany({
          where: { deletedAt: null },
          select: { id: true, code: true, name: true, status: true, currentApplicationId: true },
        }),
        app.prisma.station.findMany({
          where: { deletedAt: null },
          select: { id: true, code: true, name: true, status: true, currentApplicationId: true, currentRunId: true },
        }),
        app.prisma.sharedRegion.findMany({
          where: { deletedAt: null },
          select: {
            id: true,
            code: true,
            name: true,
            status: true,
            capacity: true,
            occupantCount: true,
            currentApplicationId: true,
            currentRunIds: true,
          },
        }),
      ]);

      const findings: RawFinding[] = [];
      const add = (finding: RawFinding) => findings.push(finding);
      const checkedByRule: Record<RuleKey, number> = {
        APPLICATION_QUEUE: apps.length,
        WAIT_REASON: 0,
        RESOURCE_POINTER: devices.length + stations.length + regions.length,
        SHARED_REGION_DERIVED: regions.length,
        RUN_RESERVATION_LIFECYCLE: apps.length + liveReservations.length,
      };
      const appById = new Map(apps.map((row) => [row.id, row]));
      const queueByApp = new Map<string, typeof queues>();
      for (const queue of queues) {
        const list = queueByApp.get(queue.applicationId) ?? [];
        list.push(queue);
        queueByApp.set(queue.applicationId, list);
      }
      const activeQueues = queues.filter((queue) => queue.status === 'WAITING' || queue.status === 'SCHEDULED');
      checkedByRule.WAIT_REASON = activeQueues.length;

      /* 1) 申请状态 ↔ 队列状态 */
      for (const application of apps) {
        const activeForApp = (queueByApp.get(application.id) ?? []).filter(
          (queue) => queue.status === 'WAITING' || queue.status === 'SCHEDULED',
        );
        if (application.status === 'PENDING') {
          if (!activeForApp.some((queue) => queue.status === 'WAITING')) {
            add({
              rule: 'APPLICATION_QUEUE',
              severity: 'ERROR',
              title: '待排期申请缺少 WAITING 队列项',
              detail: `申请 ${application.code} 为 PENDING（待排期），但未找到 WAITING 队列项；/scheduling/queue 将无法展示该申请。`,
              entityType: 'ExperimentApplication',
              entityId: application.id,
              entityCode: application.code,
              recommendation: '检查创建/改期事务是否写入队列项；必要时由 B-06 迁移脚本补齐。',
            });
          }
          if (activeForApp.some((queue) => queue.status === 'SCHEDULED')) {
            add({
              rule: 'APPLICATION_QUEUE',
              severity: 'ERROR',
              title: '待排期申请残留 SCHEDULED 队列项',
              detail: `申请 ${application.code} 为 PENDING（待排期），却存在 SCHEDULED 队列项。`,
              entityType: 'ExperimentApplication',
              entityId: application.id,
              entityCode: application.code,
              recommendation: '检查改期/重排路径是否将旧队列项关闭；以申请状态为准修复队列项。',
            });
          }
        } else if (application.status === 'SCHEDULED') {
          if (!activeForApp.some((queue) => queue.status === 'SCHEDULED')) {
            add({
              rule: 'APPLICATION_QUEUE',
              severity: 'ERROR',
              title: '已排期申请缺少 SCHEDULED 队列项',
              detail: `申请 ${application.code} 为 SCHEDULED（已排期待开工），但未找到 SCHEDULED 队列项。`,
              entityType: 'ExperimentApplication',
              entityId: application.id,
              entityCode: application.code,
              recommendation: '检查调度 tick 的申请/队列同步；必要时按申请状态回补队列读模型。',
            });
          }
          if (activeForApp.some((queue) => queue.status === 'WAITING')) {
            add({
              rule: 'APPLICATION_QUEUE',
              severity: 'ERROR',
              title: '已排期申请残留 WAITING 队列项',
              detail: `申请 ${application.code} 为 SCHEDULED（已排期待开工），却存在 WAITING 队列项。`,
              entityType: 'ExperimentApplication',
              entityId: application.id,
              entityCode: application.code,
              recommendation: '关闭多余 WAITING 队列项；以申请状态为准。',
            });
          }
        } else if (activeForApp.length > 0) {
          add({
            rule: 'APPLICATION_QUEUE',
            severity: 'INFO',
            title: '申请已离开排队阶段，但队列项仍为活动态',
            detail: `申请 ${application.code} 状态为 ${application.status}，仍存在 ${activeForApp.map((queue) => queue.status).join('/')} 队列项；/scheduling/queue 已按申请状态过滤，不影响当前读模型。`,
            entityType: 'ExperimentApplication',
            entityId: application.id,
            entityCode: application.code,
            recommendation: 'B-06 清理项：START/终态时把队列项收敛为 CANCELLED/EXPIRED；迁移前仅作为提示。',
          });
        }
        const waitingCount = activeForApp.filter((queue) => queue.status === 'WAITING').length;
        if (waitingCount > 1) {
          add({
            rule: 'APPLICATION_QUEUE',
            severity: 'ERROR',
            title: '同一申请存在多个 WAITING 队列项',
            detail: `申请 ${application.code} 存在 ${waitingCount} 个 WAITING 队列项，会破坏队列位置与调度幂等判断。`,
            entityType: 'ExperimentApplication',
            entityId: application.id,
            entityCode: application.code,
            recommendation: '保留最早/有效的队列项并关闭其余；检查队列唯一约束与重排路径。',
          });
        }
      }

      /* 2) 等待原因镜像 */
      for (const queue of activeQueues) {
        const application = appById.get(queue.applicationId);
        if (!application) continue;
        if (
          (application.waitReasonCode ?? null) !== (queue.waitReasonCode ?? null) ||
          (application.waitReasonDetail ?? null) !== (queue.waitReasonDetail ?? null)
        ) {
          add({
            rule: 'WAIT_REASON',
            severity: 'WARN',
            title: '申请等待原因镜像与队列项不一致',
            detail: `申请 ${application.code} 的 waitReasonCode/Detail 与队列项不一致。`,
            entityType: 'ExperimentApplication',
            entityId: application.id,
            entityCode: application.code,
            recommendation: '以 QueueEntry.waitReason* 为准同步申请镜像（同一事务写入）；工作台/详情读取申请镜像。',
          });
        }
      }

      /* 3) 资源占用指针 */
      const liveByResource = new Map<string, typeof liveReservations>();
      for (const reservation of liveReservations) {
        const key = `${reservation.resourceType}:${reservation.resourceId}`;
        const list = liveByResource.get(key) ?? [];
        list.push(reservation);
        liveByResource.set(key, list);
      }
      const resources = [
        ...devices.map((row) => ({
          type: 'DEVICE' as const,
          id: row.id,
          code: row.code,
          name: row.name,
          status: row.status,
          currentApplicationId: row.currentApplicationId,
          currentRunId: null as string | null,
        })),
        ...stations.map((row) => ({
          type: 'STATION' as const,
          id: row.id,
          code: row.code,
          name: row.name,
          status: row.status,
          currentApplicationId: row.currentApplicationId,
          currentRunId: row.currentRunId,
        })),
        ...regions.map((row) => ({
          type: 'SHARED_REGION' as const,
          id: row.id,
          code: row.code,
          name: row.name,
          status: row.status,
          currentApplicationId: row.currentApplicationId,
          currentRunId: null as string | null,
        })),
      ];
      for (const resource of resources) {
        const live = liveByResource.get(`${resource.type}:${resource.id}`) ?? [];
        const appIds = new Set(live.map((reservation) => reservation.applicationId).filter((id): id is string => Boolean(id)));
        const pointer = resource.currentApplicationId;
        if (live.length === 0) {
          if (pointer) {
            add({
              rule: 'RESOURCE_POINTER',
              severity: 'ERROR',
              title: '资源仍指向申请但无活动预约',
              detail: `${resource.name}（${resource.code}）currentApplicationId=${pointer}，但不存在 ACTIVE/HELD 预约。`,
              entityType: 'Resource',
              entityId: resource.id,
              entityCode: resource.code,
              recommendation: '以活动预约为准，清理资源 currentApplicationId/currentRunId；检查释放路径。',
            });
          }
          continue;
        }
        if (!pointer || !appIds.has(pointer)) {
          add({
            rule: 'RESOURCE_POINTER',
            severity: 'ERROR',
            title: '资源占用指针与活动预约不一致',
            detail: `${resource.name}（${resource.code}）currentApplicationId=${pointer ?? 'null'}，活动预约为 ${[...appIds].join(', ') || 'null'}。`,
            entityType: 'Resource',
            entityId: resource.id,
            entityCode: resource.code,
            recommendation: '以 ResourceReservation 为准修复资源投影；检查 START/INTERRUPT/RELEASE 的指针更新。',
          });
        }
        if (appIds.size > 1) {
          add({
            rule: 'RESOURCE_POINTER',
            severity: 'ERROR',
            title: '同一资源存在多个活动申请的预约',
            detail: `${resource.name}（${resource.code}）同时被 ${[...appIds].join(', ')} 的活动预约占用。`,
            entityType: 'Resource',
            entityId: resource.id,
            entityCode: resource.code,
            recommendation: '检查预约排他约束与 capacitySlot 分配；必须人工核对现场占用。',
          });
        }
        if (live.length > 0) {
          const allowed = resource.type === 'DEVICE' ? ['OCCUPIED'] : ['OCCUPIED', 'HELD'];
          if (!allowed.includes(resource.status)) {
            add({
              rule: 'RESOURCE_POINTER',
              severity: 'ERROR',
              title: '资源状态与活动预约不一致',
              detail: `${resource.name}（${resource.code}）状态为 ${resource.status}，但存在 ${live.length} 个 ACTIVE/HELD 预约。`,
              entityType: 'Resource',
              entityId: resource.id,
              entityCode: resource.code,
              recommendation: '以活动预约为准同步资源状态（设备 OCCUPIED；工位/共享区 OCCUPIED 或 HELD）。',
            });
          }
        }
        if (resource.type === 'STATION') {
          const runIds = new Set(live.map((reservation) => reservation.runId).filter((id): id is string => Boolean(id)));
          if (runIds.size === 0) {
            if (resource.currentRunId) {
              add({
                rule: 'RESOURCE_POINTER',
                severity: 'ERROR',
                title: '工位 currentRunId 无活动预约支撑',
                detail: `${resource.name}（${resource.code}）currentRunId=${resource.currentRunId}，但活动预约未关联 runId。`,
                entityType: 'Resource',
                entityId: resource.id,
                entityCode: resource.code,
                recommendation: '以活动预约 runId 为准清理 currentRunId。',
              });
            }
          } else if (!resource.currentRunId || !runIds.has(resource.currentRunId)) {
            add({
              rule: 'RESOURCE_POINTER',
              severity: 'ERROR',
              title: '工位 currentRunId 与活动预约不一致',
              detail: `${resource.name}（${resource.code}）currentRunId=${resource.currentRunId ?? 'null'}，活动预约 runId 为 ${[...runIds].join(', ')}。`,
              entityType: 'Resource',
              entityId: resource.id,
              entityCode: resource.code,
              recommendation: '以活动预约 runId 为准修复工位投影。',
            });
          }
        }
      }

      /* 4) 共享区派生字段 */
      for (const region of regions) {
        const live = liveByResource.get(`SHARED_REGION:${region.id}`) ?? [];
        if (region.occupantCount !== live.length) {
          add({
            rule: 'SHARED_REGION_DERIVED',
            severity: 'ERROR',
            title: '共享区 occupantCount 与活动预约数量不一致',
            detail: `${region.name}（${region.code}）occupantCount=${region.occupantCount}，活动预约数量=${live.length}。`,
            entityType: 'SharedRegion',
            entityId: region.id,
            entityCode: region.code,
            recommendation: '以 ResourceReservation 为准重算 occupantCount；长期方案删除该冗余字段。',
          });
        }
        const storedRunIds = Array.isArray(region.currentRunIds)
          ? region.currentRunIds.filter((id): id is string => typeof id === 'string')
          : [];
        const expectedRunIds = [...new Set(live.map((reservation) => reservation.runId).filter((id): id is string => Boolean(id)))].sort();
        const uniqueStored = [...new Set(storedRunIds)].sort();
        if (JSON.stringify(uniqueStored) !== JSON.stringify(expectedRunIds)) {
          add({
            rule: 'SHARED_REGION_DERIVED',
            severity: 'ERROR',
            title: '共享区 currentRunIds 与活动预约 runId 不一致',
            detail: `${region.name}（${region.code}）currentRunIds=${JSON.stringify(storedRunIds)}，活动预约 runId=${JSON.stringify(expectedRunIds)}。`,
            entityType: 'SharedRegion',
            entityId: region.id,
            entityCode: region.code,
            recommendation: '以活动预约 runId 重算 currentRunIds；长期方案从预约派生、停止双写。',
          });
        }
        if (region.occupantCount > region.capacity || live.length > region.capacity) {
          add({
            rule: 'SHARED_REGION_DERIVED',
            severity: 'ERROR',
            title: '共享区占用超过 capacity',
            detail: `${region.name}（${region.code}）occupantCount=${region.occupantCount}，活动预约=${live.length}，capacity=${region.capacity}。`,
            entityType: 'SharedRegion',
            entityId: region.id,
            entityCode: region.code,
            recommendation: '人工核对现场容量；检查 capacitySlot 分配与预约排他规则。',
          });
        }
      }

      /* 5) 申请/运行/预约生命周期 */
      const liveByApp = new Map<string, typeof liveReservations>();
      for (const reservation of liveReservations) {
        if (!reservation.applicationId) continue;
        const list = liveByApp.get(reservation.applicationId) ?? [];
        list.push(reservation);
        liveByApp.set(reservation.applicationId, list);
      }
      const occupiedStatuses = new Set(['RUNNING', 'INTERRUPTED', 'CANCELLING']);
      for (const application of apps) {
        const live = liveByApp.get(application.id) ?? [];
        if (occupiedStatuses.has(application.status)) {
          if (live.length === 0) {
            add({
              rule: 'RUN_RESERVATION_LIFECYCLE',
              severity: 'WARN',
              title: '占用阶段申请缺少活动预约',
              detail: `申请 ${application.code} 状态为 ${application.status}，但没有 ACTIVE/HELD 预约。`,
              entityType: 'ExperimentApplication',
              entityId: application.id,
              entityCode: application.code,
              recommendation: '核对 START/INTERRUPT/REQUEST_CANCEL 是否保留资源 HELD/ACTIVE；无资源实验可忽略。',
            });
          }
          if (application.run && application.run.status !== application.status) {
            add({
              rule: 'RUN_RESERVATION_LIFECYCLE',
              severity: 'WARN',
              title: '运行记录状态与申请状态不一致',
              detail: `申请 ${application.code} 状态为 ${application.status}，run 状态为 ${application.run.status}。`,
              entityType: 'ExperimentApplication',
              entityId: application.id,
              entityCode: application.code,
              recommendation: '以 ExperimentApplication.status 为生命周期权威核对 run 同步；检查中断/取消路径。',
            });
          }
        }
      }
      for (const reservation of liveReservations) {
        if (!reservation.applicationId) {
          add({
            rule: 'RUN_RESERVATION_LIFECYCLE',
            severity: 'ERROR',
            title: '活动预约缺少申请关联',
            detail: `预约 ${reservation.code}（${reservation.resourceType}）为 ${reservation.status}，但 applicationId 为空。`,
            entityType: 'ResourceReservation',
            entityId: reservation.id,
            entityCode: reservation.code,
            recommendation: '活动预约必须关联占用阶段申请；无主预约需人工核对并释放/补关联。',
          });
          continue;
        }
        const application = appById.get(reservation.applicationId);
        if (!application) {
          add({
            rule: 'RUN_RESERVATION_LIFECYCLE',
            severity: 'ERROR',
            title: '活动预约关联的申请不存在',
            detail: `预约 ${reservation.code} 指向不存在的申请 ${reservation.applicationId}。`,
            entityType: 'ResourceReservation',
            entityId: reservation.id,
            entityCode: reservation.code,
            recommendation: '核对预约数据完整性；不得删除业务记录，需按迁移/审计流程修复。',
          });
          continue;
        }
        if (!occupiedStatuses.has(application.status)) {
          add({
            rule: 'RUN_RESERVATION_LIFECYCLE',
            severity: 'ERROR',
            title: '非占用阶段申请仍持有活动预约',
            detail: `预约 ${reservation.code} 为 ${reservation.status}，关联申请 ${application.code} 状态为 ${application.status}。`,
            entityType: 'ResourceReservation',
            entityId: reservation.id,
            entityCode: reservation.code,
            recommendation: '以申请状态为准释放/核对预约；检查 COMPLETE/CANCEL/FAIL 释放路径。',
          });
        }
        if (reservation.runId && application.run && reservation.runId !== application.run.id) {
          add({
            rule: 'RUN_RESERVATION_LIFECYCLE',
            severity: 'ERROR',
            title: '活动预约 runId 与申请当前 Run 不一致',
            detail: `预约 ${reservation.code} runId=${reservation.runId}，申请 ${application.code} 当前 runId=${application.run.id}。`,
            entityType: 'ResourceReservation',
            entityId: reservation.id,
            entityCode: reservation.code,
            recommendation: '核对是否跨 run 的过期预约；释放旧预约或重新绑定当前 run。',
          });
        }
      }

      const severityOrder: Record<ConsistencySeverity, number> = { ERROR: 0, WARN: 1, INFO: 2 };
      const ruleOrder = new Map(RULE_META.map((meta, index) => [meta.key, index]));
      findings.sort(
        (a, b) =>
          severityOrder[a.severity] - severityOrder[b.severity] ||
          (ruleOrder.get(a.rule as RuleKey) ?? 99) - (ruleOrder.get(b.rule as RuleKey) ?? 99) ||
          a.title.localeCompare(b.title),
      );

      const rules: DataConsistencyRuleDTO[] = RULE_META.map((meta) => {
        const own = findings.filter((finding) => finding.rule === meta.key);
        let severity: ConsistencySeverity | null = null;
        if (own.some((finding) => finding.severity === 'ERROR')) severity = 'ERROR';
        else if (own.some((finding) => finding.severity === 'WARN')) severity = 'WARN';
        else if (own.length > 0) severity = 'INFO';
        const status: ConsistencyRuleStatus = !severity ? 'OK' : severity === 'INFO' ? 'ADVISORY' : 'DRIFT';
        return {
          key: meta.key,
          title: meta.title,
          description: meta.description,
          authority: meta.authority,
          checked: checkedByRule[meta.key],
          findings: own.length,
          status,
        };
      });

      const data: DataConsistencyDTO = {
        generatedAt: new Date().toISOString(),
        summary: {
          rules: rules.length,
          checked: Object.values(checkedByRule).reduce((sum, value) => sum + value, 0),
          errors: findings.filter((finding) => finding.severity === 'ERROR').length,
          warnings: findings.filter((finding) => finding.severity === 'WARN').length,
          infos: findings.filter((finding) => finding.severity === 'INFO').length,
          cleanRules: rules.filter((rule) => rule.status === 'OK').length,
        },
        rules,
        findings: findings.slice(0, 200).map((finding, index) => ({ ...finding, id: `${finding.rule}:${index + 1}` })),
      };
      return { data };
    },
  );
};
