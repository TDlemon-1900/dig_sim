/**
 * 浏览器端 REST 客户端。
 * - base 默认 `/api/v1`（同源，经 Next.js rewrites 代理到后端）
 * - 携带 httpOnly Cookie（credentials: include）
 * - 统一解析 `{data}` / `{data, meta}` / `{error:{code,message,details}}`
 * - 401 时触发跳转登录（登录接口本身除外）
 */
import {
  API_ROUTES,
  alertPath,
  algorithmReviewPath,
  buildQuery,
  exportDownloadPath,
  experimentAssetDownloadPath,
  devicePath,
  experimentActionPath,
  experimentApplicationPath,
  virtualBatchPath,
  type AlertDTO,
  type AlertStatus,
  type AlgorithmStatus,
  type AlgorithmVersionDTO,
  type AuditLogDTO,
  type CreateAlgorithmVersionInput,
  type CreateDeviceInput,
  type CreateExperimentApplicationInput,
  type CurrentUserResponse,
  type DataConsistencyDTO,
  type DataExportDTO,
  type DashboardSummaryDTO,
  type DeviceAvailability,
  type DeviceConnectivity,
  type DeviceDTO,
  type ExperimentActionCode,
  type ExperimentActionInput,
  type ExperimentApplicationDTO,
  type ExperimentApplicationDetailDTO,
  type ExperimentPriority,
  type ExperimentStatus,
  type ExperimentTemplateDTO,
  type LoginInput,
  type LoginResponse,
  type LookupsDTO,
  type MessageResponse,
  type Paginated,
  type PaginationMeta,
  type ReviewAlgorithmVersionInput,
  type SchedulingBoardDTO,
  type TwinMapDTO,
  type TwinSimulationDTO,
  type UpdateAlertInput,
  type UpdateDeviceInput,
  type UserDTO,
  type UserListItemDTO,
  type VirtualBatchDetailDTO,
  type VirtualBatchDTO,
  type VirtualBatchStatus,
  type WorkbenchDTO,
} from "@lab/shared";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? "/api/v1").replace(/\/$/, "");

/* -------------------------------------------------------------------------- */
/* 错误类型与解析                                                              */
/* -------------------------------------------------------------------------- */

export class ApiError extends Error {
  readonly code: string;
  readonly details: unknown;
  readonly status: number;

  constructor(code: string, message: string, details?: unknown, status = 0) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
    this.status = status;
  }

  get isUnauthorized(): boolean {
    return this.status === 401 || this.code === "UNAUTHORIZED";
  }

  get isForbidden(): boolean {
    return this.status === 403 || this.code === "FORBIDDEN";
  }

  get isNotFound(): boolean {
    return this.status === 404 || this.code === "NOT_FOUND";
  }

  get isConflict(): boolean {
    return this.status === 409 || this.code === "CONFLICT";
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function getErrorMessage(error: unknown, fallback = "操作失败，请稍后重试"): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从后端 VALIDATION_ERROR.details 中尽量提取 字段 → 错误信息 映射（兼容数组/map/Flatten 结构）。 */
export function extractFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const details = error.details;
  const result: Record<string, string> = {};

  const assign = (path: unknown, message: unknown) => {
    if (typeof message !== "string" || !message) return;
    let key: string | null = null;
    if (typeof path === "string") key = path;
    else if (Array.isArray(path) && path.length > 0) {
      key = path
        .filter((part): part is string | number => typeof part === "string" || typeof part === "number")
        .map(String)
        .join(".");
    }
    if (key) result[key] = message;
  };

  const visitList = (list: unknown[]) => {
    for (const item of list) {
      if (!isRecord(item)) continue;
      assign(item.path ?? item.field ?? item.name, item.message ?? item.error);
    }
  };

  if (Array.isArray(details)) {
    visitList(details);
  } else if (isRecord(details)) {
    if (Array.isArray(details.issues)) visitList(details.issues);
    if (Array.isArray(details.errors)) visitList(details.errors);

    const nested = details.fieldErrors;
    if (isRecord(nested)) {
      for (const [key, value] of Object.entries(nested)) {
        if (typeof value === "string") result[key] = value;
        else if (Array.isArray(value) && typeof value[0] === "string") result[key] = value[0];
      }
    }

    for (const [key, value] of Object.entries(details)) {
      if (["issues", "errors", "fieldErrors", "formErrors"].includes(key)) continue;
      if (typeof value === "string") result[key] = value;
      else if (Array.isArray(value) && typeof value[0] === "string") result[key] = value[0];
    }
  }

  return result;
}

