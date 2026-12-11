-- Employees → Deleted → Erase (and the auto-erase N days after delete): erased rows leave the Deleted tab.
ALTER TABLE "Employee" ADD COLUMN "erasedAt" TIMESTAMP(3);
