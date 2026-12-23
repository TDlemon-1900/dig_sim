# 11 · B-06 Phase 1 历史队列清理迁移实施方案

> **文档状态**：执行方案 + 执行记录（2026-12-23，**Phase 1 已执行**）。
> **审批状态**：B-06 设计评审/权威矩阵与分阶段迁移计划已获用户审批通过（2026-12-23 回复“审批通过，继续做下一步的文档”）；用户进一步确认“ok，审核通过，直接下一步，继续编码”后，按本文执行 Phase 1。
> **执行授权与边界**：仅执行 [docs/10 §5](./10-单一事实来源与数据一致性.md) 的 Phase 1 历史队列清理；未修改 schema/字段/申请/预约；未执行 Phase 2～4；备份、预检与后验全部通过（记录见 §8/§9）。
> **前置**：[docs/10-单一事实来源与数据一致性.md](./10-单一事实来源与数据一致性.md)、[SDD 03 §8](../spec/phase-2/03-tasks.md)、[实现日志](../spec/phase-2/04-implementation-log.md)。

## 1. 目标与范围

### 1.1 本轮目标

清理 **B-06 之前** 已离开排队阶段、但仍残留活动态队列项的历史数据：

- 仅处理 `queue_entry.status IN ('WAITING','SCHEDULED')` 且关联 `experiment_application.status NOT IN ('PENDING','SCHEDULED')` 的队列项；
- 将其 `status` 改为 `CANCELLED`，表示“不再参与调度队列”，**不改变申请状态、不取消实验**；
- 保留原记录（不删除），并通过备份/变更单/审计记录可追溯。

### 1.2 不在本轮范围

- 不修改 `experiment_application.status`、`resource_reservation`、`experiment_run` 或任何资源派生字段；
- 不删除 `QueueEntry` 历史记录；
- 不做 Phase 2 读路径切换、Phase 3 停止双写、Phase 4 删列；
- 不做共享区 `capacitySlot` 自动分配；
- 不发布/部署新代码；`START` 队列收敛已在 `8b12aab` 上线，本轮只是清理旧数据。

## 2. 变更前基线（2026-12-23 实测）

开发库 `lab-db` / `lab_twin` 的只读预检返回 **3 条**目标队列项：

| queue_entry id | applicationId | 申请编号 | 申请状态 | 队列状态 | 优先级 |
|---|---|---|---|---|---|
| `4fa535a2-901e-4f5b-8f9e-c52c4a23bec1` | `97f0c7f7-8875-475b-8cf9-784a85ac8955` | `EXP-20261222-0001` | `INTERRUPTED` | `SCHEDULED` | P2 |
| `3c472de3-300d-4a9f-a7c2-3cc2f695eacc` | `d68e400a-0e2e-4681-b3d3-c41dc0170c26` | `EXP-20261222-0002` | `RUNNING` | `SCHEDULED` | P1 |
| `b0bba0d2-bc79-40f3-acd9-5310acc42003` | `f72b791e-f7db-4a7d-8266-f9ecef380d8d` | `EXP-20261222-0003` | `RUNNING` | `SCHEDULED` | P2 |

关联事实：

- 对账 API 基线：5 条规则、检查 71 项、**ERROR 0 / WARN 0 / INFO 3**、4 条规则一致；3 个 INFO 即上述队列残留。
- `queue_entry_status_check` 允许 `WAITING/SCHEDULED/CANCELLED/EXPIRED`；
- 唯一索引 `queue_entry_one_waiting_per_application_key` 仅约束 `WAITING`；本次把旧活动项改为 `CANCELLED`，不会触发该唯一索引冲突；
- 当前 `queue_entry` 无触发器；`applicationId` 外键 `ON DELETE CASCADE`，本次不做删除。

> 上述 UUID 仅作本次变更记录和核对；实际执行应以“范围 SQL 的实时结果”与预检数量一致为准，不要仅按固定 UUID 盲改。

## 3. 执行前检查清单

执行人逐项确认并记录：

- [ ] 已获批准：B-06 设计评审通过；本轮只执行 Phase 1 队列清理；
- [ ] 执行窗口内暂停调度/worker/外部写入（至少确认无 Worker 正在运行调度 tick；如 Worker 在运行，先停 Worker，保留 API 只读或整体只读窗口）；
- [ ] 备份完成且文件可读（`pg_dump` + 目标行 CSV）；
- [ ] 预检 SQL 返回 **3 行**，且与 §2 的 application 编号一致；若数量或状态变化，先分析再决定是否执行；
- [ ] 确认对账 API 在变更前仍为 ERROR 0/WARN 0/INFO 3（允许其他已知环境差异，但需记录）；
- [ ] 变更记录（变更单）已填写：执行人、复核人、起止时间、备份路径、预检输出。

