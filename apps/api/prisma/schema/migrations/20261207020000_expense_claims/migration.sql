-- Expense claims (additive only): employees claim, approvers decide, approved claims are paid
-- through payroll as a non-taxable reimbursement adjustment (or marked paid outside payroll).

-- CreateEnum
CREATE TYPE "ExpenseClaimStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'REIMBURSED');

-- CreateTable
CREATE TABLE "ExpenseClaim" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "claimNo" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "expenseDate" DATE NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "receiptFileId" TEXT,
    "status" "ExpenseClaimStatus" NOT NULL DEFAULT 'SUBMITTED',
    "approverEmployeeId" TEXT,
    "approverSource" TEXT NOT NULL DEFAULT 'RM',
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionComment" TEXT,
    "escalatedAt" TIMESTAMP(3),
    "payrollAdjustmentId" TEXT,
    "reimbursedVia" TEXT,
    "reimbursedAt" TIMESTAMP(3),
    "reimbursementNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseClaim_tenantId_claimNo_key" ON "ExpenseClaim"("tenantId", "claimNo");

-- CreateIndex
CREATE INDEX "ExpenseClaim_tenantId_employeeId_status_idx" ON "ExpenseClaim"("tenantId", "employeeId", "status");

-- CreateIndex
CREATE INDEX "ExpenseClaim_tenantId_approverEmployeeId_status_idx" ON "ExpenseClaim"("tenantId", "approverEmployeeId", "status");

-- CreateIndex
CREATE INDEX "ExpenseClaim_tenantId_status_createdAt_idx" ON "ExpenseClaim"("tenantId", "status", "createdAt");
