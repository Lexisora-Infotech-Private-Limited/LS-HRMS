-- Two-level time-off approval: Reporting Manager first, then HR (Leave settings → hrApprovalRequired).
ALTER TABLE "LeaveRequest" ADD COLUMN "approvalStage" TEXT NOT NULL DEFAULT 'MANAGER',
ADD COLUMN "managerApprovedAt" TIMESTAMP(3),
ADD COLUMN "managerApprovedByName" TEXT;