## 4. 执行步骤

以下命令假定在仓库根目录、`docker compose` 的 `db` 服务（容器 `lab-db`）可用。环境变量用户名/库名请按实际 `.env` 调整（示例使用 `lab` / `lab_twin`）。

### 4.1 备份

```powershell
# 1) 全库 custom-format 备份（保存到 artifacts/，不提交到 Git）
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > artifacts/b06-phase1-before-20261223.dump

# 2) 目标行原文导出（用于审计与逐行回滚）
# 先进入 psql：docker compose exec db psql -U lab -d lab_twin
# 再在 psql 执行下列 \copy（文件在数据库容器 /tmp）：
# \copy (SELECT q.* FROM queue_entry q JOIN experiment_application a ON a.id = q."applicationId" WHERE q.status IN ('WAITING','SCHEDULED') AND a.status NOT IN ('PENDING','SCHEDULED') ORDER BY q.id) TO '/tmp/b06-phase1-before-rows-20261223.csv' WITH CSV HEADER
# 退出 psql 后拷出：
docker cp lab-db:/tmp/b06-phase1-before-rows-20261223.csv artifacts/b06-phase1-before-rows-20261223.csv
```

检查：两个文件非空；备份文件可被 `pg_restore --list` 读取；CSV 行数 = 预检数量 + 1（表头）。

### 4.2 预检（只读）

```sql
SELECT q.id, q."applicationId", a.code AS app_code, a.status AS app_status,
       q.status AS queue_status, q.priority, q."enqueuedAt", q."updatedAt"
FROM queue_entry q
JOIN experiment_application a ON a.id = q."applicationId"
WHERE q.status IN ('WAITING','SCHEDULED')
  AND a.status NOT IN ('PENDING','SCHEDULED')
ORDER BY a.code, q.id;
```

预期：3 行（与 §2 一致）；同时确认没有 `PENDING` 缺 `WAITING`、`SCHEDULED` 缺 `SCHEDULED` 的 ERROR——可通过 `GET /api/v1/ops/data-consistency` 查看 `APPLICATION_QUEUE` 规则。

### 4.3 执行 UPDATE（单事务，带前置快照与审计）

> 在变更窗口内、暂停 Worker 后执行。下面 SQL 是**建议脚本**；执行前先在只读副本或事务中 `ROLLBACK` 演练。
> 审计留痕采用“平台内 `audit_log` + 变更单”双记录；如不插入平台审计行，可去掉 `INSERT` 段，但变更单/备份仍必须保留。

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1) 在事务内捕获本次目标原文（用于核对与审计）
CREATE TEMP TABLE b06_queue_cleanup_before ON COMMIT DROP AS
SELECT q.id, q."applicationId", q.status, q.priority, q."enqueuedAt", q."updatedAt", a.code AS app_code, a.status AS app_status
FROM queue_entry q
JOIN experiment_application a ON a.id = q."applicationId"
WHERE q.status IN ('WAITING','SCHEDULED')
  AND a.status NOT IN ('PENDING','SCHEDULED');

-- 执行前确认：必须为 3（若不同，回滚并停止）
SELECT count(*) AS target_count FROM b06_queue_cleanup_before;

-- 2) 清理活动队列项；只改 status 与 updatedAt
UPDATE queue_entry q
SET status = 'CANCELLED', "updatedAt" = now()
FROM b06_queue_cleanup_before b
WHERE q.id = b.id AND q.status IN ('WAITING','SCHEDULED')
RETURNING q.id, q."applicationId", q.status;

-- 3) 平台内审计（每行一条；hash 由 backfill:audit-chain 后续补齐）
INSERT INTO audit_log (id, "actorId", "actorName", "actorRole", action, "entityType", "entityId", summary, details, "createdAt")
SELECT gen_random_uuid(), NULL, 'B-06 Phase 1 迁移脚本', 'SYSTEM', 'ops.queue_cleanup',
       'ExperimentApplication', b."applicationId",
       'B-06 Phase 1 清理历史活动队列项：申请 ' || b.app_code || '（' || b.app_status || '）的旧队列项置为 CANCELLED',
       jsonb_build_object('queueEntryId', b.id, 'previousQueueStatus', b.status, 'newQueueStatus', 'CANCELLED',
                          'applicationCode', b.app_code, 'applicationStatus', b.app_status,
                          'reason', 'B-06 Phase 1 historical queue cleanup'),
       now()
FROM b06_queue_cleanup_before b;

