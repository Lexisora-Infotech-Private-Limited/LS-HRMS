-- AlterTable
ALTER TABLE "Post" ADD COLUMN "submittedAt" TIMESTAMP(3),
ADD COLUMN "reviewedByEmployeeId" TEXT;

-- CreateIndex
CREATE INDEX "Post_tenantId_status_submittedAt_idx" ON "Post"("tenantId", "status", "submittedAt");
