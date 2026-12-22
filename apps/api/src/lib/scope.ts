/**
 * 算法批准适用范围校验。
 * approvalScope 为可读文本（如「全部实验区（A 区 · 抓取与复核实验区、B 区 · 移动操作实验区）；用途：实机复核」）。
 * 规则：为空 → 不限；含「全部/所有/不限/ALL/GLOBAL/*」→ 允许；
 *       否则须包含当前实验区名称/编号或项目名称/编号。
 */
export interface ScopeContext {
  labAreaName: string;
  labAreaCode: string;
  projectName: string;
  projectCode: string;
}

const UNRESTRICTED_PATTERN = /全部|所有|不限|ALL|GLOBAL|\*/i;

export function isAlgorithmScopeAllowed(scope: string | null | undefined, ctx: ScopeContext): boolean {
  if (!scope || !scope.trim()) return true;
  const normalized = scope.trim();
  if (UNRESTRICTED_PATTERN.test(normalized)) return true;
  const candidates = [ctx.labAreaName, ctx.labAreaCode, ctx.projectName, ctx.projectCode].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  return candidates.some((value) => normalized.includes(value));
}
