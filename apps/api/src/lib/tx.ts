/**
 * 事务级并发重试辅助（CR-01 / CR-16）：
 *  - P2034（写冲突/死锁）、P2028（事务 API 错误）、原生 40P01/40001（死锁/序列化失败）→ 有限重试；
 *  - P2002（唯一约束/编号冲突）在动作路径同样重试（重试后若状态已变则由状态机返回 409）；
 *  - 重试耗尽后抛出，由统一错误处理映射为 409 CONFLICT（retryable），不返回 500。
 */
import { isPrismaKnownError, isUniqueConstraintError } from './errors';

export interface TxRetryOptions {
  /** 最大尝试次数（含首次），默认 3 */
  attempts?: number;
  /** 退避基数（毫秒），第 n 次重试等待 baseDelayMs * n */
  baseDelayMs?: number;
}

/** 是否属于可重试的事务/并发冲突 */
export function isRetryableTxError(error: unknown): boolean {
  if (isUniqueConstraintError(error)) return true;
  if (isPrismaKnownError(error) && (error.code === 'P2034' || error.code === 'P2028')) return true;
  const text = error instanceof Error ? error.message : String(error ?? '');
  return /40P01|40001|deadlock detected|could not serialize|write conflict/i.test(text);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 执行事务回调并在可重试冲突时有限重试 */
export async function withTransactionRetry<T>(
  fn: () => Promise<T>,
  options: TxRetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 40;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isRetryableTxError(error) || attempt >= attempts) break;
      await sleep(baseDelayMs * attempt);
    }
  }
  throw lastError;
}
