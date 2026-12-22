-- CreateTable
CREATE TABLE "app_role" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "scopeType" TEXT NOT NULL DEFAULT 'GLOBAL',
    "isBuiltin" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "app_role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permission" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permission" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_user" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "passwordHash" TEXT,
    "authSource" TEXT NOT NULL DEFAULT 'LOCAL',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMPTZ(3),
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "app_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "ownerId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_member" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleId" TEXT,
    "labAreaIds" JSONB,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "validFrom" TIMESTAMPTZ(3),
    "validTo" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_area" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "projectId" TEXT NOT NULL,
    "currentLayoutVersionId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lab_area_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "map_layout_version" (
    "id" TEXT NOT NULL,
    "labAreaId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "name" TEXT,
    "layout" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMPTZ(3),
    "checksum" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "map_layout_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "model" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "connectivity" TEXT NOT NULL DEFAULT 'ONLINE',
    "labAreaId" TEXT NOT NULL,
    "maintenanceOwner" TEXT,
    "positionX" DOUBLE PRECISION,
    "positionY" DOUBLE PRECISION,
    "lastHeartbeatAt" TIMESTAMPTZ(3),
    "dispatchBlocked" BOOLEAN NOT NULL DEFAULT false,
    "blockReason" TEXT,
    "currentApplicationId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_capability" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "params" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_capability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "station" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "labAreaId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'FREE',
    "x" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "width" DOUBLE PRECISION NOT NULL DEFAULT 180,
    "height" DOUBLE PRECISION NOT NULL DEFAULT 140,
    "currentApplicationId" TEXT,
    "currentRunId" TEXT,
    "holdReason" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "station_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shared_region" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "labAreaId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'FREE',
    "x" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "width" DOUBLE PRECISION NOT NULL DEFAULT 200,
    "height" DOUBLE PRECISION NOT NULL DEFAULT 130,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "occupantCount" INTEGER NOT NULL DEFAULT 0,
    "currentApplicationId" TEXT,
    "currentRunIds" JSONB,
    "holdReason" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "shared_region_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "resourceName" TEXT,
    "type" TEXT NOT NULL DEFAULT 'MAINTENANCE',
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    "plannedStartAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualStartAt" TIMESTAMPTZ(3),
    "actualEndAt" TIMESTAMPTZ(3),
    "affectsDispatch" BOOLEAN NOT NULL DEFAULT true,
    "ownerId" TEXT,
    "ownerName" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_template" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "projectId" TEXT NOT NULL,
    "currentFlowVersionId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "experiment_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flow_version" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "steps" JSONB NOT NULL,
    "definition" JSONB,
    "previousVersionId" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "flow_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_application" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "priority" TEXT NOT NULL DEFAULT 'P2',
    "cancelType" TEXT,
    "cancelReason" TEXT,
    "cancelRequestedAt" TIMESTAMPTZ(3),
    "note" TEXT,
    "plannedStartAt" TIMESTAMPTZ(3),
    "waitReasonCode" TEXT,
    "waitReasonDetail" TEXT,
    "configSnapshot" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "statusUpdatedAt" TIMESTAMPTZ(3),
    "projectId" TEXT NOT NULL,
    "labAreaId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "flowVersionId" TEXT NOT NULL,
    "algorithmVersionId" TEXT NOT NULL,
    "sampleId" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "experiment_application_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_run" (
    "id" TEXT NOT NULL,
    "runNo" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "labAreaId" TEXT NOT NULL,
    "flowVersionId" TEXT NOT NULL,
    "algorithmVersionId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "lastEventAt" TIMESTAMPTZ(3),
    "lastEventReceivedAt" TIMESTAMPTZ(3),
    "resultSummary" JSONB,
    "archiveStatus" TEXT NOT NULL DEFAULT 'NOT_ARCHIVED',
    "dataCompleteness" DOUBLE PRECISION,
    "configSnapshot" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "experiment_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_record" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requiredConfirmation" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "result" TEXT,
    "assignedDeviceId" TEXT,
    "handoverConfirmedBy" TEXT,
    "handoverConfirmedAt" TIMESTAMPTZ(3),
    "handoverConfirmResult" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "step_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_event" (
    "id" TEXT NOT NULL,
    "eventId" TEXT,
    "sourceSystem" TEXT NOT NULL DEFAULT 'PLATFORM',
    "eventType" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "runId" TEXT,
    "deviceId" TEXT,
    "deviceName" TEXT,
    "dispatchTaskId" TEXT,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" JSONB,
    "processedStatus" TEXT NOT NULL DEFAULT 'PROCESSED',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interruption_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'OTHER',
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(3),
    "handlerId" TEXT,
    "handlerName" TEXT,
    "verifiedAt" TIMESTAMPTZ(3),
    "verifyResult" JSONB,
    "resumeDecision" TEXT,
    "lastKnownState" JSONB,
    "affectedResources" JSONB,
    "resourceHoldFlag" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "interruption_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_task" (
    "id" TEXT NOT NULL,
    "taskNo" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "stepRecordId" TEXT,
    "action" TEXT NOT NULL DEFAULT 'DISPATCH',
    "deviceId" TEXT,
    "deviceName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISPATCHED',
    "attemptNo" INTEGER NOT NULL DEFAULT 1,
    "dispatchKey" TEXT,
    "commandPayload" JSONB,
    "ackStatus" TEXT NOT NULL DEFAULT 'ACKED',
    "verificationRequired" BOOLEAN NOT NULL DEFAULT false,
    "dispatchedAt" TIMESTAMPTZ(3),
    "stopRequestedAt" TIMESTAMPTZ(3),
    "stopReason" TEXT,
    "stopAckAt" TIMESTAMPTZ(3),
    "stopConfirm" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "dispatch_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resource_reservation" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "runId" TEXT,
    "applicationId" TEXT,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "resourceName" TEXT,
    "reservedFrom" TIMESTAMPTZ(3) NOT NULL,
    "reservedTo" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "source" TEXT NOT NULL DEFAULT 'PLATFORM',
    "sourceRef" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "resource_reservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "queue_entry" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'P2',
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "waitReasonCode" TEXT,
    "waitReasonDetail" TEXT,
    "waitingForResourceId" TEXT,
    "enqueuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "queue_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "baseline_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metricKey" TEXT NOT NULL,
    "baselineType" TEXT NOT NULL DEFAULT 'NORMAL_RUN',
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "sampleSize" INTEGER NOT NULL DEFAULT 1,
    "description" TEXT,
    "measuredAt" TIMESTAMPTZ(3) NOT NULL,
    "projectId" TEXT NOT NULL,
    "referenceRunId" TEXT,
    "confirmedBy" TEXT,
    "confirmedAt" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "baseline_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scenario" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "projectId" TEXT NOT NULL,
    "definition" JSONB,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scenario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sample" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "description" TEXT,
    "attributes" JSONB,
    "projectId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_rule" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "projectId" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT 'v1',
    "metrics" JSONB,
    "passConditions" JSONB,
    "scoringFormula" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "submittedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "evaluation_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "virtual_batch" (
    "id" TEXT NOT NULL,
    "batchNo" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "projectId" TEXT NOT NULL,
    "algorithmVersionId" TEXT NOT NULL,
    "evaluationRuleId" TEXT,
    "configSnapshot" JSONB,
    "summary" JSONB,
    "startedAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "virtual_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "virtual_run" (
    "id" TEXT NOT NULL,
    "runNo" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "sampleId" TEXT NOT NULL,
    "algorithmVersionId" TEXT NOT NULL,
    "repeatIndex" INTEGER NOT NULL DEFAULT 1,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "durationMs" INTEGER,
    "failureReason" TEXT,
    "failureCode" TEXT,
    "metrics" JSONB,
    "resultAssetIds" JSONB,
    "startedAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "rerunOfRunId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "virtual_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "algorithm_version" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "framework" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "description" TEXT,
    "evaluationBasis" TEXT,
    "approvalScope" TEXT,
    "projectId" TEXT NOT NULL,
    "submittedById" TEXT,
    "submittedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMPTZ(3),
    "reviewComment" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "algorithm_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_asset" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "assetType" TEXT NOT NULL,
    "fileName" TEXT,
    "sizeBytes" INTEGER,
    "mimeType" TEXT,
    "storageUri" TEXT,
    "checksum" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "missingReasonCode" TEXT,
    "missingSince" TIMESTAMPTZ(3),
    "requiredForArchive" BOOLEAN NOT NULL DEFAULT true,
    "classification" TEXT NOT NULL DEFAULT 'INTERNAL',
    "sourceSystem" TEXT NOT NULL DEFAULT 'PLATFORM',
    "capturedAt" TIMESTAMPTZ(3),
    "runId" TEXT,
    "virtualRunId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "experiment_asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_link" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "linkRole" TEXT NOT NULL DEFAULT 'EVIDENCE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "exportType" TEXT NOT NULL DEFAULT 'RUN',
    "scope" JSONB,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "format" TEXT NOT NULL DEFAULT 'ZIP',
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "packageUri" TEXT,
    "manifestUri" TEXT,
    "checksum" TEXT,
    "purpose" TEXT,
    "authorizedBy" TEXT,
    "requestedByName" TEXT,
    "downloadExpiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "export_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retention_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "targetName" TEXT,
    "policyCode" TEXT,
    "retainUntil" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "disposition" TEXT NOT NULL DEFAULT 'RETAIN',
    "legalHoldFlag" BOOLEAN NOT NULL DEFAULT false,
    "legalHoldReason" TEXT,
    "notifiedAt" TIMESTAMPTZ(3),
    "disposedAt" TIMESTAMPTZ(3),
    "disposedBy" TEXT,
    "approvedBy" TEXT,
    "dispositionNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "retention_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "summary" TEXT NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'WARNING',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "source" TEXT,
    "deviceId" TEXT,
    "applicationId" TEXT,
    "interruptionId" TEXT,
    "dedupeKey" TEXT,
    "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
    "detectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMPTZ(3),
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "alert_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "userName" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'IN_APP',
    "eventType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sentAt" TIMESTAMPTZ(3),
    "readAt" TIMESTAMPTZ(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "backupType" TEXT NOT NULL DEFAULT 'FULL',
    "scope" TEXT NOT NULL DEFAULT 'DB',
    "status" TEXT NOT NULL DEFAULT 'SUCCEEDED',
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "endedAt" TIMESTAMPTZ(3),
    "sizeBytes" INTEGER,
    "checksum" TEXT,
    "storageUri" TEXT,
    "encrypted" BOOLEAN NOT NULL DEFAULT true,
    "retentionUntil" TIMESTAMPTZ(3),
    "verifiedAt" TIMESTAMPTZ(3),
    "restoreTestAt" TIMESTAMPTZ(3),
    "operatorName" TEXT,
    "operatorId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "backup_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upgrade_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "fromVersion" TEXT NOT NULL,
    "toVersion" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'UPGRADE',
    "status" TEXT NOT NULL DEFAULT 'SUCCEEDED',
    "windowStart" TIMESTAMPTZ(3),
    "windowEnd" TIMESTAMPTZ(3),
    "backupRecordId" TEXT,
    "preCheckResult" TEXT,
    "postCheckResult" TEXT,
    "approvedByName" TEXT,
    "executedByName" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "upgrade_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "decommission_record" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "scope" JSONB,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "plannedAt" TIMESTAMPTZ(3),
    "dataExportRecordId" TEXT,
    "permissionsRevokedAt" TIMESTAMPTZ(3),
    "deviceConnectionsClosedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "signedBy" JSONB,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "decommission_record_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_role_code_key" ON "app_role"("code");

-- CreateIndex
CREATE UNIQUE INDEX "permission_code_key" ON "permission"("code");

-- CreateIndex
CREATE INDEX "role_permission_roleId_idx" ON "role_permission"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "role_permission_roleId_permissionId_key" ON "role_permission"("roleId", "permissionId");

-- CreateIndex
CREATE UNIQUE INDEX "app_user_username_key" ON "app_user"("username");

-- CreateIndex
CREATE INDEX "app_user_roleId_idx" ON "app_user"("roleId");

-- CreateIndex
CREATE INDEX "app_user_isActive_idx" ON "app_user"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "project_code_key" ON "project"("code");

-- CreateIndex
CREATE INDEX "project_status_idx" ON "project"("status");

-- CreateIndex
CREATE INDEX "project_member_userId_idx" ON "project_member"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "project_member_projectId_userId_key" ON "project_member"("projectId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "lab_area_code_key" ON "lab_area"("code");

-- CreateIndex
CREATE UNIQUE INDEX "lab_area_currentLayoutVersionId_key" ON "lab_area"("currentLayoutVersionId");

-- CreateIndex
CREATE INDEX "lab_area_projectId_status_idx" ON "lab_area"("projectId", "status");

-- CreateIndex
CREATE INDEX "map_layout_version_labAreaId_status_effectiveFrom_idx" ON "map_layout_version"("labAreaId", "status", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "map_layout_version_labAreaId_version_key" ON "map_layout_version"("labAreaId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "device_code_key" ON "device"("code");

-- CreateIndex
CREATE INDEX "device_labAreaId_status_idx" ON "device"("labAreaId", "status");

-- CreateIndex
CREATE INDEX "device_connectivity_idx" ON "device"("connectivity");

-- CreateIndex
CREATE INDEX "device_lastHeartbeatAt_idx" ON "device"("lastHeartbeatAt");

-- CreateIndex
CREATE INDEX "device_currentApplicationId_idx" ON "device"("currentApplicationId");

-- CreateIndex
CREATE UNIQUE INDEX "device_capability_deviceId_code_key" ON "device_capability"("deviceId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "station_code_key" ON "station"("code");

-- CreateIndex
CREATE INDEX "station_labAreaId_status_idx" ON "station"("labAreaId", "status");

-- CreateIndex
CREATE INDEX "station_currentApplicationId_idx" ON "station"("currentApplicationId");

-- CreateIndex
CREATE UNIQUE INDEX "shared_region_code_key" ON "shared_region"("code");

-- CreateIndex
CREATE INDEX "shared_region_labAreaId_status_idx" ON "shared_region"("labAreaId", "status");

-- CreateIndex
CREATE INDEX "shared_region_currentApplicationId_idx" ON "shared_region"("currentApplicationId");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_record_code_key" ON "maintenance_record"("code");

-- CreateIndex
CREATE INDEX "maintenance_record_resourceType_resourceId_status_idx" ON "maintenance_record"("resourceType", "resourceId", "status");

-- CreateIndex
CREATE INDEX "maintenance_record_status_idx" ON "maintenance_record"("status");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_template_code_key" ON "experiment_template"("code");

-- CreateIndex
CREATE INDEX "experiment_template_projectId_status_idx" ON "experiment_template"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "flow_version_code_key" ON "flow_version"("code");

-- CreateIndex
CREATE INDEX "flow_version_templateId_status_idx" ON "flow_version"("templateId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "flow_version_templateId_version_key" ON "flow_version"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_application_code_key" ON "experiment_application"("code");

-- CreateIndex
CREATE INDEX "experiment_application_status_priority_idx" ON "experiment_application"("status", "priority");

-- CreateIndex
CREATE INDEX "experiment_application_labAreaId_status_idx" ON "experiment_application"("labAreaId", "status");

-- CreateIndex
CREATE INDEX "experiment_application_createdAt_idx" ON "experiment_application"("createdAt");

-- CreateIndex
CREATE INDEX "experiment_application_applicantId_idx" ON "experiment_application"("applicantId");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_run_runNo_key" ON "experiment_run"("runNo");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_run_applicationId_key" ON "experiment_run"("applicationId");

-- CreateIndex
CREATE INDEX "experiment_run_labAreaId_status_idx" ON "experiment_run"("labAreaId", "status");

-- CreateIndex
CREATE INDEX "experiment_run_status_idx" ON "experiment_run"("status");

-- CreateIndex
CREATE INDEX "step_record_runId_status_idx" ON "step_record"("runId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "step_record_runId_order_key" ON "step_record"("runId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "field_event_eventId_key" ON "field_event"("eventId");

-- CreateIndex
CREATE INDEX "field_event_runId_occurredAt_idx" ON "field_event"("runId", "occurredAt");

-- CreateIndex
CREATE INDEX "field_event_eventType_receivedAt_idx" ON "field_event"("eventType", "receivedAt");

-- CreateIndex
CREATE INDEX "field_event_dispatchTaskId_idx" ON "field_event"("dispatchTaskId");

-- CreateIndex
CREATE UNIQUE INDEX "interruption_record_code_key" ON "interruption_record"("code");

-- CreateIndex
CREATE INDEX "interruption_record_runId_status_idx" ON "interruption_record"("runId", "status");

-- CreateIndex
CREATE INDEX "interruption_record_status_startedAt_idx" ON "interruption_record"("status", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_task_taskNo_key" ON "dispatch_task"("taskNo");

-- CreateIndex
CREATE INDEX "dispatch_task_runId_status_idx" ON "dispatch_task"("runId", "status");

-- CreateIndex
CREATE INDEX "dispatch_task_stepRecordId_idx" ON "dispatch_task"("stepRecordId");

-- CreateIndex
CREATE INDEX "dispatch_task_deviceId_idx" ON "dispatch_task"("deviceId");

-- CreateIndex
CREATE UNIQUE INDEX "resource_reservation_code_key" ON "resource_reservation"("code");

-- CreateIndex
CREATE INDEX "resource_reservation_resourceType_resourceId_status_idx" ON "resource_reservation"("resourceType", "resourceId", "status");

-- CreateIndex
CREATE INDEX "resource_reservation_applicationId_idx" ON "resource_reservation"("applicationId");

-- CreateIndex
CREATE INDEX "resource_reservation_runId_idx" ON "resource_reservation"("runId");

-- CreateIndex
CREATE INDEX "queue_entry_applicationId_status_idx" ON "queue_entry"("applicationId", "status");

-- CreateIndex
CREATE INDEX "queue_entry_status_priority_enqueuedAt_idx" ON "queue_entry"("status", "priority", "enqueuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "baseline_record_code_key" ON "baseline_record"("code");

-- CreateIndex
CREATE INDEX "baseline_record_projectId_baselineType_idx" ON "baseline_record"("projectId", "baselineType");

-- CreateIndex
CREATE INDEX "baseline_record_referenceRunId_idx" ON "baseline_record"("referenceRunId");

-- CreateIndex
CREATE UNIQUE INDEX "scenario_code_key" ON "scenario"("code");

-- CreateIndex
CREATE INDEX "scenario_projectId_status_idx" ON "scenario"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sample_code_key" ON "sample"("code");

-- CreateIndex
CREATE INDEX "sample_projectId_status_idx" ON "sample"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_rule_code_key" ON "evaluation_rule"("code");

-- CreateIndex
CREATE INDEX "evaluation_rule_projectId_status_idx" ON "evaluation_rule"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "virtual_batch_batchNo_key" ON "virtual_batch"("batchNo");

-- CreateIndex
CREATE INDEX "virtual_batch_status_idx" ON "virtual_batch"("status");

-- CreateIndex
CREATE INDEX "virtual_batch_algorithmVersionId_idx" ON "virtual_batch"("algorithmVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "virtual_run_runNo_key" ON "virtual_run"("runNo");

-- CreateIndex
CREATE INDEX "virtual_run_batchId_status_idx" ON "virtual_run"("batchId", "status");

-- CreateIndex
CREATE INDEX "virtual_run_algorithmVersionId_idx" ON "virtual_run"("algorithmVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "virtual_run_batchId_scenarioId_sampleId_repeatIndex_attempt_key" ON "virtual_run"("batchId", "scenarioId", "sampleId", "repeatIndex", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "algorithm_version_code_key" ON "algorithm_version"("code");

-- CreateIndex
CREATE INDEX "algorithm_version_status_idx" ON "algorithm_version"("status");

-- CreateIndex
CREATE INDEX "algorithm_version_projectId_idx" ON "algorithm_version"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "algorithm_version_name_version_key" ON "algorithm_version"("name", "version");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_asset_code_key" ON "experiment_asset"("code");

-- CreateIndex
CREATE INDEX "experiment_asset_runId_assetType_idx" ON "experiment_asset"("runId", "assetType");

-- CreateIndex
CREATE INDEX "experiment_asset_virtualRunId_idx" ON "experiment_asset"("virtualRunId");

-- CreateIndex
CREATE INDEX "experiment_asset_status_idx" ON "experiment_asset"("status");

-- CreateIndex
CREATE INDEX "asset_link_targetType_targetId_idx" ON "asset_link"("targetType", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "asset_link_assetId_targetType_targetId_linkRole_key" ON "asset_link"("assetId", "targetType", "targetId", "linkRole");

-- CreateIndex
CREATE UNIQUE INDEX "export_record_code_key" ON "export_record"("code");

-- CreateIndex
CREATE INDEX "export_record_status_idx" ON "export_record"("status");

-- CreateIndex
CREATE INDEX "export_record_createdAt_idx" ON "export_record"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "retention_record_code_key" ON "retention_record"("code");

-- CreateIndex
CREATE INDEX "retention_record_status_retainUntil_idx" ON "retention_record"("status", "retainUntil");

-- CreateIndex
CREATE INDEX "retention_record_targetType_targetId_idx" ON "retention_record"("targetType", "targetId");

-- CreateIndex
CREATE INDEX "audit_log_entityType_entityId_idx" ON "audit_log"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "audit_log_actorId_createdAt_idx" ON "audit_log"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_log_createdAt_idx" ON "audit_log"("createdAt");

-- CreateIndex
CREATE INDEX "audit_log_action_idx" ON "audit_log"("action");

-- CreateIndex
CREATE UNIQUE INDEX "alert_record_code_key" ON "alert_record"("code");

-- CreateIndex
CREATE INDEX "alert_record_status_createdAt_idx" ON "alert_record"("status", "createdAt");

-- CreateIndex
CREATE INDEX "alert_record_deviceId_idx" ON "alert_record"("deviceId");

-- CreateIndex
CREATE INDEX "alert_record_applicationId_idx" ON "alert_record"("applicationId");

-- CreateIndex
CREATE INDEX "alert_record_level_idx" ON "alert_record"("level");

-- CreateIndex
CREATE INDEX "notification_userId_status_idx" ON "notification"("userId", "status");

-- CreateIndex
CREATE INDEX "notification_eventType_idx" ON "notification"("eventType");

-- CreateIndex
CREATE UNIQUE INDEX "backup_record_code_key" ON "backup_record"("code");

-- CreateIndex
CREATE INDEX "backup_record_status_idx" ON "backup_record"("status");

-- CreateIndex
CREATE INDEX "backup_record_startedAt_idx" ON "backup_record"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "upgrade_record_code_key" ON "upgrade_record"("code");

-- CreateIndex
CREATE INDEX "upgrade_record_status_idx" ON "upgrade_record"("status");

-- CreateIndex
CREATE UNIQUE INDEX "decommission_record_code_key" ON "decommission_record"("code");

-- CreateIndex
CREATE INDEX "decommission_record_status_idx" ON "decommission_record"("status");

-- AddForeignKey
ALTER TABLE "role_permission" ADD CONSTRAINT "role_permission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "app_role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permission" ADD CONSTRAINT "role_permission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "app_role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project" ADD CONSTRAINT "project_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_area" ADD CONSTRAINT "lab_area_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_area" ADD CONSTRAINT "lab_area_currentLayoutVersionId_fkey" FOREIGN KEY ("currentLayoutVersionId") REFERENCES "map_layout_version"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "map_layout_version" ADD CONSTRAINT "map_layout_version_labAreaId_fkey" FOREIGN KEY ("labAreaId") REFERENCES "lab_area"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device" ADD CONSTRAINT "device_labAreaId_fkey" FOREIGN KEY ("labAreaId") REFERENCES "lab_area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_capability" ADD CONSTRAINT "device_capability_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "station" ADD CONSTRAINT "station_labAreaId_fkey" FOREIGN KEY ("labAreaId") REFERENCES "lab_area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shared_region" ADD CONSTRAINT "shared_region_labAreaId_fkey" FOREIGN KEY ("labAreaId") REFERENCES "lab_area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_template" ADD CONSTRAINT "experiment_template_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flow_version" ADD CONSTRAINT "flow_version_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "experiment_template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_labAreaId_fkey" FOREIGN KEY ("labAreaId") REFERENCES "lab_area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "experiment_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_flowVersionId_fkey" FOREIGN KEY ("flowVersionId") REFERENCES "flow_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_algorithmVersionId_fkey" FOREIGN KEY ("algorithmVersionId") REFERENCES "algorithm_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "sample"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_application" ADD CONSTRAINT "experiment_application_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_run" ADD CONSTRAINT "experiment_run_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "experiment_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_run" ADD CONSTRAINT "experiment_run_labAreaId_fkey" FOREIGN KEY ("labAreaId") REFERENCES "lab_area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_run" ADD CONSTRAINT "experiment_run_flowVersionId_fkey" FOREIGN KEY ("flowVersionId") REFERENCES "flow_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_run" ADD CONSTRAINT "experiment_run_algorithmVersionId_fkey" FOREIGN KEY ("algorithmVersionId") REFERENCES "algorithm_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_record" ADD CONSTRAINT "step_record_runId_fkey" FOREIGN KEY ("runId") REFERENCES "experiment_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_record" ADD CONSTRAINT "step_record_assignedDeviceId_fkey" FOREIGN KEY ("assignedDeviceId") REFERENCES "device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_event" ADD CONSTRAINT "field_event_runId_fkey" FOREIGN KEY ("runId") REFERENCES "experiment_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_event" ADD CONSTRAINT "field_event_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_event" ADD CONSTRAINT "field_event_dispatchTaskId_fkey" FOREIGN KEY ("dispatchTaskId") REFERENCES "dispatch_task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interruption_record" ADD CONSTRAINT "interruption_record_runId_fkey" FOREIGN KEY ("runId") REFERENCES "experiment_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_task" ADD CONSTRAINT "dispatch_task_runId_fkey" FOREIGN KEY ("runId") REFERENCES "experiment_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_task" ADD CONSTRAINT "dispatch_task_stepRecordId_fkey" FOREIGN KEY ("stepRecordId") REFERENCES "step_record"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_task" ADD CONSTRAINT "dispatch_task_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_reservation" ADD CONSTRAINT "resource_reservation_runId_fkey" FOREIGN KEY ("runId") REFERENCES "experiment_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "queue_entry" ADD CONSTRAINT "queue_entry_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "experiment_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "baseline_record" ADD CONSTRAINT "baseline_record_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "baseline_record" ADD CONSTRAINT "baseline_record_referenceRunId_fkey" FOREIGN KEY ("referenceRunId") REFERENCES "experiment_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scenario" ADD CONSTRAINT "scenario_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample" ADD CONSTRAINT "sample_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_rule" ADD CONSTRAINT "evaluation_rule_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_batch" ADD CONSTRAINT "virtual_batch_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_batch" ADD CONSTRAINT "virtual_batch_algorithmVersionId_fkey" FOREIGN KEY ("algorithmVersionId") REFERENCES "algorithm_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_batch" ADD CONSTRAINT "virtual_batch_evaluationRuleId_fkey" FOREIGN KEY ("evaluationRuleId") REFERENCES "evaluation_rule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_batch" ADD CONSTRAINT "virtual_batch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_run" ADD CONSTRAINT "virtual_run_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "virtual_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_run" ADD CONSTRAINT "virtual_run_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "scenario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_run" ADD CONSTRAINT "virtual_run_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "sample"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "virtual_run" ADD CONSTRAINT "virtual_run_algorithmVersionId_fkey" FOREIGN KEY ("algorithmVersionId") REFERENCES "algorithm_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "algorithm_version" ADD CONSTRAINT "algorithm_version_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "algorithm_version" ADD CONSTRAINT "algorithm_version_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "algorithm_version" ADD CONSTRAINT "algorithm_version_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_asset" ADD CONSTRAINT "experiment_asset_runId_fkey" FOREIGN KEY ("runId") REFERENCES "experiment_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_asset" ADD CONSTRAINT "experiment_asset_virtualRunId_fkey" FOREIGN KEY ("virtualRunId") REFERENCES "virtual_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_link" ADD CONSTRAINT "asset_link_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "experiment_asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_record" ADD CONSTRAINT "alert_record_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_record" ADD CONSTRAINT "alert_record_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "experiment_application"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_record" ADD CONSTRAINT "alert_record_interruptionId_fkey" FOREIGN KEY ("interruptionId") REFERENCES "interruption_record"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_record" ADD CONSTRAINT "alert_record_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
