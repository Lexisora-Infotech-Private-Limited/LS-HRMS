-- Admin / CEO (role key 'admin') don't punch in (isPunchExemptRole).
-- 1. Drop the "You haven't punched in yet" reminders already sent to them.
DELETE FROM "Notification" n
USING "User" u, "Role" r
WHERE n."userId" = u.id
  AND u."roleId" = r.id
  AND r.key = 'admin'
  AND n.type = 'attendance.punchReminder';

-- 2. Their working days already stored as Absent / Missed punch count as present, and are never late
--    (as computeDay now gives them). Locked periods and HR overrides are left as they are.
UPDATE "AttendanceDay" d
SET status = 'PRESENT',
    "presentFraction" = 1,
    "leaveFraction" = 0,
    "isLate" = false,
    "lateByMinutes" = 0,
    "lateHalfDay" = false,
    "isEarlyOut" = false,
    "recomputedAt" = now()
FROM "Employee" e, "User" u, "Role" r
WHERE d."employeeId" = e.id
  AND e."userId" = u.id
  AND u."roleId" = r.id
  AND r.key = 'admin'
  AND d.status IN ('ABSENT', 'MISSED_PUNCH')
  AND d."isLocked" = false
  AND d."overriddenByName" IS NULL;

UPDATE "AttendanceDay" d
SET "isLate" = false, "lateByMinutes" = 0, "lateHalfDay" = false, "isEarlyOut" = false
FROM "Employee" e, "User" u, "Role" r
WHERE d."employeeId" = e.id
  AND e."userId" = u.id
  AND u."roleId" = r.id
  AND r.key = 'admin'
  AND (d."isLate" OR d."isEarlyOut")
  AND d."isLocked" = false
  AND d."overriddenByName" IS NULL;
