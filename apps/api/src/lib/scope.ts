/**
 * 算法批准适用范围校验（CR-23 加固：否定词优先 + 英文词边界，避免 "SMALL"/"CALL" 误命中 ALL）。
 * approvalScope 为可读文本（如「全部实验区（A 区 · 抓取与复核实验区、B 区 · 移动操作实验区）；用途：实机复核」）。
 * 规则：
 *  - 为空 → 不限（允许）；
 *  - 含否定语义（不适用/不包含/不含/不包括/排除/不覆盖/除外）→ 不按「全部」放行，继续按实验区/项目匹配；
 *  - 含「全部/所有/不限」或独立英文词 ALL/GLOBAL 或 `*` → 允许；
 *  - 否则须包含当前实验区名称/编号或项目名称/编号。
 */
export interface ScopeContext {
  labAreaName: string;
  labAreaCode: string;
  projectName: string;
  projectCode: string;
}

const UNRESTRICTED_CJK_PATTERN = /全部|所有|不限/;
const UNRESTRICTED_WORD_PATTERN = /(?:^|[^\p{L}\p{N}])(?:ALL|GLOBAL)(?:$|[^\p{L}\p{N}])|\*/iu;
const NEGATION_PATTERN = /不适用|不包含|不含|不包括|排除|不覆盖|除外/;

export function isAlgorithmScopeAllowed(scope: string | null | undefined, ctx: ScopeContext): boolean {
  if (!scope || !scope.trim()) return true;
  const normalized = scope.trim();
  const negated = NEGATION_PATTERN.test(normalized);
  if (
    !negated &&
    (UNRESTRICTED_CJK_PATTERN.test(normalized) || UNRESTRICTED_WORD_PATTERN.test(normalized))
  ) {
    return true;
  }
  const candidates = [ctx.labAreaName, ctx.labAreaCode, ctx.projectName, ctx.projectCode].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  return candidates.some((value) => normalized.includes(value));
}
