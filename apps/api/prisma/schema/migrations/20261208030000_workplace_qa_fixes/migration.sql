-- Policy reader: server-recorded first open (minimum read time is enforced from it)
ALTER TABLE "PolicyAck" ADD COLUMN "openedAt" TIMESTAMP(3);

-- LMS: server time of the last progress call (watched time is credited against the wall clock)
ALTER TABLE "LessonProgress" ADD COLUMN "lastBeatAt" TIMESTAMP(3);

-- Helpdesk: the requester may escalate their own ticket once (SLA at risk / breached)
ALTER TABLE "HelpdeskTicket" ADD COLUMN "requesterEscalatedAt" TIMESTAMP(3);
