-- AlterTable
ALTER TABLE "alert_record" ADD COLUMN     "assignedAt" TIMESTAMPTZ(3),
ADD COLUMN     "assignedById" TEXT,
ADD COLUMN     "assigneeId" TEXT,
ADD COLUMN     "assigneeName" TEXT,
ADD COLUMN     "lastEventSeq" INTEGER,
ADD COLUMN     "sourceEventId" TEXT;

-- AlterTable
ALTER TABLE "algorithm_version" ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "rowVersion" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "audit_log" ADD COLUMN     "authMethod" TEXT,
ADD COLUMN     "entryHash" TEXT,
ADD COLUMN     "ip" TEXT,
ADD COLUMN     "outcome" TEXT,
ADD COLUMN     "prevHash" TEXT,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "requestId" TEXT,
ADD COLUMN     "seq" INTEGER,
ADD COLUMN     "traceId" TEXT,
ADD COLUMN     "userAgent" TEXT;

-- AlterTable
ALTER TABLE "device" ADD COLUMN     "blockedAt" TIMESTAMPTZ(3),
ADD COLUMN     "blockedBy" TEXT,
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "lastSeenAt" TIMESTAMPTZ(3),
ADD COLUMN     "linkId" TEXT,
ADD COLUMN     "manualTakeover" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "takeoverAt" TIMESTAMPTZ(3),
ADD COLUMN     "takeoverBy" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "dispatch_task" ADD COLUMN     "acceptedAt" TIMESTAMPTZ(3),
ADD COLUMN     "completedAt" TIMESTAMPTZ(3),
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deadlineAt" TIMESTAMPTZ(3),
ADD COLUMN     "failedAt" TIMESTAMPTZ(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "retryCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sendAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sendLeaseBy" TEXT,
ADD COLUMN     "sendLeaseUntil" TIMESTAMPTZ(3),
ADD COLUMN     "stopAckStatus" TEXT,
ADD COLUMN     "stopAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stopKey" TEXT,
ADD COLUMN     "stopLastSentAt" TIMESTAMPTZ(3),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "experiment_asset" ADD COLUMN     "bucket" TEXT,
ADD COLUMN     "checksumVerifiedAt" TIMESTAMPTZ(3),
ADD COLUMN     "objectKey" TEXT,
ADD COLUMN     "replacedById" TEXT,
ADD COLUMN     "storageProvider" TEXT,
ADD COLUMN     "uploadedById" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "experiment_run" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "experiment_template" ADD COLUMN     "approvedAt" TIMESTAMPTZ(3),
ADD COLUMN     "approvedBy" TEXT,
ADD COLUMN     "configHash" TEXT,
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "openScope" TEXT,
ADD COLUMN     "publishedAt" TIMESTAMPTZ(3),
ADD COLUMN     "publishedBy" TEXT,
ADD COLUMN     "retiredAt" TIMESTAMPTZ(3),
ADD COLUMN     "retiredBy" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "export_record" ADD COLUMN     "completedAt" TIMESTAMPTZ(3),
ADD COLUMN     "errorCode" TEXT,
ADD COLUMN     "manifest" JSONB,
ADD COLUMN     "requestedById" TEXT;

-- AlterTable
ALTER TABLE "field_event" ADD COLUMN     "correlationId" TEXT,
ADD COLUMN     "duplicateFlag" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "lateFlag" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "messageType" TEXT,
ADD COLUMN     "payloadHash" TEXT,
ADD COLUMN     "processingResult" JSONB,
ADD COLUMN     "schemaVersion" TEXT,
ADD COLUMN     "signatureStatus" TEXT,
ADD COLUMN     "sourceSeq" INTEGER;

-- AlterTable
ALTER TABLE "flow_version" ADD COLUMN     "approvedAt" TIMESTAMPTZ(3),
ADD COLUMN     "approvedBy" TEXT,
ADD COLUMN     "configHash" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "openScope" TEXT,
ADD COLUMN     "publishedBy" TEXT,
ADD COLUMN     "retiredAt" TIMESTAMPTZ(3),
ADD COLUMN     "retiredBy" TEXT,
ADD COLUMN     "rowVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "updatedBy" TEXT;

-- AlterTable
ALTER TABLE "interruption_record" ADD COLUMN     "alertDedupeKey" TEXT,
ADD COLUMN     "origin" TEXT,
ADD COLUMN     "recoveryConfirmedAt" TIMESTAMPTZ(3),
ADD COLUMN     "recoveryConfirmedBy" TEXT,
ADD COLUMN     "softwareRecoveryAt" TIMESTAMPTZ(3),
ADD COLUMN     "softwareRecoveryBy" TEXT,
ADD COLUMN     "sourceEventId" TEXT,
ADD COLUMN     "takeoverAt" TIMESTAMPTZ(3),
ADD COLUMN     "takeoverBy" TEXT;

-- AlterTable
ALTER TABLE "lab_area" ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "maintenance_record" ADD COLUMN     "completedById" TEXT,
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "recoveryConfirmedAt" TIMESTAMPTZ(3),
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "map_layout_version" ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "publishedById" TEXT,
ADD COLUMN     "retiredAt" TIMESTAMPTZ(3),
ADD COLUMN     "rowVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "updatedBy" TEXT;

-- AlterTable
ALTER TABLE "notification" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dedupeKey" TEXT,
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "nextAttemptAt" TIMESTAMPTZ(3),
ADD COLUMN     "payload" JSONB,
ADD COLUMN     "templateCode" TEXT;

-- AlterTable
ALTER TABLE "project" ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "queue_entry" ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "lastEvaluatedAt" TIMESTAMPTZ(3),
ADD COLUMN     "plannedStartAt" TIMESTAMPTZ(3),
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "resource_reservation" ADD COLUMN     "capacitySlot" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "heldAt" TIMESTAMPTZ(3),
ADD COLUMN     "releaseReason" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "retention_record" ADD COLUMN     "dispositionEvidence" JSONB,
ADD COLUMN     "firstApprovedAt" TIMESTAMPTZ(3),
ADD COLUMN     "firstApprovedBy" TEXT,
ADD COLUMN     "legalHoldAt" TIMESTAMPTZ(3),
ADD COLUMN     "legalHoldBy" TEXT,
ADD COLUMN     "policyId" TEXT,
ADD COLUMN     "requestedBy" TEXT,
ADD COLUMN     "secondApprovedAt" TIMESTAMPTZ(3),
ADD COLUMN     "secondApprovedBy" TEXT;

-- AlterTable
ALTER TABLE "shared_region" ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "station" ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "deleteReason" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedBy" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "step_record" ADD COLUMN     "attemptCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "conditionSnapshot" JSONB,
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "handoverConditions" JSONB,
ADD COLUMN     "lastFeedbackAt" TIMESTAMPTZ(3),
ADD COLUMN     "readyAt" TIMESTAMPTZ(3),
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "virtual_batch" ADD COLUMN     "cancelRequestedAt" TIMESTAMPTZ(3),
ADD COLUMN     "cancelledRuns" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "configHash" TEXT,
ADD COLUMN     "executionMode" TEXT NOT NULL DEFAULT 'VIRTUAL',
ADD COLUMN     "failedRuns" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "succeededRuns" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalRuns" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "virtual_run" ADD COLUMN     "executorId" TEXT,
ADD COLUMN     "failureStage" TEXT,
ADD COLUMN     "leaseUntil" TIMESTAMPTZ(3),
ADD COLUMN     "submissionKey" TEXT;

-- CreateTable
CREATE TABLE "auth_session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "accessJti" TEXT,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "idleExpiresAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "revokeReason" TEXT,
    "revokedById" TEXT,
    "rotatedFromId" TEXT,
    "lastUsedAt" TIMESTAMPTZ(3),
    "ip" TEXT,
    "userAgentHash" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_record" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "routeKey" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROCESSING',
    "httpStatus" INTEGER,
    "responseSnapshot" JSONB,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_event" (
    "id" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventVersion" INTEGER NOT NULL DEFAULT 1,
    "payload" JSONB NOT NULL,
    "dedupeKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMPTZ(3),
    "lockedBy" TEXT,
    "lastError" TEXT,
    "traceId" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbox_receipt" (
    "id" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" JSONB,

    CONSTRAINT "inbox_receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_role" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "scopeType" TEXT NOT NULL DEFAULT 'GLOBAL',
    "scopeId" TEXT,
    "validFrom" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMPTZ(3),
    "grantedBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "user_role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_ticket" (
    "id" TEXT NOT NULL,
    "ticketNo" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMPTZ(3),
    "startsAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "revokedById" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    "approvalNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "access_ticket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_ticket_grant" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "permissionCode" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "labAreaId" TEXT,

    CONSTRAINT "access_ticket_grant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_link" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "labAreaId" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'DOWN',
    "lastSeenAt" TIMESTAMPTZ(3),
    "lastSeq" INTEGER,
    "lastSnapshotAt" TIMESTAMPTZ(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "field_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resource_hold" (
    "id" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "capacitySlot" INTEGER NOT NULL DEFAULT 1,
    "applicationId" TEXT,
    "runId" TEXT,
    "holdReason" TEXT NOT NULL,
    "heldAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMPTZ(3),
    "releaseReason" TEXT,
    "releasedById" TEXT,

    CONSTRAINT "resource_hold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_note" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT NOT NULL,
    "authorRole" TEXT NOT NULL,
    "noteType" TEXT NOT NULL DEFAULT 'COMMENT',
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retention_policy" (
    "id" TEXT NOT NULL,
    "policyCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "retentionDays" INTEGER NOT NULL,
    "legalBasis" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "retention_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_chain_head" (
    "chainId" TEXT NOT NULL DEFAULT 'default',
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "lastHash" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audit_chain_head_pkey" PRIMARY KEY ("chainId")
);

-- CreateIndex
CREATE UNIQUE INDEX "auth_session_refreshTokenHash_key" ON "auth_session"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "auth_session_userId_revokedAt_idx" ON "auth_session"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "auth_session_familyId_idx" ON "auth_session"("familyId");

-- CreateIndex
CREATE INDEX "auth_session_expiresAt_idx" ON "auth_session"("expiresAt");

-- CreateIndex
CREATE INDEX "idempotency_record_expiresAt_idx" ON "idempotency_record"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_record_actorId_method_routeKey_idempotencyKey_key" ON "idempotency_record"("actorId", "method", "routeKey", "idempotencyKey");

-- CreateIndex
CREATE INDEX "outbox_event_status_availableAt_idx" ON "outbox_event"("status", "availableAt");

-- CreateIndex
CREATE INDEX "outbox_event_aggregateType_aggregateId_idx" ON "outbox_event"("aggregateType", "aggregateId");

-- CreateIndex
CREATE UNIQUE INDEX "inbox_receipt_consumer_eventId_key" ON "inbox_receipt"("consumer", "eventId");

-- CreateIndex
CREATE INDEX "user_role_userId_revokedAt_idx" ON "user_role"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "user_role_scopeType_scopeId_idx" ON "user_role"("scopeType", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "user_role_userId_roleId_scopeType_scopeId_key" ON "user_role"("userId", "roleId", "scopeType", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "access_ticket_ticketNo_key" ON "access_ticket"("ticketNo");

-- CreateIndex
CREATE INDEX "access_ticket_requesterId_status_idx" ON "access_ticket"("requesterId", "status");

-- CreateIndex
CREATE INDEX "access_ticket_status_expiresAt_idx" ON "access_ticket"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "access_ticket_grant_permissionCode_idx" ON "access_ticket_grant"("permissionCode");

-- CreateIndex
CREATE UNIQUE INDEX "access_ticket_grant_ticketId_permissionCode_projectId_labAr_key" ON "access_ticket_grant"("ticketId", "permissionCode", "projectId", "labAreaId");

-- CreateIndex
CREATE UNIQUE INDEX "field_link_linkId_key" ON "field_link"("linkId");

-- CreateIndex
CREATE INDEX "field_link_labAreaId_state_idx" ON "field_link"("labAreaId", "state");

-- CreateIndex
CREATE INDEX "resource_hold_resourceType_resourceId_releasedAt_idx" ON "resource_hold"("resourceType", "resourceId", "releasedAt");

-- CreateIndex
CREATE INDEX "resource_hold_applicationId_idx" ON "resource_hold"("applicationId");

-- CreateIndex
CREATE INDEX "alert_note_alertId_createdAt_idx" ON "alert_note"("alertId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "retention_policy_policyCode_key" ON "retention_policy"("policyCode");

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_seq_key" ON "audit_log"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_task_stopKey_key" ON "dispatch_task"("stopKey");

-- CreateIndex
CREATE UNIQUE INDEX "virtual_run_submissionKey_key" ON "virtual_run"("submissionKey");

-- AddForeignKey
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_userId_fkey" FOREIGN KEY ("userId") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "app_role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_ticket" ADD CONSTRAINT "access_ticket_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_ticket_grant" ADD CONSTRAINT "access_ticket_grant_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "access_ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_note" ADD CONSTRAINT "alert_note_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alert_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Phase 2 custom constraints (Prisma does not model partial/exclusion/CHECK constraints)
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE UNIQUE INDEX "queue_entry_one_waiting_per_application_key"
  ON "queue_entry" ("applicationId") WHERE status = 'WAITING';
CREATE UNIQUE INDEX "dispatch_task_one_active_per_step_key"
  ON "dispatch_task" ("stepRecordId")
  WHERE action = 'DISPATCH' AND status IN ('DISPATCHED','RUNNING') AND "stepRecordId" IS NOT NULL;
CREATE UNIQUE INDEX "flow_version_one_published_per_template_key"
  ON "flow_version" ("templateId") WHERE status = 'PUBLISHED';
CREATE UNIQUE INDEX "map_layout_version_one_published_per_area_key"
  ON "map_layout_version" ("labAreaId") WHERE status = 'PUBLISHED' AND "effectiveTo" IS NULL;
CREATE UNIQUE INDEX "alert_record_one_active_dedupe_key"
  ON "alert_record" ("dedupeKey") WHERE status IN ('OPEN','IN_PROGRESS') AND "dedupeKey" IS NOT NULL;
CREATE UNIQUE INDEX "user_role_null_safe_unique_key"
  ON "user_role" ("userId", "roleId", "scopeType", "scopeId") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "access_ticket_grant_null_safe_unique_key"
  ON "access_ticket_grant" ("ticketId", "permissionCode", "projectId", "labAreaId") NULLS NOT DISTINCT;

ALTER TABLE "resource_reservation"
  ADD CONSTRAINT "resource_reservation_window_check" CHECK ("reservedFrom" < "reservedTo"),
  ADD CONSTRAINT "resource_reservation_capacity_slot_check" CHECK ("capacitySlot" >= 1),
  ADD CONSTRAINT "resource_reservation_status_check" CHECK (status IN ('RESERVED','ACTIVE','HELD','RELEASED','EXPIRED','CANCELLED'));

ALTER TABLE "resource_reservation"
  ADD CONSTRAINT "resource_reservation_no_overlap"
  EXCLUDE USING gist (
    "resourceType" WITH =,
    "resourceId" WITH =,
    "capacitySlot" WITH =,
    tstzrange("reservedFrom", "reservedTo", '[)') WITH &&
  ) WHERE (status IN ('RESERVED','ACTIVE','HELD'));

ALTER TABLE "experiment_application"
  ADD CONSTRAINT "experiment_application_priority_check" CHECK (priority IN ('P1','P2','P3')),
  ADD CONSTRAINT "experiment_application_status_check" CHECK (status IN ('DRAFT','PENDING','SCHEDULED','RUNNING','INTERRUPTED','CANCELLING','COMPLETED','CANCELLED','FAILED'));

ALTER TABLE "experiment_run"
  ADD CONSTRAINT "experiment_run_status_check" CHECK (status IN ('DRAFT','PENDING','SCHEDULED','RUNNING','INTERRUPTED','CANCELLING','COMPLETED','CANCELLED','FAILED')),
  ADD CONSTRAINT "experiment_run_completeness_check" CHECK ("dataCompleteness" IS NULL OR ("dataCompleteness" >= 0 AND "dataCompleteness" <= 100));

ALTER TABLE "queue_entry"
  ADD CONSTRAINT "queue_entry_priority_check" CHECK (priority IN ('P1','P2','P3')),
  ADD CONSTRAINT "queue_entry_status_check" CHECK (status IN ('WAITING','SCHEDULED','CANCELLED','EXPIRED'));

ALTER TABLE "dispatch_task"
  ADD CONSTRAINT "dispatch_task_status_check" CHECK (status IN ('PENDING','DISPATCHED','RUNNING','COMPLETED','STOPPED','FAILED'));

ALTER TABLE "step_record"
  ADD CONSTRAINT "step_record_status_check" CHECK (status IN ('PENDING','READY','RUNNING','WAITING_CONFIRM','COMPLETED','FAILED','CANCELLED'));

ALTER TABLE "alert_record"
  ADD CONSTRAINT "alert_record_occurrence_check" CHECK ("occurrenceCount" >= 1);

ALTER TABLE "auth_session"
  ADD CONSTRAINT "auth_session_expiry_check" CHECK ("expiresAt" > "issuedAt");
