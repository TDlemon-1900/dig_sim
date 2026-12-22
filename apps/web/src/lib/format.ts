/**
 * 展示层格式化工具（纯函数，无副作用）。
 * 时间统一按浏览器 / 运行环境本地时区展示，格式为中文可读的 `YYYY-MM-DD HH:mm` 或 `MM-DD HH:mm`。
 */

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

export type DateFormatStyle =
  | "short" // 12-22 14:30
  | "full" // 2026-12-22 14:30
  | "fullSeconds" // 2026-12-22 14:30:05
  | "date" // 2026-12-22
  | "time" // 14:30
  | "timeSeconds" // 14:30:05
  | "monthDay" // 12-22
  | "relative"; // 刚刚 / 5 分钟前 / 昨天 14:30 / 12-20

/** 格式化日期时间；空值或非法值返回 "—"。 */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  style: DateFormatStyle = "short",
): string {
  const date = toDate(value);
  if (!date) return "—";

  if (style === "relative") return formatRelative(value);

  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());

  switch (style) {
    case "full":
      return `${y}-${m}-${d} ${hh}:${mm}`;
    case "fullSeconds":
      return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
    case "date":
      return `${y}-${m}-${d}`;
    case "time":
      return `${hh}:${mm}`;
    case "timeSeconds":
      return `${hh}:${mm}:${ss}`;
    case "monthDay":
      return `${m}-${d}`;
    case "short":
    default:
      return `${m}-${d} ${hh}:${mm}`;
  }
}

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 HH:mm / N 天前 / MM-DD HH:mm。 */
export function formatRelative(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "—";

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();

  // 未来时间（如计划开始）不强行使用“前”表述，回退为短格式
  if (diffMs < 0) return formatDateTime(date, "short");

  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return "刚刚";

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;

  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    // 若跨自然日但不足 24h，仍以 N 小时前表达，避免“昨天”与小时数混淆
    return `${diffHour} 小时前`;
  }

  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetDayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((dayStart - targetDayStart) / 86_400_000);

  if (dayDiff === 1) return `昨天 ${formatDateTime(date, "time")}`;
  if (dayDiff < 7) return `${dayDiff} 天前`;

  return formatDateTime(date, "monthDay");
}

/** 带星期：2026-12-22 周二 */
export function formatDateWithWeekday(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "—";
  return `${formatDateTime(date, "date")} ${WEEKDAYS[date.getDay()]}`;
}

/** 当前时段问候语。 */
export function greetingFor(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour < 5) return "夜深了";
  if (hour < 9) return "早上好";
  if (hour < 12) return "上午好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

/** 把 0–100 的成功率收敛到合法区间；null/非法返回 null。 */
export function normalizePercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.min(100, Math.max(0, value));
}

/** 百分比展示（入参按 0–100 百分数理解，如 75 → "75%"）；空值返回 "—"。 */
export function formatPercent(value: number | null | undefined): string {
  const normalized = normalizePercent(value);
  if (normalized === null) return "—";
  const rounded = Math.round(normalized * 10) / 10;
  return `${rounded}%`;
}

/** 通用数字格式化（千分位）。 */
export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat("zh-CN").format(value);
}

/** 字节友好显示：512 B / 2.4 KB / 3.1 MB / 1.2 GB。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

/** 毫秒友好显示：850 ms / 1.24 s / 1 分 05 秒。 */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    const seconds = ms / 1000;
    return `${seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2)} s`;
  }
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes} 分 ${pad2(seconds)} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${pad2(minutes % 60)} 分`;
}

/** 头像用首字/缩写：中文取首字，英文取前两位大写。 */
export function getInitials(name: string | null | undefined): string {
  const text = (name ?? "").trim();
  if (!text) return "?";
  if (/^[A-Za-z]/.test(text)) {
    return text.slice(0, 2).toUpperCase();
  }
  return text.slice(0, 1);
}

/** 长编号在紧凑空间的缩写展示：EXP-20261221-0001 → EXP-2026…0001。 */
export function shortCode(code: string | null | undefined, maxLength = 16): string {
  if (!code) return "—";
  if (code.length <= maxLength) return code;
  const head = Math.max(4, maxLength - 7);
  return `${code.slice(0, head)}…${code.slice(-4)}`;
}

/** 把 datetime-local 输入值（本地时间）转成 ISO 字符串；空值返回 undefined。 */
export function localDateTimeToIso(value: string | null | undefined): string | undefined {
  const text = (value ?? "").trim();
  if (!text) return undefined;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toISOString();
}
