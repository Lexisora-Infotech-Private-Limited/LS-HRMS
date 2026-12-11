-- Workforce management (additive only): overtime entries, one-day shift swaps and
-- working-time opt-outs. Nothing existing changes; overtime is off until a company enables it.

-- CreateEnum
CREATE TYPE "OvertimeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ShiftSwapStatus" AS ENUM ('PENDING_PEER', 'PENDING_MANAGER', 'APPROVED', 'DECLINED', 'CANCELLED');

-- CreateTable
CREATE TABLE "OvertimeEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "workedMinutes" INTEGER NOT NULL,
    "expectedMinutes" INTEGER NOT NULL,
    "overtimeMinutes" INTEGER NOT NULL,
    "status" "OvertimeStatus" NOT NULL DEFAULT 'PENDING',
    "employeeNote" TEXT,
    "approverEmployeeId" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionComment" TEXT,
    "approvedMinutes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OvertimeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShiftSwapRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "peerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "requesterShiftId" TEXT NOT NULL,
    "peerShiftId" TEXT NOT NULL,
    "reason" TEXT,
    "status" "ShiftSwapStatus" NOT NULL DEFAULT 'PENDING_PEER',
    "peerRespondedAt" TIMESTAMP(3),
    "approverEmployeeId" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionComment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShiftSwapRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkingTimeOptOut" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "signedOn" DATE NOT NULL,
    "fileId" TEXT,
    "note" TEXT,
    "withdrawnOn" DATE,
    "recordedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkingTimeOptOut_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OvertimeEntry_employeeId_date_key" ON "OvertimeEntry"("employeeId", "date");

-- CreateIndex
CREATE INDEX "OvertimeEntry_tenantId_approverEmployeeId_status_idx" ON "OvertimeEntry"("tenantId", "approverEmployeeId", "status");

-- CreateIndex
CREATE INDEX "OvertimeEntry_tenantId_status_date_idx" ON "OvertimeEntry"("tenantId", "status", "date");

-- CreateIndex
CREATE INDEX "ShiftSwapRequest_tenantId_requesterId_date_idx" ON "ShiftSwapRequest"("tenantId", "requesterId", "date");

-- CreateIndex
CREATE INDEX "ShiftSwapRequest_tenantId_peerId_status_idx" ON "ShiftSwapRequest"("tenantId", "peerId", "status");

-- CreateIndex
CREATE INDEX "ShiftSwapRequest_tenantId_approverEmployeeId_status_idx" ON "ShiftSwapRequest"("tenantId", "approverEmployeeId", "status");

-- CreateIndex
CREATE INDEX "WorkingTimeOptOut_tenantId_employeeId_idx" ON "WorkingTimeOptOut"("tenantId", "employeeId");