-- 4) 事务内核对：仍残留的活动项必须为 0
SELECT count(*) AS remaining_stale
FROM queue_entry q JOIN experiment_application a ON a.id = q."applicationId"
WHERE q.status IN ('WAITING','SCHEDULED') AND a.status NOT IN ('PENDING','SCHEDULED');

COMMIT;
```

**预期**：`target_count=3`、UPDATE 返回 3 行、`remaining_stale=0`。若 `target_count` 不等于 3 或 UPDATE 行数不一致：`ROLLBACK;` 并停止，记录差异。

### 4.4 后验检查

1. 重跑 §4.2 预检 SQL：应为 **0 行**；
2. `GET /api/v1/ops/data-consistency`（admin）：`ERROR 0 / WARN 0 / INFO 0`，`cleanRules=5`（若存在其他无关 INFO，逐项确认非本次范围）；
3. 审计链：如插入了审计行，运行 `pnpm backfill:audit-chain`，再运行 `pnpm verify:audit-chain`（期望 valid；记录 processed/seq/校验输出）；
4. 调度读模型回归：
   - `GET /api/v1/scheduling/queue` 仍只返回 PENDING/SCHEDULED 申请（数量不被误改）；
   - `GET /api/v1/workbench` 仍返回五阶段待办；
   - 受影响申请状态不变（`EXP-20261222-0001` INTERRUPTED、`0002/0003` RUNNING）；
5. 如变更窗口停过 Worker：恢复 Worker；观察一个调度周期无异常；
6. 将预检、执行、后验输出与备份文件路径写入变更单。

## 5. 回滚方案

| 场景 | 操作 |
|---|---|
| 更新前发现预检数量/状态不符 | 直接不执行事务（或 `ROLLBACK`） |
| 事务内 `target_count` 不符 / UPDATE 行数不符 | `ROLLBACK;`；不产生数据变更 |
| 提交后发现误改其他数据 | 用 `artifacts/b06-phase1-before-20261223.dump` 恢复到隔离库核对；仅对本次 3 个队列项按备份/CSV 恢复 `status` 与 `updatedAt`（需要执行人复核） |
| 审计行需要撤销 | 业务记录不可物理删除；通过新增审计/变更记录说明，必要时按项目审计流程处理 |

逐行回滚示意（仅在确认误改本次 3 行时使用；不要盲目回滚所有）：

```sql
BEGIN;
UPDATE queue_entry q
SET status = 'SCHEDULED', "updatedAt" = '<from CSV>'
WHERE q.id IN ('4fa535a2-...', '3c472de3-...', 'b0bba0d2-...');
COMMIT;
```

## 6. 验收标准

- [ ] 预检：3 行；执行后：0 行；
- [ ] 对账 API：`APPLICATION_QUEUE` 状态 = OK，`summary.infos` 不包含本次 3 条；
- [ ] 受影响申请状态未变，队列记录条数未减少（只是状态变 CANCELLED）；
- [ ] 备份与 CSV 已保存至 `artifacts/`（不提交 Git），变更单可追溯；
- [ ] 如插入平台审计：`backfill:audit-chain` / `verify:audit-chain` 结果记录在案；
- [ ] `/scheduling/queue`、`/workbench` 回归正常；
- [ ] 未执行 Phase 2～4，未删除任何字段/列，未扩大范围。

## 7. 风险与应对

| 风险 | 应对 |
|---|---|
| 窗口内 Worker/API 写入导致目标变化 | 停 Worker/冻结写入；事务内 `target_count` 校验；异常直接回滚 |
| 误将 PENDING/SCHEDULED 的有效队列项取消 | WHERE 明确排除 PENDING/SCHEDULED；预检与后验数量核对 |
| 备份/恢复不可用 | 变更前检查 `pg_restore --list`；保留 CSV 原行；不执行无备份窗口 |
| 审计链校验因新增审计行暂时失败 | 按命令先 backfill 再 verify；记录 processed/seq；未通过不放行 |
| 将“队列清理”误理解为“历史队列修复可替代读模型” | 仅处理历史数据；Phase 2 读路径切换仍需单独评审（docs/10） |

## 8. 审批与执行记录（2026-12-23）

- **审批依据**：用户 2026-12-23 回复“审批通过，继续做下一步的文档”；随后回复“ok，审核通过，直接下一步，继续编码”，授权按本文执行 Phase 1（设计已审批、备份/预检已按方案准备）。
- **执行人/环境**：本地开发环境（工作区 `D:\具身智能实验室数字孪生`，`lab-db` / `lab_twin`）；变更时无 Worker 调度进程运行；执行时间约 2026-12-23 17:47（Asia/Shanghai）。
- **预检输出**：`target_count = 3`，与 §2 一致（`EXP-20261222-0001/0002/0003`），均为 `SCHEDULED` → `CANCELLED`。
- **备份**：
  - `artifacts/backups/b06-phase1-before-20261223.dump`（`pg_restore --list` 可读，394 行目录；sha256 `2C6EA676EABCC5D156C7216BF358A31CAD6BB5D095BFAED8158ECDCE1ED2E3B6`）；
  - `artifacts/backups/b06-phase1-before-rows-20261223.csv`（3 行数据 + 表头；sha256 `4D5C35E4CAD70FD54F2B4D51B091F1DF728D2D645CBF288BE4025A715D8B48D7`）；
  - 备份目录已加入 `.gitignore`，不提交 Git。
- **执行结果**：CLI `b06:queue-cleanup --apply --expect=3` → `targetCount=3, updated=3, auditInserted=3`；复跑 `--expect=0` dry-run 返回 0；3 个申请状态未变（0001 INTERRUPTED、0002/0003 RUNNING）；`queue_entry` 记录未删除。
- **对账后验**：`GET /api/v1/ops/data-consistency` → 5 规则、检查 68 项、**ERROR 0 / WARN 0 / INFO 0**、**5/5 规则一致**；`/scheduling/queue` 仍 3 项（2 待排期 + 1 已排期）。
- **审计链**：迁移后先 backfill（截至 5393，valid）；全量测试后 backfill（5550）；E2E 后 backfill（5556）；最终 `verify`：`valid=true,total=5556,hashed=5556,unhashed=0,checked=5556,headOk=true`。
- **回滚**：未触发。
- **后续**：Phase 2～4（读路径切换、停止双写、字段/列删除）与 capacity 自动分配未执行，另行评审。

> 本文档不改变 [docs/10](./10-单一事实来源与数据一致性.md) 的边界：Phase 2～4（读路径切换、停止双写、字段/列删除）与 capacity 自动分配仍需单独评审与批准。

## 9. 实现与验证证据（2026-12-23）

### 9.1 代码

- 清理服务：`apps/api/src/services/b06-queue-cleanup.ts`
  - `planQueueCleanup(db, { applicationIds?, expectedCount? })`：只读预检；
  - `applyQueueCleanup(db, { applicationIds?, expectedCount? })`：单事务更新 + `audit_log` 写入；并发导致更新行数不符时抛错回滚；
  - 目标范围：`queue_entry.status IN ('WAITING','SCHEDULED')` 且关联申请 `status NOT IN ('PENDING','SCHEDULED')`；
  - 幂等：目标为 0 时返回 `targetCount=0, updated=0, auditInserted=0`，不写审计。
- CLI：`apps/api/scripts/b06-phase1-queue-cleanup.ts`（`b06:queue-cleanup`；默认 dry-run；`--apply` 必须带 `--expect=<n>`；`--application-id=<uuid>` 可局部演练）。
- 集成测试：`apps/api/tests/integration/phase2-b06-queue-cleanup.test.ts`
  - expectedCount 不符不修改；
  - 单事务更新 `WAITING→CANCELLED` + 写 `ops.queue_cleanup` 审计；
  - 再次执行幂等；
  - 测试临时申请/队列/审计在 afterAll 清理，不影响种子数据。

### 9.2 本次实际执行的命令

```powershell
# 1) 备份（结果见 §8）后，dry-run 预检：
pnpm --filter @lab/api b06:queue-cleanup -- --expect=3

