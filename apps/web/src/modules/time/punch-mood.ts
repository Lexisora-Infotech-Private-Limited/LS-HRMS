import { useSyncExternalStore } from 'react';
import { formatTime, type AttendanceToday } from '@lexisora/shared';
import { deviceFlag } from '@/lib/device-flag';

/**
 * Punch reactions: a face on the Today card that answers "how was my arrival?" — happy when you
 * beat the grace window, sad once you are late, angry when the late is costing you half a day.
 * Toggled from the profile menu; the choice is a device flag (see deviceFlag).
 */
const flag = deviceFlag('lx.punchReactions');

export const setPunchReactions = flag.set;

export function usePunchReactions(): boolean {
  return useSyncExternalStore(flag.subscribe, flag.get, () => true);
}

export type Mood = 'early' | 'ontime' | 'late' | 'angry';

export type MoodLook = { mood: Mood; emoji: string; text: string };

const MOODS: Record<Mood, { emoji: string }> = {
  early: { emoji: '🤩' },
  ontime: { emoji: '😊' },
  late: { emoji: '😢' },
  angry: { emoji: '😠' },
};

/** Minutes between two "HH:mm" times (b − a), wrapping past midnight. */
function minutesBetween(a: string, b: string): number {
  const [ah, am] = a.split(':').map((n) => Number(n) || 0);
  const [bh, bm] = b.split(':').map((n) => Number(n) || 0);
  let d = bh * 60 + bm - (ah * 60 + am);
  if (d < -720) d += 24 * 60;
  return d;
}

/**
 * The face for today's arrival. Null when there is nothing to react to: not punched in, a
 * non-working day, or no punch-in time to judge.
 */
export function moodFor(t: AttendanceToday | undefined, punchedIn: boolean): MoodLook | null {
  const l = t?.late;
  if (!t || !punchedIn || !l?.workingDay || !t.openSessionStart) return null;
  // Half day or past the month's allowed lates: the late now costs leave.
  if (l.lateHalfDay || l.lateOverLimit) return { ...MOODS.angry, mood: 'angry', text: 'Not great — this one costs you half a day' };
  if (l.isLate && l.lateByMinutes > 0) return { ...MOODS.late, mood: 'late', text: `Late by ${l.lateByMinutes} min — try to beat ${l.lateAfter} tomorrow` };
  // On time. "Early" = in before the shift even started, by 5 minutes or more. The punch time is read in
  // the company's time zone (IST or UK time), like the shift start — not the browser's, which differs
  // when someone opens a UK workspace from India or travels.
  const beforeShift = minutesBetween(formatTime(t.openSessionStart), l.shiftStart);
  if (beforeShift >= 5) return { ...MOODS.early, mood: 'early', text: `Early by ${beforeShift} min — brilliant start` };
  return { ...MOODS.ontime, mood: 'ontime', text: 'On time — nice one' };
}
