-- Idle claims now also come from "Mark as idle" with a reason (tracker 1.5.7+).
-- Existing rows are all "I was working" claims.
ALTER TABLE "IdleClaim" ADD COLUMN IF NOT EXISTS "claimType" TEXT NOT NULL DEFAULT 'WORKING';