# 2) 审批通过后执行：
pnpm --filter @lab/api b06:queue-cleanup -- --apply --expect=3

# 3) 后验（应返回 targetCount=0）：
pnpm --filter @lab/api b06:queue-cleanup -- --expect=0

# 4) 审计链：
pnpm backfill:audit-chain
pnpm verify:audit-chain
```

### 9.3 测试/验证结果

- API 测试：`pnpm --filter @lab/api test` → **209/209 通过**（41 个测试文件；新增清理服务测试 1 项）。
- `pnpm typecheck` / `pnpm lint`：通过。
- 对账 API 后验：5 规则、检查 68 项、**ERROR 0 / WARN 0 / INFO 0**、5/5 规则一致（清理前为 71 项 / INFO 3 / 4 规则一致）。
- 审计链最终：`pnpm verify:audit-chain` → `valid=true,total=5556,hashed=5556,unhashed=0,checked=5556,headOk=true`（数字为本次验证时点；后续运行会变化）。
- `pnpm e2e:operations` 重跑：工单创建→通过→撤销 + 项目/成员/Worker/一致性对账均通过；截图已更新为 5/5 全一致（`artifacts/operations-consistency-e2e.png`）；console/page error 0。
- 说明：测试/E2E 会新增会话与审计行，故迁移后分别做了 backfill/verify；最终 `unhashed=0`、`headOk=true`。
