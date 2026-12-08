-- Employee lifecycle (additive only): probation and contract end dates, document expiry,
-- career history and employee-submitted resignations. Existing rows keep NULLs, so nothing
-- changes for current employees until HR sets a date.

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "probationEndDate" DATE,
ADD COLUMN     "contractEndDate" DATE;

-- AlterTable
ALTER TABLE "EmployeeDocument" ADD COLUMN     "expiresOn" DATE;

-- CreateEnum
CREATE TYPE "CareerEventType" AS ENUM ('PROMOTION', 'TRANSFER', 'DESIGNATION_CHANGE', 'MANAGER_CHANGE', 'PROBATION_CONFIRMED', 'PROBATION_EXTENDED', 'CONTRACT_EXTENDED');

-- CreateEnum
CREATE TYPE "ResignationStatus" AS ENUM ('SUBMITTED', 'ACCEPTED', 'DECLINED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "CareerEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "type" "CareerEventType" NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "fromLabel" TEXT,
    "toLabel" TEXT,
    "note" TEXT,
    "byName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CareerEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResignationRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "submittedOn" DATE NOT NULL,
    "proposedLastDay" DATE,
    "reason" TEXT NOT NULL,
    "status" "ResignationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResignationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CareerEvent_tenantId_employeeId_idx" ON "CareerEvent"("tenantId", "employeeId");

-- CreateIndex
CREATE INDEX "CareerEvent_tenantId_type_idx" ON "CareerEvent"("tenantId", "type");

-- CreateIndex
CREATE INDEX "ResignationRequest_tenantId_status_idx" ON "ResignationRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ResignationRequest_tenantId_employeeId_idx" ON "ResignationRequest"("tenantId", "employeeId");
