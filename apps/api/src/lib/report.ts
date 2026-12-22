/**
 * 实验运行报告的真实本地归档（CR-11）：
 *  - 在 STORAGE_DIR/reports/ 下写入真实的 UTF-8 Markdown 报告文件（report-<runNo>.md）；
 *  - 计算真实 sha256 与字节数，storageUri=file://<绝对路径>；
 *  - ExperimentAsset 记录真实文件元数据（status=AVAILABLE、requiredForArchive=true），并建 AssetLink；
 *  - 归档完整率/归档状态基于真实资产（含缺失标识）计算；COMPLETE 强制完成的步骤写入报告与审计。
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_NAME, APP_VERSION, SAFETY_BOUNDARY_NOTICE } from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { env } from '../config/env';
import { nextDailyCode } from './ids';

export interface ForcedCompletedStep {
  order: number;
  code: string;
  name: string;
  previousStatus: string;
}

export type ReportConclusion = 'PASS' | 'FAILED' | 'CANCELLED';

export interface CreateRunReportInput {
  runId: string;
  conclusion: ReportConclusion;
  forcedCompletedSteps?: ForcedCompletedStep[];
  archivedBy?: string | null;
  now?: Date;
}

export interface RunReportResult {
  assetId: string;
  assetCode: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  checksum: string;
  storageUri: string;
  archiveStatus: 'COMPLETE' | 'INCOMPLETE';
  dataCompleteness: number;
  missingAssets: number;
  totalAssets: number;
  requiredAssets: number;
  forcedCompletedSteps: ForcedCompletedStep[];
}

const stamp = (value: Date | null | undefined): string =>
  value ? value.toISOString() : '—';

const boolText = (value: boolean): string => (value ? '是' : '否');

const CONCLUSION_LABEL: Record<ReportConclusion, string> = {
  PASS: '通过（PASS）',
  FAILED: '异常结束（FAILED）',
  CANCELLED: '已取消（CANCELLED）',
};

export interface RunReportContentInput {
  runNo: string;
  applicationCode: string;
  applicationName: string;
  labAreaName: string;
  projectName: string;
  templateName: string;
  flowVersion: string;
  algorithmName: string;
  algorithmVersion: string;
  sampleText: string;
  applicantName: string;
  conclusion: ReportConclusion;
  generatedAt: Date;
  archivedBy: string | null;
  forcedCompletedSteps: ForcedCompletedStep[];
  archiveStatus: 'COMPLETE' | 'INCOMPLETE';
  dataCompleteness: number;
  missingAssets: number;
  requiredAssets: number;
  run: {
    status: string;
    startedAt: Date | null;
    endedAt: Date | null;
    archiveStatus: string;
    configSnapshot: Prisma.JsonValue | null;
    resultSummary: Prisma.JsonValue | null;
  };
  steps: Array<{
    order: number;
    code: string;
    name: string;
    status: string;
    requiredConfirmation: boolean;
    startedAt: Date | null;
    endedAt: Date | null;
    result: string | null;
  }>;
  interruptions: Array<{
    code: string;
    type: string;
    severity: string;
    status: string;
    reason: string;
    startedAt: Date;
    resolvedAt: Date | null;
    handlerName: string | null;
    resumeDecision: string | null;
  }>;
  events: Array<{
    eventType: string;
    message: string;
    deviceName: string | null;
    occurredAt: Date;
    receivedAt: Date;
  }>;
  assets: Array<{
    code: string;
    name: string;
    assetType: string;
    fileName: string | null;
    sizeBytes: number | null;
    status: string;
    checksum: string | null;
    storageUri: string | null;
  }>;
}

/** 渲染报告 Markdown 文本（纯函数，便于测试与审计复核） */
export function renderRunReport(input: RunReportContentInput): string {
  const forcedByOrder = new Map(input.forcedCompletedSteps.map((step) => [step.order, step]));
  const lines: string[] = [];
  lines.push(`# 实验运行报告 · ${input.runNo}`);
  lines.push('');
  lines.push(`- 平台：${APP_NAME}（v${APP_VERSION}）`);
  lines.push(`- 报告生成时间（UTC）：${input.generatedAt.toISOString()}`);
  lines.push(`- 归档操作人：${input.archivedBy ?? '系统/运营确认'}`);
  lines.push(`- 结论：${CONCLUSION_LABEL[input.conclusion]}`);
  lines.push(`- 归档状态：${input.archiveStatus}（资料完整率 ${input.dataCompleteness}%；必备资料 ${input.requiredAssets} 项，缺失 ${input.missingAssets} 项）`);
  lines.push('');
  lines.push('## 1. 实验信息');
  lines.push('');
  lines.push('| 字段 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 实验编号 | ${input.applicationCode} |`);
  lines.push(`| 实验名称 | ${input.applicationName} |`);
  lines.push(`| 项目 | ${input.projectName} |`);
  lines.push(`| 实验区 | ${input.labAreaName} |`);
  lines.push(`| 流程模板 | ${input.templateName} |`);
  lines.push(`| 流程版本 | v${input.flowVersion} |`);
  lines.push(`| 算法版本 | ${input.algorithmName} v${input.algorithmVersion} |`);
  lines.push(`| 样件 | ${input.sampleText} |`);
  lines.push(`| 申请人 | ${input.applicantName} |`);
  lines.push(`| 运行编号 | ${input.runNo} |`);
  lines.push(`| 运行状态 | ${input.run.status} |`);
  lines.push(`| 开始时间（UTC） | ${stamp(input.run.startedAt)} |`);
  lines.push(`| 结束时间（UTC） | ${stamp(input.run.endedAt)} |`);
  lines.push('');

  lines.push('## 2. 流程步骤执行记录');
  lines.push('');
  if (input.steps.length === 0) {
    lines.push('（无步骤记录）');
  } else {
    lines.push('| 序号 | 步骤编码 | 步骤名称 | 需人工确认 | 状态 | 开始（UTC） | 结束（UTC） | 执行结果/备注 |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const step of input.steps) {
      const forced = forcedByOrder.get(step.order);
      const remark = [
        step.result ?? '',
        forced ? `【强制完成】由运营确认完成，原状态 ${forced.previousStatus}` : '',
      ]
        .filter(Boolean)
        .join('；');
      lines.push(
        `| ${step.order} | ${step.code} | ${step.name} | ${boolText(step.requiredConfirmation)} | ${step.status} | ${stamp(step.startedAt)} | ${stamp(step.endedAt)} | ${remark || '—'} |`,
      );
    }
  }
  lines.push('');
  if (input.forcedCompletedSteps.length > 0) {
    lines.push('> **强制完成说明**：以下步骤在完成时尚未处于 COMPLETED，由运营确认强制完成并已写入审计：');
    for (const step of input.forcedCompletedSteps) {
      lines.push(`> - 步骤 ${step.order}「${step.name}」（${step.code}），原状态 ${step.previousStatus}`);
    }
    lines.push('');
  }

  lines.push('## 3. 中断 / 异常与现场事件');
  lines.push('');
  if (input.interruptions.length === 0) {
    lines.push('（无中断记录）');
  } else {
    lines.push('| 中断编号 | 类型 | 级别 | 状态 | 原因 | 开始（UTC） | 解决（UTC） | 核实人 | 处置决策 |');
    lines.push('|---|---|---|---|---|---|---|---|---|');
    for (const item of input.interruptions) {
      lines.push(
        `| ${item.code} | ${item.type} | ${item.severity} | ${item.status} | ${item.reason} | ${stamp(item.startedAt)} | ${stamp(item.resolvedAt)} | ${item.handlerName ?? '—'} | ${item.resumeDecision ?? '—'} |`,
      );
    }
  }
  lines.push('');
  if (input.events.length === 0) {
    lines.push('现场事件：无');
  } else {
    lines.push(`现场事件（共 ${input.events.length} 条）：`);
    lines.push('');
    for (const event of input.events) {
      lines.push(
        `- ${stamp(event.occurredAt)} [${event.eventType}]${event.deviceName ? ` ${event.deviceName}` : ''}：${event.message}（接收 ${stamp(event.receivedAt)}）`,
      );
    }
  }
  lines.push('');

  lines.push('## 4. 资料清单');
  lines.push('');
  if (input.assets.length === 0) {
    lines.push('（暂无资料记录）');
  } else {
    lines.push('| 资料编号 | 名称 | 类型 | 文件名 | 大小（字节） | 状态 | sha256 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const asset of input.assets) {
      lines.push(
        `| ${asset.code} | ${asset.name} | ${asset.assetType} | ${asset.fileName ?? '—'} | ${asset.sizeBytes ?? '—'} | ${asset.status} | ${asset.checksum ?? '—'} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 5. 运行参数与结果快照');
  lines.push('');
  lines.push('```json');
  lines.push(
    JSON.stringify(
      {
        configSnapshot: input.run.configSnapshot,
        resultSummary: input.run.resultSummary,
      },
      null,
      2,
    ),
  );
  lines.push('```');
  lines.push('');

  lines.push('## 6. 安全边界与说明');
  lines.push('');
  lines.push(`- ${SAFETY_BOUNDARY_NOTICE}`);
  lines.push('- 本报告由平台在实验完成时自动生成，文件内容与 sha256 校验和来自真实本地归档文件；归档完整率依据必备资料状态（AVAILABLE/MISSING）计算。');
  lines.push('- 图像/日志等过程资料若标注 MISSING，表示现场未回传或来源不可用，需按缺失标识进行后续补录或说明。');
  lines.push('');
  return lines.join('\n');
}

/**
 * 生成/更新运行报告文件与 RESULT 资产（可在事务内或种子脚本中调用）。
 * 同一 run 的 report-<runNo>.md 若已存在 RESULT 资产则复用其编号并更新元数据（幂等）。
 */
export async function createRunReportAsset(
  db: Prisma.TransactionClient,
  input: CreateRunReportInput,
): Promise<RunReportResult> {
  const now = input.now ?? new Date();
  const forced = input.forcedCompletedSteps ?? [];
  const run = await db.experimentRun.findUnique({
    where: { id: input.runId },
    include: {
      application: {
        include: {
          project: { select: { name: true } },
          labArea: { select: { name: true } },
          template: { select: { name: true } },
          flowVersion: { select: { version: true } },
          algorithmVersion: { select: { name: true, version: true } },
          sample: { select: { code: true, name: true } },
          applicant: { select: { displayName: true } },
        },
      },
      steps: { orderBy: { order: 'asc' } },
      interruptions: { orderBy: { startedAt: 'asc' } },
      events: { orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] },
      assets: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
  });
  if (!run) throw new Error(`生成报告失败：运行 ${input.runId} 不存在`);

  const app = run.application;
  const existingReport = run.assets.find(
    (asset) => asset.assetType === 'RESULT' && asset.fileName === `report-${run.runNo}.md`,
  );
  const requiredBefore = run.assets.filter((asset) => asset.requiredForArchive && asset.id !== existingReport?.id);
  const missingBefore = requiredBefore.filter((asset) => asset.status === 'MISSING');
  const requiredAssets = requiredBefore.length + 1; // + 本报告（AVAILABLE）
  const missingAssets = missingBefore.length;
  const dataCompleteness =
    requiredAssets === 0 ? 100 : Math.round(((requiredAssets - missingAssets) / requiredAssets) * 10000) / 100;
  const archiveStatus: 'COMPLETE' | 'INCOMPLETE' = missingAssets > 0 ? 'INCOMPLETE' : 'COMPLETE';

  const content = renderRunReport({
    runNo: run.runNo,
    applicationCode: app.code,
    applicationName: app.name,
    labAreaName: app.labArea.name,
    projectName: app.project.name,
    templateName: app.template.name,
    flowVersion: app.flowVersion.version,
    algorithmName: app.algorithmVersion.name,
    algorithmVersion: app.algorithmVersion.version,
    sampleText: `${app.sample.code} ${app.sample.name}`,
    applicantName: app.applicant.displayName,
    conclusion: input.conclusion,
    generatedAt: now,
    archivedBy: input.archivedBy ?? null,
    forcedCompletedSteps: forced,
    archiveStatus,
    dataCompleteness,
    missingAssets,
    requiredAssets,
    run: {
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      archiveStatus: run.archiveStatus,
      configSnapshot: run.configSnapshot,
      resultSummary: run.resultSummary,
    },
    steps: run.steps.map((step) => ({
      order: step.order,
      code: step.code,
      name: step.name,
      status: step.status,
      requiredConfirmation: step.requiredConfirmation,
      startedAt: step.startedAt,
      endedAt: step.endedAt,
      result: step.result,
    })),
    interruptions: run.interruptions.map((item) => ({
      code: item.code,
      type: item.type,
      severity: item.severity,
      status: item.status,
      reason: item.reason,
      startedAt: item.startedAt,
      resolvedAt: item.resolvedAt,
      handlerName: item.handlerName,
      resumeDecision: item.resumeDecision,
    })),
    events: run.events.map((event) => ({
      eventType: event.eventType,
      message: event.message,
      deviceName: event.deviceName,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
    })),
    assets: [
      ...run.assets
        .filter((asset) => asset.id !== existingReport?.id)
        .map((asset) => ({
          code: asset.code,
          name: asset.name,
          assetType: asset.assetType,
          fileName: asset.fileName,
          sizeBytes: asset.sizeBytes,
          status: asset.status,
          checksum: asset.checksum,
          storageUri: asset.storageUri,
        })),
      {
        code: existingReport?.code ?? '（本报告）',
        name: `实验报告 ${app.code}`,
        assetType: 'RESULT',
        fileName: `report-${run.runNo}.md`,
        sizeBytes: null,
        status: 'AVAILABLE',
        checksum: null,
        storageUri: null,
      },
    ],
  });

  // 写入真实本地文件（UTF-8）
  const reportsDir = path.join(env.STORAGE_DIR, 'reports');
  await mkdir(reportsDir, { recursive: true });
  const fileName = `report-${run.runNo}.md`;
  const filePath = path.join(reportsDir, fileName);
  const buffer = Buffer.from(content, 'utf8');
  await writeFile(filePath, buffer);
  const checksum = createHash('sha256').update(buffer).digest('hex');
  const sizeBytes = buffer.byteLength;
  const storageUri = pathToFileURL(filePath).href;

  const assetData = {
    name: `实验报告 ${app.code}`,
    assetType: 'RESULT',
    fileName,
    sizeBytes,
    mimeType: 'text/markdown; charset=utf-8',
    storageUri,
    checksum,
    status: 'AVAILABLE',
    missingReasonCode: null,
    missingSince: null,
    requiredForArchive: true,
    classification: 'INTERNAL' as const,
    sourceSystem: 'PLATFORM',
    capturedAt: now,
    runId: run.id,
  };

  let asset: { id: string; code: string };
  if (existingReport) {
    asset = await db.experimentAsset.update({
      where: { id: existingReport.id },
      data: assetData,
      select: { id: true, code: true },
    });
  } else {
    const assetCode = await nextDailyCode(db, 'AST', now);
    asset = await db.experimentAsset.create({
      data: { code: assetCode, ...assetData },
      select: { id: true, code: true },
    });
  }

  const existingLink = await db.assetLink.findFirst({
    where: { assetId: asset.id, targetType: 'EXPERIMENT_RUN', targetId: run.id, linkRole: 'REPORT' },
    select: { id: true },
  });
  if (!existingLink) {
    await db.assetLink.create({
      data: { assetId: asset.id, targetType: 'EXPERIMENT_RUN', targetId: run.id, linkRole: 'REPORT' },
    });
  }

  return {
    assetId: asset.id,
    assetCode: asset.code,
    fileName,
    filePath,
    sizeBytes,
    checksum,
    storageUri,
    archiveStatus,
    dataCompleteness,
    missingAssets,
    totalAssets: requiredBefore.length + 1,
    requiredAssets,
    forcedCompletedSteps: forced,
  };
}
