-- "Punch-in not required" is now a per-employee HR switch (it was hard-wired to the Admin / CEO role).
-- Off for everyone: managers, HR and the CEO punch in like everyone else until HR turns it on for someone.
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "punchExempt" BOOLEAN NOT NULL DEFAULT false;
