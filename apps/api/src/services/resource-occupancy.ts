/**
 * B-06 Phase 2：资源占用的权威读模型。
 * ResourceReservation（ACTIVE/HELD）是占用的单一事实来源；设备/工位/共享区的
 * status/currentApplicationId/currentRunId 仍为兼容投影；SharedRegion.occupantCount/currentRunIds
 * 自 B-06 Phase 3 起停止写入并已清理（待 Phase 4 删除）。
 * 读路径（twin map / 设备占用保护 / 失联 sweeper / 安全联锁影响面）统一从这里取占用。
 */
import type { Db } from '../db/prisma';

export const LIVE_RESERVATION_STATUSES = ['ACTIVE', 'HELD'] as const;

export interface ResourceOccupancyEntry {
  reservationId: string;
  reservationCode: string;
  resourceType: string;
  resourceId: string;
  reservationStatus: string;
  capacitySlot: number;
  reservedFrom: Date;
  reservedTo: Date;
  runId: string | null;
  applicationId: string | null;
  applicationCode: string | null;
  applicationName: string | null;
  applicationStatus: string | null;
}

type OccupancyReader = Pick<Db, 'resourceReservation' | 'experimentApplication'>;

export function resourceOccupancyKey(resourceType: string, resourceId: string): string {
  return `${resourceType}:${resourceId}`;
}

/**
 * 按资源 id 批量加载 ACTIVE/HELD 预约（附带申请当前状态），返回 `type:id -> entries`。
 * 排序：reservedFrom → reservationId，保证同一资源多预约时选择稳定。
 */
export async function loadResourceOccupancy(
  db: OccupancyReader,
  resourceIds: string[],
  options: { resourceTypes?: string[] } = {},
): Promise<Map<string, ResourceOccupancyEntry[]>> {
  const uniqueIds = [...new Set(resourceIds.filter(Boolean))];
  const map = new Map<string, ResourceOccupancyEntry[]>();
  if (uniqueIds.length === 0) return map;

  const reservations = await db.resourceReservation.findMany({
    where: {
      resourceId: { in: uniqueIds },
      status: { in: [...LIVE_RESERVATION_STATUSES] },
      ...(options.resourceTypes && options.resourceTypes.length > 0
        ? { resourceType: { in: options.resourceTypes } }
        : {}),
    },
    orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      code: true,
      resourceType: true,
      resourceId: true,
      status: true,
      capacitySlot: true,
      reservedFrom: true,
      reservedTo: true,
      runId: true,
      applicationId: true,
    },
  });
  const applicationIds = [...new Set(reservations.map((row) => row.applicationId).filter((id): id is string => Boolean(id)))];
  const applications = applicationIds.length
    ? await db.experimentApplication.findMany({
        where: { id: { in: applicationIds } },
        select: { id: true, code: true, name: true, status: true },
      })
    : [];
  const appById = new Map(applications.map((row) => [row.id, row]));

  for (const row of reservations) {
    const app = row.applicationId ? appById.get(row.applicationId) : undefined;
    const key = resourceOccupancyKey(row.resourceType, row.resourceId);
    const list = map.get(key) ?? [];
    list.push({
      reservationId: row.id,
      reservationCode: row.code,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      reservationStatus: row.status,
      capacitySlot: row.capacitySlot,
      reservedFrom: row.reservedFrom,
      reservedTo: row.reservedTo,
      runId: row.runId,
      applicationId: row.applicationId,
      applicationCode: app?.code ?? null,
      applicationName: app?.name ?? null,
      applicationStatus: app?.status ?? null,
    });
    map.set(key, list);
  }
  return map;
}

/** 当前展示/占用指针：取排序后的首条活动预约；无则 null。 */
export function primaryOccupancy(entries: ResourceOccupancyEntry[] | undefined): ResourceOccupancyEntry | null {
  return entries && entries.length > 0 ? entries[0]! : null;
}

export interface ApplicationLiveResourceIds {
  deviceIds: string[];
  stationIds: string[];
  regionIds: string[];
}

/** 某个申请当前仍由 ACTIVE/HELD 预约持有的资源 id（占用/保留阶段）。 */
export async function loadApplicationLiveResourceIds(
  db: Pick<Db, 'resourceReservation'>,
  applicationId: string,
): Promise<ApplicationLiveResourceIds> {
  const rows = await db.resourceReservation.findMany({
    where: { applicationId, status: { in: [...LIVE_RESERVATION_STATUSES] } },
    select: { resourceType: true, resourceId: true },
  });
  const deviceIds = new Set<string>();
  const stationIds = new Set<string>();
  const regionIds = new Set<string>();
  for (const row of rows) {
    if (row.resourceType === 'DEVICE') deviceIds.add(row.resourceId);
    else if (row.resourceType === 'STATION') stationIds.add(row.resourceId);
    else if (row.resourceType === 'SHARED_REGION') regionIds.add(row.resourceId);
  }
  return {
    deviceIds: [...deviceIds],
    stationIds: [...stationIds],
    regionIds: [...regionIds],
  };
}

/** 设备/工位/共享区的展示状态：占用态由预约派生；非占用态保留维护/停用等原状态。 */
export function deriveOccupancyStatus(
  rawStatus: string,
  entries: ResourceOccupancyEntry[] | undefined,
  resourceType: 'DEVICE' | 'STATION' | 'SHARED_REGION',
): string {
  const live = entries ?? [];
  if (live.length > 0) {
    if (resourceType === 'DEVICE') return 'OCCUPIED';
    return live.some((entry) => entry.reservationStatus === 'HELD') ? 'HELD' : 'OCCUPIED';
  }
  if (resourceType === 'DEVICE') return rawStatus === 'OCCUPIED' ? 'AVAILABLE' : rawStatus;
  return rawStatus === 'OCCUPIED' || rawStatus === 'HELD' ? 'FREE' : rawStatus;
}
