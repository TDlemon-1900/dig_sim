-- AlterTable
ALTER TABLE "alert_record" ADD COLUMN     "closeNote" TEXT,
ADD COLUMN     "closedAt" TIMESTAMPTZ(3),
ADD COLUMN     "closedById" TEXT,
ADD COLUMN     "closedByName" TEXT,
ADD COLUMN     "lastOccurredAt" TIMESTAMPTZ(3),
ADD COLUMN     "resolvedByName" TEXT;

-- AlterTable
ALTER TABLE "dispatch_task" ADD COLUMN     "previousDispatchKey" TEXT,
ADD COLUMN     "waitReasonCode" TEXT,
ADD COLUMN     "waitReasonDetail" TEXT;

-- CreateIndex
CREATE INDEX "alert_record_dedupeKey_status_idx" ON "alert_record"("dedupeKey", "status");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_task_dispatchKey_key" ON "dispatch_task"("dispatchKey");
