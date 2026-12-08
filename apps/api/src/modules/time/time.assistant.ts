import { formatDate, formatTime, zonedDateKey } from '@lexisora/shared';
import type { AssistantService } from '../../core/assistant/assistant.service';
import type { PrismaService } from '../../core/prisma/prisma.service';

const dayOf = (k: string) => new Date(`${k}T00:00:00.000Z`);
const DAY = 86_400_000;

/**
 * AI HR assistant tools for attendance and holidays. Queries are pinned to the asker's own
 * employee id; the model can only choose how many days to look back (capped).
 */
export function registerTimeAssistantTools(assistant: AssistantService, prisma: PrismaService) {
  assistant.register({
    name: 'my_attendance',
    label: 'Your attendance',
    description: "This employee's attendance for the last N days (default 31, at most 62): a summary (days present, absent, on leave, late, worked hours) and each day's status, first in, last out and minutes late.",
    input_schema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 62, description: 'How many days back to look, including today' } }, additionalProperties: false },
    permissions: ['attendance.self'],
    run: async (input, ctx) => {
      if (!ctx.employeeId) return { content: 'This account is not linked to an employee record.' };
      const n = Math.min(Math.max(Number(input.days) || 31, 1), 62);
      const today = dayOf(zonedDateKey(new Date()));
      const rows = await prisma.attendanceDay.findMany({ where: { employeeId: ctx.employeeId, date: { gte: new Date(today.getTime() - (n - 1) * DAY), lte: today } }, orderBy: { date: 'asc' } });
      if (!rows.length) return { content: `No attendance records in the last ${n} days.` };
      const count = (s: string) => rows.filter((r) => r.status === s).length;
      const summary = {
        days: n,
        present: count('PRESENT'),
        halfDays: count('HALF_DAY'),
        absent: count('ABSENT'),
        onLeave: count('LEAVE') + count('HALF_DAY_LEAVE') / 2,
        missedPunch: count('MISSED_PUNCH'),
        lateArrivals: rows.filter((r) => r.isLate && !r.lateExcused).length,
        workedHours: Math.round(rows.reduce((s, r) => s + r.workedMinutes, 0) / 6) / 10,
      };
      const days = rows.map((r) => ({
        date: formatDate(r.date),
        status: r.status,
        firstIn: r.firstInAt ? formatTime(r.firstInAt) : null,
        lastOut: r.lastOutAt ? formatTime(r.lastOutAt) : null,
        workedHours: Math.round(r.workedMinutes / 6) / 10,
        lateByMinutes: r.isLate ? r.lateByMinutes : 0,
        lateExcused: r.lateExcused,
        holiday: r.holidayName,
        leave: r.leaveTypeCode,
      }));
      return { source: 'Your attendance', content: JSON.stringify({ summary, days }) };
    },
  });

  assistant.register({
    name: 'upcoming_holidays',
    label: 'Company holidays',
    description: 'The next company holidays that apply to this employee (date, name, mandatory or optional).',
    input_schema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 20 } }, additionalProperties: false },
    permissions: ['attendance.self', 'leave.self'],
    run: async (input, ctx) => {
      const today = dayOf(zonedDateKey(new Date()));
      const me = ctx.employeeId ? await prisma.employee.findFirst({ where: { id: ctx.employeeId }, select: { workLocationId: true } }) : null;
      const rows = await prisma.holiday.findMany({ where: { date: { gte: today } }, orderBy: { date: 'asc' }, take: 60 });
      const mine = rows.filter((h) => !h.locationIds.length || (me?.workLocationId && h.locationIds.includes(me.workLocationId))).slice(0, Math.min(Math.max(Number(input.limit) || 8, 1), 20));
      return { source: 'Company holidays', content: mine.length ? JSON.stringify(mine.map((h) => ({ date: formatDate(h.date), name: h.name, type: h.type, calendar: h.calendar }))) : 'No upcoming holidays are listed.' };
    },
  });
}