/* -------------------------------------------------------------------------- */
/* 请求核心                                                                    */
/* -------------------------------------------------------------------------- */

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface RequestOptions {
  method?: Method;
  body?: unknown;
  /** 为 true 时 401 不自动跳转登录（登录/登出/me 等场景） */
  skipAuthRedirect?: boolean;
}

/** 401 时派发的事件；由 AppShell 监听并用 router 跳转登录页。 */
export const UNAUTHORIZED_EVENT = "lab:unauthorized";

let redirectingToLogin = false;

/** AppShell 接管跳转后调用，取消整页兜底跳转。 */
export function acknowledgeUnauthorized(): void {
  redirectingToLogin = false;
}

function redirectToLogin(): void {
  if (typeof window === "undefined" || redirectingToLogin) return;
  if (window.location.pathname.startsWith("/login")) return;
  redirectingToLogin = true;
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  // 兜底：若当前页面未挂载 AppShell（极端异常场景），整页跳转到登录页
  window.setTimeout(() => {
    if (redirectingToLogin && !window.location.pathname.startsWith("/login")) {
      window.location.replace("/login?expired=1");
    }
  }, 400);
}

function defaultHttpMessage(status: number): string {
  switch (status) {
    case 400:
      return "请求参数有误，请检查后重试";
    case 401:
      return "登录已失效，请重新登录";
    case 403:
      return "当前账号无权执行该操作";
    case 404:
      return "请求的资源不存在或已被移除";
    case 409:
      return "操作与当前状态冲突，请刷新后重试";
    case 429:
      return "操作过于频繁，请稍后重试";
    case 500:
      return "服务暂时不可用，请稍后重试";
    case 503:
      return "服务暂时不可用，请稍后重试";
    default:
      return `请求失败（HTTP ${status}）`;
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function readCookie(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const prefix = `${name}=`;
  const item = document.cookie.split("; ").find((part) => part.startsWith(prefix));
  return item ? decodeURIComponent(item.slice(prefix.length)) : undefined;
}

async function requestRaw(path: string, options: RequestOptions = {}): Promise<unknown> {
  const { method = "GET", body, skipAuthRedirect = false } = options;

  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // T2-33：Cookie 会话的写请求须携带 CSRF 双提交头（服务端比对 lab_csrf Cookie）
  if (method !== "GET") {
    const csrf = readCookie("lab_csrf");
    if (csrf) headers["X-CSRF-Token"] = csrf;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      credentials: "include",
      cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("NETWORK_ERROR", "无法连接服务，请检查网络或稍后重试", undefined, 0);
  }

  const json = await readJson(response);

  if (!response.ok) {
    const errorBody = isRecord(json) && isRecord(json.error) ? json.error : null;
    const code = typeof errorBody?.code === "string" ? errorBody.code : `HTTP_${response.status}`;
    const message =
      typeof errorBody?.message === "string" && errorBody.message
        ? errorBody.message
        : defaultHttpMessage(response.status);
    const details = errorBody?.details;

    if (response.status === 401 && !skipAuthRedirect) redirectToLogin();

    throw new ApiError(code, message, details, response.status);
  }

  return json;
}

function unwrapData<T>(raw: unknown): T {
  if (isRecord(raw) && "data" in raw) return raw.data as T;
  return raw as T;
}

function normalizePaginated<T>(
  raw: unknown,
  fallback: { page: number; pageSize: number },
): Paginated<T> {
  const record = isRecord(raw) ? raw : {};
  const data = Array.isArray(record.data) ? (record.data as T[]) : [];
  const rawMeta = isRecord(record.meta) ? record.meta : {};
  const page = typeof rawMeta.page === "number" ? rawMeta.page : fallback.page;
  const pageSize = typeof rawMeta.pageSize === "number" ? rawMeta.pageSize : fallback.pageSize;
  const total = typeof rawMeta.total === "number" ? rawMeta.total : data.length;
  const totalPages =
    typeof rawMeta.totalPages === "number"
      ? rawMeta.totalPages
      : total === 0
        ? 0
        : Math.ceil(total / Math.max(1, pageSize));
  const meta: PaginationMeta = { page, pageSize, total, totalPages };
  return { data, meta };
}

/* -------------------------------------------------------------------------- */
/* 查询参数类型                                                                */
/* -------------------------------------------------------------------------- */

export interface PageParams {
  page?: number;
  pageSize?: number;
}

export interface ExperimentListParams extends PageParams {
  status?: ExperimentStatus;
  labAreaId?: string;
  search?: string;
}

export interface DeviceListParams extends PageParams {
  status?: DeviceAvailability;
  connectivity?: DeviceConnectivity;
  labAreaId?: string;
  search?: string;
}

export interface VirtualBatchListParams extends PageParams {
  status?: VirtualBatchStatus;
}

export interface AlgorithmListParams extends PageParams {
  status?: AlgorithmStatus;
  search?: string;
}

export interface AlertListParams extends PageParams {
  status?: AlertStatus;
}

export interface UserListParams extends PageParams {
  search?: string;
}

export interface AuditLogListParams extends PageParams {
  entityType?: string;
  entityId?: string;
  search?: string;
}

export interface SchedulingQueueParams {
  labAreaId?: string;
  status?: "WAITING" | "SCHEDULED";
}

export interface SchedulingQueueItem {
  applicationId: string;
  code: string;
  name: string;
  status: ExperimentStatus;
  priority: ExperimentPriority;
  plannedStartAt: string | null;
  waitReasonCode: string | null;
  waitReasonDetail: string | null;
  applicant: { id: string; displayName: string };
  labArea: { id: string; name: string; code: string };
  queue: {
    id: string;
    status: "WAITING" | "SCHEDULED";
    priority: string;
    enqueuedAt: string;
    waitReasonCode: string | null;
    waitReasonDetail: string | null;
    position: number | null;
  } | null;
  reservation: {
    id: string;
    code: string;
    resourceType: string;
    resourceId: string;
    resourceName: string | null;
    reservedFrom: string;
    reservedTo: string;
    status: string;
  } | null;
}

export interface SchedulerTickResult {
  scanned: number;
  waiting: number;
  skipped: number;
  areas: number;
  scheduled: Array<{
    applicationId: string;
    applicationCode: string;
    reservationId: string;
    reservationCode: string;
    deviceId: string;
    deviceCode: string;
    windowFrom: string;
    windowTo: string;
  }>;
}

/* -------------------------------------------------------------------------- */
/* B-05 管理治理入口                                                           */
/* -------------------------------------------------------------------------- */

export interface ProjectListItemDTO {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: string;
  labAreas: Array<{ id: string; code: string; name: string; status: string }>;
}

export interface ProjectMemberDTO {
  id: string;
  projectId: string;
  userId: string;
  roleId: string | null;
  labAreaIds: string[] | null;
  status: string;
  validFrom: string | null;
  validTo: string | null;
  createdAt: string;
  user: { username: string; displayName: string };
}

export interface AccessTicketGrantDTO {
  id: string;
  permissionCode: string;
  projectId: string;
  labAreaId: string | null;
}

export interface AccessTicketDTO {
  id: string;
  ticketNo: string;
  requesterId: string;
  reason: string;
  status: string;
  requestedAt: string;
  approvedById: string | null;
  approvedAt: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  revokedById: string | null;
  revokedAt: string | null;
  approvalNote: string | null;
  createdAt: string;
  updatedAt: string;
  grants: AccessTicketGrantDTO[];
}

export interface WorkerStatusDTO {
  generatedAt: string;
  outbox: {
    pending: number;
    processing: number;
    published: number;
    deadLetter: number;
    byStatus: Record<string, number>;
    oldestPendingAt: string | null;
    oldestPendingAgeSeconds: number | null;
    lastPublishedAt: string | null;
  };
  auditChain: { lastSeq: number; headUpdatedAt: string | null; unhashedRows: number };
  queue: Record<string, number>;
  applications: Record<string, number>;
  idempotency: Record<string, number>;
  sessions: { active: number };
}

/* -------------------------------------------------------------------------- */
/* 认证                                                                        */
/* -------------------------------------------------------------------------- */

function extractUser(data: unknown): UserDTO | null {
  if (!isRecord(data)) return null;
  if (isRecord(data.user) && typeof data.user.id === "string") {
    return data.user as unknown as UserDTO;
  }
  if (typeof data.id === "string" && typeof data.username === "string") {
    return data as unknown as UserDTO;
  }
  return null;
}

async function login(input: LoginInput): Promise<LoginResponse> {
  const raw = await requestRaw(API_ROUTES.login, {
    method: "POST",
    body: input,
    skipAuthRedirect: true,
  });
  const user = extractUser(unwrapData<unknown>(raw));
  if (!user) {
    throw new ApiError("INTERNAL_ERROR", "登录响应格式异常，请稍后重试", undefined, 500);
  }
  return { user };
}

async function logout(): Promise<MessageResponse> {
  const raw = await requestRaw(API_ROUTES.logout, {
    method: "POST",
    skipAuthRedirect: true,
  });
  const data = unwrapData<MessageResponse | undefined>(raw);
  return data && typeof data.message === "string" ? data : { message: "已退出登录" };
}

async function me(): Promise<CurrentUserResponse> {
  const raw = await requestRaw(API_ROUTES.me, { skipAuthRedirect: true });
  const user = extractUser(unwrapData<unknown>(raw));
  if (!user) throw new ApiError("UNAUTHORIZED", "登录已失效，请重新登录", undefined, 401);
  return { user };
}

/* -------------------------------------------------------------------------- */
/* 统一导出                                                                    */
/* -------------------------------------------------------------------------- */

export const api = {
  auth: {
    login,
    logout,
    me,
  },

  dashboard: {
    async summary(): Promise<DashboardSummaryDTO> {
      const raw = await requestRaw(API_ROUTES.dashboardSummary);
      return unwrapData<DashboardSummaryDTO>(raw);
    },
  },

  workbench: {
    async get(params: { labAreaId?: string; limit?: number } = {}): Promise<WorkbenchDTO> {
      const query = buildQuery({ labAreaId: params.labAreaId, limit: params.limit });
      const raw = await requestRaw(`${API_ROUTES.workbench}${query}`);
      return unwrapData<WorkbenchDTO>(raw);
    },
  },

  lookups: {
    async get(): Promise<LookupsDTO> {
      const raw = await requestRaw(API_ROUTES.lookups);
      return unwrapData<LookupsDTO>(raw);
    },
  },

  templates: {
    async list(): Promise<ExperimentTemplateDTO[]> {
      const raw = await requestRaw(API_ROUTES.experimentTemplates);
      const data = unwrapData<ExperimentTemplateDTO[] | { data: ExperimentTemplateDTO[] }>(raw);
      if (Array.isArray(data)) return data;
      return Array.isArray(data?.data) ? data.data : [];
    },
  },

  devices: {
    async list(params: DeviceListParams = {}): Promise<Paginated<DeviceDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({
        page,
        pageSize,
        status: params.status,
        connectivity: params.connectivity,
        labAreaId: params.labAreaId,
        search: params.search,
      });
      const raw = await requestRaw(`${API_ROUTES.devices}${query}`);
      return normalizePaginated<DeviceDTO>(raw, { page, pageSize });
    },
    async get(id: string): Promise<DeviceDTO> {
      const raw = await requestRaw(devicePath(id));
      return unwrapData<DeviceDTO>(raw);
    },
    async create(input: CreateDeviceInput): Promise<DeviceDTO> {
      const raw = await requestRaw(API_ROUTES.devices, { method: "POST", body: input });
      return unwrapData<DeviceDTO>(raw);
    },
    async update(id: string, input: UpdateDeviceInput): Promise<DeviceDTO> {
      const raw = await requestRaw(devicePath(id), { method: "PATCH", body: input });
      return unwrapData<DeviceDTO>(raw);
    },
  },

  twinMap: {
    async get(labAreaId?: string): Promise<TwinMapDTO> {
      const query = buildQuery({ labAreaId });
      const raw = await requestRaw(`${API_ROUTES.twinMap}${query}`);
      return unwrapData<TwinMapDTO>(raw);
    },
  },

  twinSimulation: {
    async get(labAreaId?: string, at?: string): Promise<TwinSimulationDTO> {
      const query = buildQuery({ labAreaId, at });
      const raw = await requestRaw(`${API_ROUTES.twinSimulation}${query}`);
      return unwrapData<TwinSimulationDTO>(raw);
    },
  },

  experiments: {
    async list(params: ExperimentListParams = {}): Promise<Paginated<ExperimentApplicationDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({
        page,
        pageSize,
        status: params.status,
        labAreaId: params.labAreaId,
        search: params.search,
      });
      const raw = await requestRaw(`${API_ROUTES.experimentApplications}${query}`);
      return normalizePaginated<ExperimentApplicationDTO>(raw, { page, pageSize });
    },
    async get(id: string): Promise<ExperimentApplicationDetailDTO> {
      const raw = await requestRaw(experimentApplicationPath(id));
      return unwrapData<ExperimentApplicationDetailDTO>(raw);
    },
    async create(input: CreateExperimentApplicationInput): Promise<ExperimentApplicationDetailDTO> {
      const raw = await requestRaw(API_ROUTES.experimentApplications, {
        method: "POST",
        body: input,
      });
      return unwrapData<ExperimentApplicationDetailDTO>(raw);
    },
    async action(
      id: string,
      input: ExperimentActionInput,
    ): Promise<ExperimentApplicationDetailDTO> {
      const raw = await requestRaw(experimentActionPath(id), { method: "POST", body: input });
      return unwrapData<ExperimentApplicationDetailDTO>(raw);
    },
  },

  exports: {
    async create(applicationId: string, purpose?: string): Promise<DataExportDTO> {
      const raw = await requestRaw(API_ROUTES.exports, {
        method: "POST",
        body: { applicationId, ...(purpose ? { purpose } : {}) },
      });
      return unwrapData<DataExportDTO>(raw);
    },
    async list(applicationId?: string): Promise<DataExportDTO[]> {
      const query = buildQuery({ applicationId, limit: 50 });
      const raw = await requestRaw(`${API_ROUTES.exports}${query}`);
      return unwrapData<DataExportDTO[]>(raw);
    },
    downloadPath(id: string): string {
      return `${API_BASE}${exportDownloadPath(id)}`;
    },
  },

  experimentAssets: {
    downloadPath(id: string): string {
      return `${API_BASE}${experimentAssetDownloadPath(id)}`;
    },
  },

  scheduling: {
    async board(params: { labAreaId?: string } = {}): Promise<SchedulingBoardDTO> {
      const query = buildQuery({ labAreaId: params.labAreaId });
      const raw = await requestRaw(`${API_ROUTES.schedulingBoard}${query}`);
      return unwrapData<SchedulingBoardDTO>(raw);
    },
    async queue(params: SchedulingQueueParams = {}): Promise<SchedulingQueueItem[]> {
      const query = buildQuery({ labAreaId: params.labAreaId, status: params.status });
      const raw = await requestRaw(`${API_ROUTES.schedulingQueue}${query}`);
      return unwrapData<SchedulingQueueItem[]>(raw);
    },
    async tick(
      input: { areaId?: string; applicationIds?: string[]; limit?: number } = {},
    ): Promise<SchedulerTickResult> {
      const raw = await requestRaw(API_ROUTES.schedulingTick, { method: "POST", body: input });
      return unwrapData<SchedulerTickResult>(raw);
    },
    async setPriority(
      id: string,
      priority: ExperimentPriority,
      note?: string,
    ): Promise<{ id: string; code: string; status: string; priority: string }> {
      const raw = await requestRaw(`${experimentApplicationPath(id)}/priority`, {
        method: "PATCH",
        body: { priority, ...(note ? { note } : {}) },
      });
      return unwrapData(raw);
    },
    async reschedule(id: string, note?: string): Promise<ExperimentApplicationDTO> {
      const raw = await requestRaw(`${experimentApplicationPath(id)}/reschedule`, {
        method: "POST",
        body: note ? { note } : {},
      });
      return unwrapData<ExperimentApplicationDTO>(raw);
    },
  },

  virtualBatches: {
    async list(params: VirtualBatchListParams = {}): Promise<Paginated<VirtualBatchDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({ page, pageSize, status: params.status });
      const raw = await requestRaw(`${API_ROUTES.virtualBatches}${query}`);
      return normalizePaginated<VirtualBatchDTO>(raw, { page, pageSize });
    },
    async get(id: string): Promise<VirtualBatchDetailDTO> {
      const raw = await requestRaw(virtualBatchPath(id));
      return unwrapData<VirtualBatchDetailDTO>(raw);
    },
  },

  algorithms: {
    async list(params: AlgorithmListParams = {}): Promise<Paginated<AlgorithmVersionDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({
        page,
        pageSize,
        status: params.status,
        search: params.search,
      });
      const raw = await requestRaw(`${API_ROUTES.algorithmVersions}${query}`);
      return normalizePaginated<AlgorithmVersionDTO>(raw, { page, pageSize });
    },
    async create(input: CreateAlgorithmVersionInput): Promise<AlgorithmVersionDTO> {
      const raw = await requestRaw(API_ROUTES.algorithmVersions, { method: "POST", body: input });
      return unwrapData<AlgorithmVersionDTO>(raw);
    },
    async review(id: string, input: ReviewAlgorithmVersionInput): Promise<AlgorithmVersionDTO> {
      const raw = await requestRaw(algorithmReviewPath(id), { method: "POST", body: input });
      return unwrapData<AlgorithmVersionDTO>(raw);
    },
  },

  alerts: {
    async list(params: AlertListParams = {}): Promise<Paginated<AlertDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({ page, pageSize, status: params.status });
      const raw = await requestRaw(`${API_ROUTES.alerts}${query}`);
      return normalizePaginated<AlertDTO>(raw, { page, pageSize });
    },
    async update(id: string, input: UpdateAlertInput): Promise<AlertDTO> {
      const raw = await requestRaw(alertPath(id), { method: "PATCH", body: input });
      return unwrapData<AlertDTO>(raw);
    },
  },

  tickets: {
    async list(params: { status?: string; limit?: number } = {}): Promise<AccessTicketDTO[]> {
      const query = buildQuery({ status: params.status, limit: params.limit ?? 100 });
      const raw = await requestRaw(`/access-tickets${query}`);
      return unwrapData<AccessTicketDTO[]>(raw);
    },
    async approve(id: string, note?: string): Promise<AccessTicketDTO> {
      const raw = await requestRaw(`/access-tickets/${encodeURIComponent(id)}/approve`, {
        method: "POST",
        body: { ...(note ? { note } : {}) },
      });
      return unwrapData<AccessTicketDTO>(raw);
    },
    async reject(id: string, note: string): Promise<AccessTicketDTO> {
      const raw = await requestRaw(`/access-tickets/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        body: { note },
      });
      return unwrapData<AccessTicketDTO>(raw);
    },
    async revoke(id: string, note?: string): Promise<AccessTicketDTO> {
      const raw = await requestRaw(`/access-tickets/${encodeURIComponent(id)}/revoke`, {
        method: "POST",
        body: note ? { note } : {},
      });
      return unwrapData<AccessTicketDTO>(raw);
    },
  },

  projects: {
    async list(): Promise<ProjectListItemDTO[]> {
      const raw = await requestRaw("/projects");
      return unwrapData<ProjectListItemDTO[]>(raw);
    },
    async members(projectId: string): Promise<ProjectMemberDTO[]> {
      const raw = await requestRaw(`/projects/${encodeURIComponent(projectId)}/members`);
      return unwrapData<ProjectMemberDTO[]>(raw);
    },
  },

  ops: {
    async workerStatus(): Promise<WorkerStatusDTO> {
      const raw = await requestRaw("/ops/worker-status");
      return unwrapData<WorkerStatusDTO>(raw);
    },
    async dataConsistency(): Promise<DataConsistencyDTO> {
      const raw = await requestRaw(API_ROUTES.opsDataConsistency);
      return unwrapData<DataConsistencyDTO>(raw);
    },
  },

  users: {
    async list(params: UserListParams = {}): Promise<Paginated<UserListItemDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({ page, pageSize, search: params.search });
      const raw = await requestRaw(`${API_ROUTES.users}${query}`);
      return normalizePaginated<UserListItemDTO>(raw, { page, pageSize });
    },
  },

  auditLogs: {
    async list(params: AuditLogListParams = {}): Promise<Paginated<AuditLogDTO>> {
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const query = buildQuery({
        page,
        pageSize,
        entityType: params.entityType,
        entityId: params.entityId,
        search: params.search,
      });
      const raw = await requestRaw(`${API_ROUTES.auditLogs}${query}`);
      return normalizePaginated<AuditLogDTO>(raw, { page, pageSize });
    },
  },
} as const;

/** 供页面做类型安全的 action 参数拼接。 */
export type ExperimentActionRequest = {
  action: ExperimentActionCode;
  note?: string;
};

export type { AlertStatus, AlgorithmStatus, ExperimentStatus, VirtualBatchStatus };
