-- Smart approvals (additive only): out-of-office approval delegation, and a one-time
-- escalation marker on attendance corrections. Existing rows are untouched.

-- CreateTable
CREATE TABLE "ApprovalDelegation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fromEmployeeId" TEXT NOT NULL,
    "toEmployeeId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "reason" TEXT,
    "createdByName" TEXT,
    "activatedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalDelegation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApprovalDelegation_tenantId_fromEmployeeId_endsOn_idx" ON "ApprovalDelegation"("tenantId", "fromEmployeeId", "endsOn");

-- CreateIndex
CREATE INDEX "ApprovalDelegation_tenantId_toEmployeeId_endsOn_idx" ON "ApprovalDelegation"("tenantId", "toEmployeeId", "endsOn");

-- AlterTable
ALTER TABLE "AttendanceRegularization" ADD COLUMN "escalatedAt" TIMESTAMP(3);
