-- Who approves idle claims: MANAGER (reporting manager / team lead), PROJECT_LEAD (project lead, else manager) or HR.
ALTER TABLE "AttendancePolicy" ADD COLUMN "idleClaimApprover" TEXT NOT NULL DEFAULT 'MANAGER';
